//! POP3 accounts: every new message is downloaded whole into one local inbox. The server keeps
//! its copy, and knows neither flags nor folders, so those changes stay on this computer.

use crate::{Engine, Event, Failure, Result, Signals, outbox::now};
use nuvora_core::{Envelope, Headers, Mailbox};
use nuvora_mime::{MAX_MESSAGE_BYTES, ParsedMessage, parse_headers, parse_message};
use nuvora_pop3::{Error, Pop3Client};
use nuvora_store::{AccountSettings, FolderRecord, FolderState};
use std::{
    collections::{HashMap, HashSet},
    sync::atomic::Ordering,
    time::Duration,
};
use tokio::{sync::MutexGuard, time::timeout};

const INBOX: &str = "INBOX";
/// How long opening a message waits for a running download to free the mailbox.
const SESSION_WAIT: Duration = Duration::from_secs(20);
/// How many messages arrive between two refreshes of the list.
const REFRESH: usize = 25;

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        match error {
            Error::Network(_) | Error::Protocol | Error::Busy => Self::Offline(error.to_string()),
            Error::Auth => Self::Blocked(error.to_string()),
            Error::Refused | Error::TooLarge => Self::Refused(error.to_string()),
        }
    }
}

impl Engine {
    async fn connect_pop3(&self, account: &AccountSettings) -> Result<Pop3Client> {
        let credentials = self.0.auth.credentials(&account.email).await?;
        match Pop3Client::connect(&self.0.tls, &account.incoming, &credentials).await {
            // As for IMAP: one new token, one retry.
            Err(Error::Auth) => {
                let renewed = self.0.auth.renew(&account.email, &credentials).await?;
                Ok(Pop3Client::connect(&self.0.tls, &account.incoming, &renewed).await?)
            }
            result => Ok(result?),
        }
    }

    pub(crate) async fn pop3_pass(
        &self,
        account: &AccountSettings,
        signals: &Signals,
    ) -> Result<()> {
        self.store(|store| {
            // The local change is the whole change: there is nothing to tell the server.
            for queued in store.pending_operations(account.id)? {
                if queued.not_before <= now() {
                    store.finish_operation(queued.id)?;
                }
            }
            Ok::<_, nuvora_store::StoreError>(())
        })?;
        // And there is no Sent folder that needs a copy.
        for send in self.store(|store| store.delivered_sends(account.id))? {
            self.drop_draft(&send.message).await;
            self.store(|store| store.delete_send(send.id))?;
        }
        if !signals.sweep.swap(false, Ordering::Relaxed) {
            return Ok(());
        }
        let _session = signals.pop3.lock().await;
        let done = self.pop3_download(account).await;
        if done.is_err() {
            signals.sweep.store(true, Ordering::Relaxed);
        }
        done
    }

    async fn pop3_download(&self, account: &AccountSettings) -> Result<()> {
        let mut client = self.connect_pop3(account).await?;
        let names = client.names().await?;
        let folder = match self.store(|store| store.folder_named(account.id, INBOX))? {
            Some(folder) => folder,
            None => {
                let inbox = Mailbox {
                    name: INBOX.into(),
                    role: None,
                };
                // POP3 never renumbers, so the epoch is always the same.
                let state = FolderState {
                    uid_validity: 1,
                    ..FolderState::default()
                };
                self.store(|store| store.begin_folder_sweep(account.id, &inbox, state))?
            }
        };
        let known: HashSet<u32> = self
            .store(|store| store.folder_uids(folder.id))?
            .into_iter()
            .collect();
        let mut missing = numbered(&names);
        missing.retain(|(_, uid)| !known.contains(uid));
        // Newest first: the mail a person looks for is there at once.
        missing.reverse();

        let mut arrived = Vec::new();
        let done = self
            .pop3_fetch(&mut client, &folder, &missing, &mut arrived)
            .await;
        // What was stored before a failure is shown and announced too. The mail that was there
        // before the account was added is no news.
        let news = match folder.initial_synced {
            true => self.apply_rules(account.id, &arrived)?,
            false => Vec::new(),
        };
        if !arrived.is_empty() || !folder.initial_synced {
            self.store(|store| store.rebuild_threads(account.id))?;
            self.emit(Event::Changed {
                account: account.id,
            });
        }
        if !news.is_empty() {
            self.emit(Event::NewMail {
                account: account.id,
                messages: news,
            });
        }
        done?;
        self.store(|store| store.finish_folder_sweep(folder.id))?;
        client.quit().await;
        Ok(())
    }

    /// Download messages one by one. Each is stored before the next is asked for, so an
    /// interrupted download goes on where it stopped.
    async fn pop3_fetch(
        &self,
        client: &mut Pop3Client,
        folder: &FolderRecord,
        missing: &[(u32, u32)],
        arrived: &mut Vec<i64>,
    ) -> Result<()> {
        let progress = |stored| {
            self.emit(Event::Progress {
                account: folder.account_id,
                folder: Some(INBOX.into()),
                index: 1,
                count: 1,
                stored,
            });
        };
        progress(0);
        if missing.is_empty() {
            return Ok(());
        }
        let sizes: HashMap<u32, usize> = client.sizes().await?.into_iter().collect();
        for (number, uid) in missing {
            let size = sizes.get(number).copied();
            let small = size.is_none_or(|size| size <= MAX_MESSAGE_BYTES);
            let raw = if small {
                client.message(*number).await
            } else {
                client.header(*number).await
            };
            let raw = match raw {
                Ok(raw) => raw,
                // One message the server does not give must not stop the others.
                Err(Error::Refused) => continue,
                Err(error) => return Err(error.into()),
            };
            let length = size.unwrap_or(raw.len());
            let (envelope, message) =
                tokio::task::spawn_blocking(move || read(&raw, small, length))
                    .await
                    .map_err(|_| Failure::Refused("The message could not be read.".into()))?;
            let envelope = Envelope {
                uid: *uid,
                ..envelope
            };
            arrived.extend(self.store(|store| store.save_page(folder, &[envelope], *uid))?);
            if let (Some(message), Some(id)) = (message, arrived.last()) {
                self.save_parts(*id, message).await?;
            }
            progress(arrived.len());
            if arrived.len().is_multiple_of(REFRESH) {
                self.emit(Event::Changed {
                    account: folder.account_id,
                });
            }
        }
        Ok(())
    }

    /// The message as the server has it. `None` when it is gone there.
    pub(crate) async fn pop3_source(
        &self,
        account: &AccountSettings,
        uid: u32,
    ) -> Result<Option<Vec<u8>>> {
        let signals = self.running_signals(account.id)?;
        let _session = session(&signals).await?;
        let mut client = self.connect_pop3(account).await?;
        let raw = match find(&mut client, uid).await? {
            Some(number) => Some(client.message(number).await?),
            None => None,
        };
        client.quit().await;
        Ok(raw)
    }

    pub(crate) async fn pop3_headers(
        &self,
        account: &AccountSettings,
        uid: u32,
    ) -> Result<Option<Headers>> {
        let signals = self.running_signals(account.id)?;
        let _session = session(&signals).await?;
        let mut client = self.connect_pop3(account).await?;
        let headers = match find(&mut client, uid).await? {
            Some(number) => Some(parse_headers(&client.header(number).await?)),
            None => None,
        };
        client.quit().await;
        Ok(headers)
    }
}

/// Servers allow one session per mailbox, so this app must not compete with itself.
async fn session(signals: &Signals) -> Result<MutexGuard<'_, ()>> {
    timeout(SESSION_WAIT, signals.pop3.lock())
        .await
        .map_err(|_| Failure::from(Error::Busy))
}

async fn find(client: &mut Pop3Client, uid: u32) -> Result<Option<u32>> {
    let names = client.names().await?;
    let found = numbered(&names).into_iter().find(|(_, own)| *own == uid);
    Ok(found.map(|(number, _)| number))
}

pub(crate) fn read(raw: &[u8], whole: bool, size: usize) -> (Envelope, Option<ParsedMessage>) {
    let message = whole.then(|| parse_message(raw)).flatten();
    let envelope = Envelope {
        headers: match &message {
            Some(message) => message.headers.clone(),
            // Too large or unreadable: the list still shows who wrote and about what.
            None => parse_headers(raw),
        },
        size: i64::try_from(size).ok(),
        attachments: message
            .iter()
            .flat_map(|message| &message.attachments)
            .map(|part| nuvora_core::AttachmentPart {
                filename: part.filename.clone(),
                mime_type: part.mime_type.clone(),
                size: i64::try_from(part.content.len()).ok(),
                content_id: part.content_id.clone(),
                part_id: None,
                inline: part.embedded,
            })
            .collect(),
        ..Envelope::default()
    };
    (envelope, message)
}

/// Give every message of a listing the number it is stored under. The schema wants a number
/// and POP3 names are text, so it is a hash of the name, the same one the Electron app uses.
/// When two names share a hash, the later message takes the next free number: both are kept.
// Known limit: a message that arrives after its hash twin left the server is taken for a known
// one. With 32 bits that is one in billions; a UIDL column ends it when the schema may change.
fn numbered(names: &[(u32, String)]) -> Vec<(u32, u32)> {
    let mut taken = HashSet::with_capacity(names.len());
    names
        .iter()
        .map(|(number, name)| {
            let mut uid = hash(name);
            while !taken.insert(uid) {
                uid = uid.wrapping_add(1);
            }
            (*number, uid)
        })
        .collect()
}

/// FNV-1a, 32 bits.
fn hash(name: &str) -> u32 {
    name.bytes().fold(0x811c_9dc5, |hash, byte| {
        (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_match_the_electron_app_and_stay_apart_when_hashes_collide() {
        assert_eq!(hash(""), 0x811c_9dc5);
        assert_eq!(hash("foobar"), 0xbf9c_f968);
        // A known pair of words with the same hash.
        let (one, two) = ("costarring", "liquid");
        assert_eq!(hash(one), hash(two));
        let names = [(1, one.to_owned()), (2, two.to_owned())];
        let first = hash(one);
        assert_eq!(numbered(&names), [(1, first), (2, first.wrapping_add(1))]);
        assert_eq!(numbered(&names[..1]), [(1, first)]);
    }
}
