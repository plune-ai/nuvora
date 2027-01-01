//! Contacts in vCard files, versions 2.1 to 4.0: the name, the addresses and the categories. Phone
//! numbers and the like are carried along as they are.

use crate::lines::{escape, filled, fold, lines, split, value_start};
use mail_parser::decoders::charsets::charset_decoder;
use std::fmt::Write;

/// One address. A card with several gives several of these.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Card {
    pub name: Option<String>,
    pub email: String,
    pub categories: Vec<String>,
    /// The lines of [`CARRIED`], as version 3 has them.
    pub details: String,
}

/// Kept for the next program, although nothing here shows them. Photos are left out: they would
/// make every list of contacts heavy.
const CARRIED: [&str; 13] = [
    "TEL",
    "ADR",
    "ORG",
    "TITLE",
    "ROLE",
    "NOTE",
    "URL",
    "BDAY",
    "NICKNAME",
    "IMPP",
    "X-ANNIVERSARY",
    "X-SOCIALPROFILE",
    // A date with a name of its own, which is in the group.
    "X-ABDATE",
];

/// The cards with an address, and how many had none.
pub fn parse_vcards(raw: &[u8]) -> (Vec<Card>, usize) {
    let (mut cards, mut empty) = (Vec::new(), 0);
    let mut open = false;
    let (mut full, mut parts) = (None, None);
    let (mut emails, mut categories) = (Vec::<String>::new(), Vec::new());
    // Whole lines with their group, and the names that some of the groups have.
    let mut details = Vec::<(String, String)>::new();
    let mut labels = Vec::<(String, String)>::new();
    for line in lines(raw) {
        let Some(colon) = value_start(&line) else {
            continue;
        };
        let (head, value) = (&line[..colon], &line[colon + 1..]);
        let head = String::from_utf8_lossy(head).to_uppercase();
        let mut head = head.split(';');
        // `item1.EMAIL`: a group that only ties lines together.
        let property = head.next().unwrap_or_default().trim();
        let (group, property) = property.rsplit_once('.').unwrap_or(("", property));
        // Words of version 4: version 3 has them only as private ones.
        let property = match property {
            "ANNIVERSARY" => "X-ANNIVERSARY",
            "SOCIALPROFILE" => "X-SOCIALPROFILE",
            property => property,
        };
        let parameters: Vec<_> = head.collect();
        let value = decode(value, &parameters);
        match property {
            "BEGIN" if value.trim().eq_ignore_ascii_case("VCARD") => {
                open = true;
                (full, parts) = (None, None);
                emails.clear();
                categories.clear();
                details.clear();
                labels.clear();
            }
            "END" if open => {
                open = false;
                empty += usize::from(emails.is_empty());
                let name = full.take().or(parts.take());
                cards.extend(emails.drain(..).map(|email| Card {
                    name: name.clone(),
                    email,
                    categories: categories.clone(),
                    details: named(&details, &labels),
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
                let email = split(value.trim(), None).concat();
                let email = without_scheme(&email, "mailto:");
                let bad = |c: char| c.is_whitespace() || c.is_control() || "<>,;".contains(c);
                if email.contains('@') && !email.contains(bad) {
                    emails.push(email.to_owned());
                }
            }
            "CATEGORIES" => {
                let names = split(&value, Some(',')).into_iter();
                categories.extend(names.filter_map(filled));
            }
            name if CARRIED.contains(&name) => {
                let line = carried(name, &parameters, &value);
                details.extend(line.map(|line| (group.to_owned(), line)));
            }
            // How some address books name a number in the words of a person.
            "X-ABLABEL" => {
                let word = |c: char| c.is_ascii_alphanumeric() || c == '-';
                if !group.is_empty() && group.chars().all(word) {
                    let line = carried("X-ABLabel", &[], &value);
                    labels.extend(line.map(|line| (group.to_owned(), line)));
                }
            }
            _ => {}
        }
    }
    (cards, empty)
}

/// Schemes are the same in any letter case (RFC 3986, section 3.1).
fn without_scheme<'a>(value: &'a str, scheme: &str) -> &'a str {
    match value.split_at_checked(scheme.len()) {
        Some((start, rest)) if start.eq_ignore_ascii_case(scheme) => rest,
        _ => value,
    }
}

/// The lines of one card. A group stays only where it ties a line to its name.
fn named(details: &[(String, String)], labels: &[(String, String)]) -> String {
    let mut text = String::new();
    for (group, line) in details {
        match labels.iter().find(|(name, _)| name == group) {
            Some((_, label)) => {
                let _ = write!(text, "{group}.{line}{group}.{label}");
            }
            None => text.push_str(line),
        }
    }
    text
}

/// One line for a version 3 file. `None` when it says nothing.
fn carried(name: &str, parameters: &[&str], value: &str) -> Option<String> {
    let value = value.trim();
    // Version 4 may write a phone number as a link.
    let value = without_scheme(value, "tel:");
    // An address without a word is still five separators.
    value.chars().find(|c| !c.is_whitespace() && *c != ';')?;
    // Version 2.1 has real line ends inside a quoted-printable value.
    let value = value.replace("\r\n", "\n").replace(['\r', '\n'], "\\n");
    // Version 2.1 writes `CELL` where the others write `TYPE=CELL`.
    let kinds = parameters.iter().filter_map(|known| {
        let bare = !known.contains('=') && !known.contains("QUOTED") && !known.contains("BIT");
        known.strip_prefix("TYPE=").or(bare.then_some(*known))
    });
    let kinds = kinds.flat_map(|kinds| kinds.split(','));
    let kinds = kinds.map(|kind| kind.trim().trim_matches('"'));
    let word = |c: char| c.is_ascii_alphanumeric() || c == '-';
    let kinds = kinds.filter(|kind| !kind.is_empty() && kind.chars().all(word));
    let kinds: Vec<_> = kinds.collect();
    Some(match kinds.is_empty() {
        true => format!("{name}:{value}\r\n"),
        false => format!("{name};TYPE={}:{value}\r\n", kinds.join(",")),
    })
}

/// All cards as one file that other programs read.
pub fn write_vcards(cards: &[Card]) -> String {
    let mut text = String::new();
    for card in cards {
        // `N` has to be there in version 3, and nothing here knows which word is the family name.
        let name = escape(card.name.as_deref().unwrap_or(&card.email));
        let _ = write!(
            text,
            "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:{name}\r\nN:;{name};;;\r\nEMAIL:{}\r\n",
            escape(&card.email)
        );
        if !card.categories.is_empty() {
            let names: Vec<_> = card.categories.iter().map(|name| escape(name)).collect();
            let _ = write!(text, "CATEGORIES:{}\r\n", names.join(","));
        }
        text.push_str(&card.details);
        text.push_str("END:VCARD\r\n");
    }
    let mut file = String::with_capacity(text.len());
    for line in text.lines() {
        fold(&mut file, line);
    }
    file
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

#[cfg(test)]
mod tests {
    use super::*;

    /// Nothing may panic, whatever the bytes are, and what is written can be read again.
    #[test]
    fn a_file_with_wrong_bytes_does_no_harm() {
        let whole = "BEGIN:VCARD\r\nVERSION:2.1\r\nN;CHARSET=KOI8-R;ENCODING=QUOTED-PRINTABLE:=D0=\r\n\
            =9A;Ann;;;\r\nitem1.EMAIL;TYPE=\"a:b\":mailto:ann@example.test\r\nitem1.X-ABLabel:Work\r\n\
            TEL;CELL:tel:+1\r\nCATEGORIES:A\\,b,c\r\nNOTE:one\r\n  two\r\nEND:VCARD\r\n"
            .repeat(2);
        let good = b"=:;,.\"\\\r\n \t9A\xff\xd0";
        let mut state = 0x2545_F491_4F6C_DD1D_u64;
        let mut read = 0;
        for _ in 0..3000 {
            let mut bytes = whole.clone().into_bytes();
            for _ in 0..4 {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                let place = state as usize % bytes.len();
                bytes[place] = good[(state >> 32) as usize % good.len()];
            }
            let (cards, _) = parse_vcards(&bytes);
            let (again, _) = parse_vcards(write_vcards(&cards).as_bytes());
            let people = |cards: &[Card]| cards.iter().map(|card| card.email.clone()).collect();
            let (before, after): (Vec<_>, Vec<_>) = (people(&cards), people(&again));
            assert_eq!(before, after, "{}", write_vcards(&cards));
            read += cards.len();
        }
        assert!(read > 3000, "{read}");
    }

    /// Each line that goes on made the parser read the whole head again.
    #[test]
    fn a_long_head_does_not_keep_the_computer_busy() {
        let start = std::time::Instant::now();
        let head = format!("X;ENCODING=QUOTED-PRINTABLE;Y={}:=\n", "a".repeat(300_000));
        assert_eq!(
            lines((head + &"x=\n".repeat(30_000)).as_bytes()).len(),
            30_002
        );
        assert!(start.elapsed().as_secs() < 20, "{:?}", start.elapsed());
    }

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
    fn a_soft_line_break_keeps_the_space_after_it() {
        let raw = "BEGIN:VCARD\nVERSION:2.1\nFN;ENCODING=QUOTED-PRINTABLE:Anna=\n Bell\n\
            EMAIL:a@example.test\nEND:VCARD";
        let (cards, _) = parse_vcards(raw.as_bytes());
        assert_eq!(cards[0].name.as_deref(), Some("Anna Bell"));
    }

    #[test]
    fn phone_numbers_and_the_like_come_along() {
        let raw = "BEGIN:VCARD\nVERSION:2.1\nEMAIL:a@example.test\nTEL;CELL;PREF:+1 555\n\
            NOTE;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:=D0=94=D1=96=D0=BC=0D=0AEND:VCARD\n\
            ADR;HOME:;;;;;;\nPHOTO;ENCODING=BASE64:AAAA\nEND:VCARD\n\
            BEGIN:VCARD\nVERSION:4.0\nEMAIL:b@example.test\n\
            item1.TEL;VALUE=uri;TYPE=\"voice,home\":tel:+44-20\n\
            ADR;TYPE=work:;;Main St\\, 1;Lviv;;79000;UA\nORG:Example;Sales\n\
            IMPP;TYPE=home:im:bo@example.test\nEND:VCARD\n\
            BEGIN:VCARD\nEMAIL:c@example.test\nEND:VCARD";
        let (cards, _) = parse_vcards(raw.as_bytes());
        let details: Vec<_> = cards.iter().map(|card| &*card.details).collect();
        assert_eq!(
            details,
            [
                // The line end inside the note cannot end the card.
                "TEL;TYPE=CELL,PREF:+1 555\r\nNOTE:Дім\\nEND:VCARD\r\n",
                "TEL;TYPE=VOICE,HOME:+44-20\r\n\
                 ADR;TYPE=WORK:;;Main St\\, 1;Lviv;;79000;UA\r\nORG:Example;Sales\r\n\
                 IMPP;TYPE=HOME:im:bo@example.test\r\n",
                "",
            ]
        );
        assert_eq!(
            parse_vcards(write_vcards(&cards).as_bytes()).0[1].details,
            details[1]
        );
    }

    #[test]
    fn an_anniversary_and_a_profile_come_along() {
        let raw = "BEGIN:VCARD\nVERSION:4.0\nEMAIL:a@example.test\n\
            ANNIVERSARY;VALUE=date-and-or-time:20090808\n\
            SOCIALPROFILE;SERVICE-TYPE=Mastodon:https://example.com/@foo\nEND:VCARD\n\
            BEGIN:VCARD\nVERSION:3.0\nEMAIL:b@example.test\nX-ANNIVERSARY:2009-08-08\n\
            X-SOCIALPROFILE;type=twitter:https://example.com/bo\n\
            item1.X-ABDATE;type=pref:2009-08-08\n\
            item1.X-ABLabel:_$!<Anniversary>!$_\nEND:VCARD";
        let (cards, _) = parse_vcards(raw.as_bytes());
        let details: Vec<_> = cards.iter().map(|card| &*card.details).collect();
        assert_eq!(
            details,
            [
                "X-ANNIVERSARY:20090808\r\nX-SOCIALPROFILE:https://example.com/@foo\r\n",
                "X-ANNIVERSARY:2009-08-08\r\n\
                 X-SOCIALPROFILE;TYPE=TWITTER:https://example.com/bo\r\n\
                 ITEM1.X-ABDATE;TYPE=PREF:2009-08-08\r\n\
                 ITEM1.X-ABLabel:_$!<Anniversary>!$_\r\n",
            ]
        );
        let (again, _) = parse_vcards(write_vcards(&cards).as_bytes());
        assert!(again.iter().map(|card| &*card.details).eq(details));
    }

    #[test]
    fn a_link_is_read_in_any_letter_case() {
        let raw = "BEGIN:VCARD\nEMAIL:MAILTO:ann@example.test\nTEL;VALUE=uri:TEL:+44-20\n\
            EMAIL:ї@example.test\nEND:VCARD";
        let (cards, _) = parse_vcards(raw.as_bytes());
        let emails: Vec<_> = cards.iter().map(|card| &*card.email).collect();
        assert_eq!(emails, ["ann@example.test", "ї@example.test"]);
        assert_eq!(cards[0].details, "TEL:+44-20\r\n");
    }

    #[test]
    fn a_long_line_is_folded_and_read_whole() {
        let card = Card {
            name: Some("Довге ім'я, ".repeat(20).trim().into()),
            email: "a@example.test".into(),
            details: format!("NOTE:{}\r\n", "Подзвонити після обіду. ".repeat(20).trim()),
            ..Card::default()
        };
        let file = write_vcards(std::slice::from_ref(&card));
        assert!(file.split("\r\n").all(|line| line.len() <= 75), "{file}");
        assert_eq!(parse_vcards(file.as_bytes()).0, [card]);
    }

    #[test]
    fn a_number_keeps_the_name_that_a_person_gave_it() {
        let raw = "BEGIN:VCARD\nEMAIL:a@example.test\nitem1.X-ABLabel:Дача\nitem1.TEL:+1 555\n\
            item2.TEL:+1 556\nitem3.EMAIL:b@example.test\nitem3.X-ABLabel:Old\nEND:VCARD\n\
            BEGIN:VCARD\nEMAIL:c@example.test\nitem1.TEL:+1 557\nEND:VCARD";
        let (cards, _) = parse_vcards(raw.as_bytes());
        let kept = "ITEM1.TEL:+1 555\r\nITEM1.X-ABLabel:Дача\r\nTEL:+1 556\r\n";
        let details: Vec<_> = cards.iter().map(|card| &*card.details).collect();
        assert_eq!(details, [kept, kept, "TEL:+1 557\r\n"]);
        assert_eq!(
            parse_vcards(write_vcards(&cards).as_bytes()).0[0].details,
            kept
        );
    }

    #[test]
    fn what_is_written_is_read_again() {
        let cards = [
            Card {
                name: Some("Doe; John\\ \"J\", Jr.\nEMAIL:x@y".into()),
                email: "a@example.test".into(),
                categories: vec!["Work, old".into(), "Сім'я".into()],
                details: "TEL;TYPE=CELL:+1 555\r\nNOTE:one\\, two\\nthree\r\n".into(),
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
