//! Contacts in vCard files, versions 2.1 to 4.0: the name, the addresses and the categories.

use mail_parser::decoders::charsets::charset_decoder;
use std::fmt::Write;

/// One address. A card with several gives several of these.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Card {
    pub name: Option<String>,
    pub email: String,
    pub categories: Vec<String>,
}

/// The cards with an address, and how many had none.
pub fn parse_vcards(raw: &[u8]) -> (Vec<Card>, usize) {
    let (mut cards, mut empty) = (Vec::new(), 0);
    let mut open = false;
    let (mut full, mut parts) = (None, None);
    let (mut emails, mut categories) = (Vec::<String>::new(), Vec::new());
    for line in lines(raw) {
        let Some(colon) = value_start(&line) else {
            continue;
        };
        let (head, value) = (&line[..colon], &line[colon + 1..]);
        let head = String::from_utf8_lossy(head).to_uppercase();
        let mut head = head.split(';');
        // `item1.EMAIL`: a group that only ties lines together.
        let property = head.next().unwrap_or_default().rsplit('.').next();
        let parameters: Vec<_> = head.collect();
        let value = decode(value, &parameters);
        match property.unwrap_or_default().trim() {
            "BEGIN" if value.trim().eq_ignore_ascii_case("VCARD") => {
                open = true;
                (full, parts) = (None, None);
                emails.clear();
                categories.clear();
            }
            "END" if open => {
                open = false;
                empty += usize::from(emails.is_empty());
                let name = full.take().or(parts.take());
                cards.extend(emails.drain(..).map(|email| Card {
                    name: name.clone(),
                    email,
                    categories: categories.clone(),
                }));
            }
            "FN" => full = filled(split(&value, None).concat()),
            // Family; given; middle; prefix; suffix.
            "N" => {
                let names = split(&value, Some(';'));
                let names = [1, 2, 0].iter().filter_map(|&index| names.get(index));
                let names: Vec<_> = names.map(|name| name.trim()).collect();
                parts = filled(
                    names
                        .join(" ")
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" "),
                );
            }
            "EMAIL" => {
                let email = value.trim();
                let email = email.strip_prefix("mailto:").unwrap_or(email);
                let bad = |c: char| c.is_whitespace() || c.is_control() || "<>,;".contains(c);
                if email.contains('@') && !email.contains(bad) {
                    emails.push(email.to_owned());
                }
            }
            "CATEGORIES" => {
                let names = split(&value, Some(',')).into_iter();
                categories.extend(names.filter_map(filled));
            }
            _ => {}
        }
    }
    (cards, empty)
}

/// All cards as one file that other programs read.
pub fn write_vcards(cards: &[Card]) -> String {
    let safe = |text: &str| {
        let text = text.replace('\\', "\\\\").replace(',', "\\,");
        let text = text.replace(';', "\\;").replace("\r\n", "\n");
        text.replace(['\r', '\n'], "\\n")
    };
    let mut file = String::new();
    for card in cards {
        // `N` has to be there in version 3, and nothing here knows which word is the family name.
        let name = safe(card.name.as_deref().unwrap_or(&card.email));
        let _ = write!(
            file,
            "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:{name}\r\nN:;{name};;;\r\nEMAIL:{}\r\n",
            safe(&card.email)
        );
        if !card.categories.is_empty() {
            let names: Vec<_> = card.categories.iter().map(|name| safe(name)).collect();
            let _ = write!(file, "CATEGORIES:{}\r\n", names.join(","));
        }
        file.push_str("END:VCARD\r\n");
    }
    file
}

fn filled(text: String) -> Option<String> {
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

/// Whole lines: a line that starts with a space goes on with the last one, and so does the line
/// after a quoted-printable one that ends with `=`.
fn lines(raw: &[u8]) -> Vec<Vec<u8>> {
    let raw = raw.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(raw);
    let mut lines = Vec::<Vec<u8>>::new();
    for line in raw.split(|&byte| byte == b'\n') {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        match (lines.last_mut(), line.first()) {
            (Some(last), Some(b' ' | b'\t')) => last.extend(&line[1..]),
            (Some(last), _) if last.ends_with(b"=") && is_quoted(last) => {
                last.pop();
                last.extend(line);
            }
            _ => lines.push(line.to_vec()),
        }
    }
    lines
}

fn is_quoted(line: &[u8]) -> bool {
    let head = &line[..value_start(line).unwrap_or(0)];
    let head = String::from_utf8_lossy(head).to_uppercase();
    head.contains("QUOTED-PRINTABLE")
}

/// The colon before the value. A parameter in quotes may hold one as well.
fn value_start(line: &[u8]) -> Option<usize> {
    let mut quoted = false;
    line.iter().position(|&byte| {
        quoted ^= byte == b'"';
        byte == b':' && !quoted
    })
}

/// Phones still write version 2.1, where a name in another script is quoted-printable.
fn decode(value: &[u8], parameters: &[&str]) -> String {
    let has = |wanted: &str| parameters.iter().any(|known| known.contains(wanted));
    let mut bytes = value.to_vec();
    if has("QUOTED-PRINTABLE") {
        bytes.clear();
        let mut rest = value;
        while let Some((&first, tail)) = rest.split_first() {
            let code = tail.get(..2).filter(|_| first == b'=');
            let code = code.and_then(|code| std::str::from_utf8(code).ok());
            match code.and_then(|code| u8::from_str_radix(code, 16).ok()) {
                Some(byte) => {
                    bytes.push(byte);
                    rest = &tail[2..];
                }
                None => {
                    bytes.push(first);
                    rest = tail;
                }
            }
        }
    }
    let charset = parameters
        .iter()
        .find_map(|known| known.strip_prefix("CHARSET="));
    let charset = charset.filter(|name| *name != "UTF-8");
    match charset.and_then(|name| charset_decoder(name.as_bytes())) {
        Some(decoder) => decoder(&bytes),
        None => String::from_utf8_lossy(&bytes).into_owned(),
    }
}

/// Split at a separator that has no backslash before it, and take the backslashes away.
fn split(value: &str, separator: Option<char>) -> Vec<String> {
    let mut parts = vec![String::new()];
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        let c = match c {
            '\\' => match chars.next() {
                Some('n' | 'N') => '\n',
                Some(c) => c,
                None => break,
            },
            c if Some(c) == separator => {
                parts.push(String::new());
                continue;
            }
            c => c,
        };
        if let Some(part) = parts.last_mut() {
            part.push(c);
        }
    }
    parts
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cards_of_every_version_are_read() {
        let raw = "\u{feff}BEGIN:VCARD\r\nVERSION:3.0\r\nN:Doe;John;;;\r\nFN:John \r\n Doe\\, Jr.\r\n\
            item1.EMAIL;TYPE=\"a:b\";PREF=1:John@example.test\r\nEMAIL:second@example.test\r\n\
            CATEGORIES:Family,Work\\, old\r\nEND:VCARD\r\n\
            BEGIN:VCARD\nVERSION:2.1\n\
            N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=D0=9A=D0=BE=D0=B2=D0=B0=D0=BB=D1=\n=8C;=D0=9E=D0=BB=D0=B5=D0=BD=D0=B0;;;\n\
            EMAIL;INTERNET:olena@example.test\nEND:VCARD\n\
            BEGIN:VCARD\nFN:No address\nTEL:1\nEND:VCARD\nBEGIN:VCARD\nEMAIL:cut@example.test";
        let (cards, empty) = parse_vcards(raw.as_bytes());
        let found: Vec<_> = cards
            .iter()
            .map(|card| (card.name.as_deref().unwrap(), card.email.as_str()))
            .collect();
        assert_eq!(
            found,
            [
                ("John Doe, Jr.", "John@example.test"),
                ("John Doe, Jr.", "second@example.test"),
                ("Олена Коваль", "olena@example.test"),
            ]
        );
        assert_eq!(cards[0].categories, ["Family", "Work, old"]);
        assert!(cards[2].categories.is_empty());
        assert_eq!(empty, 1);
    }

    #[test]
    fn what_is_written_is_read_again() {
        let cards = [
            Card {
                name: Some("Doe; John\\ \"J\", Jr.\nEMAIL:x@y".into()),
                email: "a@example.test".into(),
                categories: vec!["Work, old".into(), "Сім'я".into()],
            },
            Card {
                email: "b@example.test".into(),
                ..Card::default()
            },
        ];
        let (read, empty) = parse_vcards(write_vcards(&cards).as_bytes());
        assert_eq!(read[0], cards[0]);
        assert_eq!(read[1].email, "b@example.test");
        assert_eq!((read.len(), empty), (2, 0));
    }

    #[test]
    fn broken_input_is_no_problem() {
        for raw in [
            "",
            ":",
            "BEGIN:VCARD",
            "END:VCARD",
            "FN;=:\\",
            "=\n=",
            "BEGIN:VCARD\nEMAIL;ENCODING=QUOTED-PRINTABLE:=4\u{e9}=\nEND:VCARD",
        ] {
            assert!(parse_vcards(raw.as_bytes()).0.is_empty());
        }
    }
}
