//! Mail, contacts and events from files of other programs. They stay on this computer.

use crate::{Engine, Event, Failure, Result, pop3::read};
use nuvora_core::view::{Contact, Imported};
use nuvora_mime::{MAX_MESSAGE_BYTES, parse_vcards};
use nuvora_store::IMPORTED;
use std::{
    fs::File,
    io::{self, BufRead, BufReader},
    path::{Path, PathBuf},
};

/// Tell the interface after this many messages.
const REFRESH: usize = 50;

impl Engine {
    /// Take in `.eml`, `.mbox`, `.vcf` and `.ics` files. The content decides what a file is. One file
    /// that cannot be read does not stop the others.
    pub async fn import(&self, account: i64, files: Vec<PathBuf>) -> Result<Imported> {
        self.account(account)?;
        let mut done = Imported::default();
        for file in files {
            let (sender, mut parts) = tokio::sync::mpsc::channel(4);
            let reading = tokio::task::spawn_blocking(move || {
                each_part(&file, |part| sender.blocking_send(part).is_ok())
            });
            while let Some(part) = parts.recv().await {
                match part {
                    Part::Contacts(raw) => {
                        let (cards, empty) = parse_vcards(&raw);
                        done.no_address += empty;
                        let cards = cards.into_iter().map(|card| Contact {
                            email: card.email,
                            name: card.name,
                            groups: card.categories,
                            details: card.details,
                            ..Contact::default()
                        });
                        let cards: Vec<_> = cards.collect();
                        let added = self.store(|store| store.import_contacts(account, &cards))?;
                        done.contacts += added;
                        done.known += cards.len() - added;
                    }
                    Part::Calendar(raw) => {
                        let (added, known) = self.import_events(account, &raw)?;
                        done.events += added;
                        done.known += known;
                        done.unreadable += usize::from(added + known == 0);
                    }
                    Part::Message(raw) => match self.import_message(account, raw).await? {
                        Some(true) => {
                            done.messages += 1;
                            if done.messages.is_multiple_of(REFRESH) {
                                self.show_progress(account, Some(done.messages));
                            }
                        }
                        Some(false) => done.known += 1,
                        None => done.unreadable += 1,
                    },
                    Part::Unreadable => done.unreadable += 1,
                }
            }
            if !matches!(reading.await, Ok(Ok(()))) {
                done.unreadable += 1;
            }
        }
        if done.messages > 0 {
            self.store(|store| store.rebuild_threads(account))?;
            self.show_progress(account, None);
        }
        Ok(done)
    }

    /// `Some(false)` when the message is here already, `None` when it is not a message.
    async fn import_message(&self, account: i64, raw: Vec<u8>) -> Result<Option<bool>> {
        let (envelope, message) = tokio::task::spawn_blocking(move || read(&raw, true, raw.len()))
            .await
            .map_err(|_| Failure::Refused("The message could not be read.".into()))?;
        let headers = &envelope.headers;
        let message = message.filter(|_| {
            headers.subject.is_some() || !headers.from.is_empty() || headers.date.is_some()
        });
        let Some(message) = message else {
            return Ok(None);
        };
        let Some(id) = self.store(|store| store.import_message(account, envelope))? else {
            return Ok(Some(false));
        };
        self.save_parts(id, message).await?;
        Ok(Some(true))
    }

    fn show_progress(&self, account: i64, stored: Option<usize>) {
        self.emit(Event::Progress {
            account,
            folder: stored.map(|_| IMPORTED.into()),
            index: 1,
            count: 1,
            stored: stored.unwrap_or_default(),
        });
    }
}

#[derive(Debug, Eq, PartialEq)]
enum Part {
    Message(Vec<u8>),
    Contacts(Vec<u8>),
    Calendar(Vec<u8>),
    Unreadable,
}

/// Read a file piece by piece: an archive of many years does not fit into memory. `take`
/// returns `false` to stop.
fn each_part(path: &Path, take: impl FnMut(Part) -> bool) -> io::Result<()> {
    parts(BufReader::new(File::open(path)?), take)
}

fn parts(mut file: impl BufRead, mut take: impl FnMut(Part) -> bool) -> io::Result<()> {
    let start = file.fill_buf()?;
    let start = start.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(start);
    let archive = start.starts_with(b"From ");
    // Some programs begin such a file with an empty line.
    let words = start.trim_ascii_start();
    let begins = |text: &[u8]| {
        words
            .get(..text.len())
            .is_some_and(|start| start.eq_ignore_ascii_case(text))
    };
    let (contacts, calendar) = (begins(b"BEGIN:VCARD"), begins(b"BEGIN:VCALENDAR"));
    let (mut line, mut part, mut too_large) = (Vec::new(), Vec::new(), false);
    let mut after_blank = true;
    let mut finish = |part: &mut Vec<u8>, too_large: &mut bool| {
        let part = std::mem::take(part);
        if std::mem::take(too_large) {
            return take(Part::Unreadable);
        }
        part.is_empty()
            || take(match (contacts, calendar) {
                (true, _) => Part::Contacts(part),
                (_, true) => Part::Calendar(part),
                _ => Part::Message(part),
            })
    };
    loop {
        line.clear();
        // A line without an end must not fill the memory either.
        let read =
            io::Read::take(&mut file, MAX_MESSAGE_BYTES as u64).read_until(b'\n', &mut line)?;
        if read == 0 {
            break;
        }
        if archive {
            if after_blank && line.starts_with(b"From ") {
                if !finish(&mut part, &mut too_large) {
                    return Ok(());
                }
                after_blank = false;
                continue;
            }
            after_blank = line.iter().all(u8::is_ascii_whitespace);
            // The program that wrote the archive has put one `>` more before such a line.
            let quoted = line.iter().take_while(|&&byte| byte == b'>').count();
            if quoted > 0 && line[quoted..].starts_with(b"From ") {
                line.remove(0);
            }
        }
        too_large |= part.len() + line.len() > MAX_MESSAGE_BYTES;
        if too_large {
            part.clear();
        } else {
            part.extend_from_slice(&line);
        }
    }
    finish(&mut part, &mut too_large);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read_all(file: &[u8]) -> Vec<Part> {
        let mut found = Vec::new();
        parts(file, |part| {
            found.push(part);
            true
        })
        .unwrap();
        found
    }

    #[test]
    fn empty_lines_before_contacts_and_events_do_no_harm() {
        for start in ["", "\r\n", "\n \n", "\u{feff}\r\n\r\n"] {
            let file = format!("{start}BEGIN:VCARD\nEND:VCARD\n").into_bytes();
            assert_eq!(read_all(&file), [Part::Contacts(file)]);
            let file = format!("{start}begin:vcalendar\nEND:VCALENDAR\n").into_bytes();
            assert_eq!(read_all(&file), [Part::Calendar(file)]);
        }
        let letter = b"\nSubject: x\n\nHello".to_vec();
        assert_eq!(read_all(&letter), [Part::Message(letter)]);
    }

    #[test]
    fn an_archive_falls_into_its_messages() {
        let archive =
            b"From ann@example.test Mon\r\nSubject: one\r\n\r\n>From here\r\nFrom there\r\n\r\n\
            From bob@example.test Tue\nSubject: two\n\n>>From \xE9\n";
        let expected = [
            Part::Message(b"Subject: one\r\n\r\nFrom here\r\nFrom there\r\n\r\n".to_vec()),
            Part::Message(b"Subject: two\n\n>From \xE9\n".to_vec()),
        ];
        assert_eq!(read_all(archive), expected);
        let single = b"Subject: x\n\nFrom me\n\nFrom you";
        assert_eq!(read_all(single), [Part::Message(single.to_vec())]);
        assert!(matches!(
            read_all(b"begin:vcard\n")[..],
            [Part::Contacts(_)]
        ));
        assert!(matches!(
            read_all(b"\xEF\xBB\xBFBEGIN:VCALENDAR\r\n")[..],
            [Part::Calendar(_)]
        ));
        assert!(read_all(b"").is_empty());
        let mut large = b"From a\n".to_vec();
        large.extend(b"0123456789abcde\n".repeat(MAX_MESSAGE_BYTES / 16 + 1));
        large.extend(b"\nFrom b\nSubject: small\n");
        assert_eq!(
            read_all(&large),
            [
                Part::Unreadable,
                Part::Message(b"Subject: small\n".to_vec())
            ]
        );
    }
}
