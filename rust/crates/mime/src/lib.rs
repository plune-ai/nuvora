//! Message parsing. Every input is hostile: sizes, nesting and part counts are bounded, and
//! no function here opens a file or a connection.

mod html;
pub mod lines;
mod vcard;

pub use html::{has_picture, sanitize_html, trackers};
pub use vcard::{Card, parse_vcards, write_vcards};

use base64::{Engine, engine::general_purpose::STANDARD};
use mail_parser::{AddressList, Message, MessageParser, MessagePart};
use nuvora_core::{Address, Headers};
use std::collections::HashMap;

/// Large enough for the attachment limits of the common providers with base64 overhead.
pub const MAX_MESSAGE_BYTES: usize = 64 * 1024 * 1024;
/// Images shown inside the body are embedded into the stored HTML up to this total.
const MAX_INLINE_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ParsedMessage {
    pub headers: Headers,
    pub text: Option<String>,
    /// As sent, with `cid:` images embedded. Not sanitized: see [`sanitize_html`].
    pub html: Option<String>,
    pub attachments: Vec<ParsedAttachment>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ParsedAttachment {
    pub filename: Option<String>,
    pub mime_type: Option<String>,
    pub content_id: Option<String>,
    /// Already embedded in `html`, so it is not offered as a file.
    pub embedded: bool,
    pub content: Vec<u8>,
}

fn parser() -> MessageParser {
    MessageParser::new()
        .max_depth(16)
        .max_parts(1000)
        .max_encoded_nesting(4)
}

/// Read the fields of a header block. Missing or broken fields stay empty.
pub fn parse_headers(raw: &[u8]) -> Headers {
    parser()
        .parse_headers(raw)
        .map(|message| headers(&message))
        .unwrap_or_default()
}

/// Parse a whole message. `None` when it is too large or is not a message at all.
pub fn parse_message(raw: &[u8]) -> Option<ParsedMessage> {
    if raw.len() > MAX_MESSAGE_BYTES {
        return None;
    }
    let message = parser().parse(raw)?;
    let has_html = message
        .html_body()
        .any(|part| part.is_content_type("text", "html"));
    let mut html = has_html
        .then(|| {
            message
                .html_body()
                .filter_map(|part| part.html_utf8())
                .collect::<Vec<_>>()
                .join("\n")
        })
        .filter(|html| !html.trim().is_empty());
    let text = join_text(&message);

    let mut attachments: Vec<_> = message.attachments().map(attachment).collect();
    if let Some(body) = &mut html {
        *body = embed_images(body, &mut attachments);
    }
    Some(ParsedMessage {
        headers: headers(&message),
        text,
        html,
        attachments,
    })
}

/// Decode a file name given as one `Content-Disposition` parameter, such as `filename="a.pdf"`
/// or `filename*=UTF-8''a%20b.pdf`.
pub fn attachment_name(parameter: &str) -> Option<String> {
    // A line break would let the value start a header of its own.
    let parameter = parameter.replace(['\r', '\n'], " ");
    let raw = format!("Content-Disposition: attachment; {parameter}\r\n\r\n");
    let message = parser().parse(raw.as_bytes())?;
    let name = message.attachment_name()?.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

fn join_text(message: &Message<'_>) -> Option<String> {
    let text = message
        .text_bodies()
        .map(|part| part.into_owned())
        .collect::<Vec<_>>()
        .join("\n");
    (!text.trim().is_empty()).then_some(text)
}

fn attachment(part: MessagePart<'_>) -> ParsedAttachment {
    let content = match part.nested() {
        // An attached message is saved as sent, not as its decoded parts.
        Some(_) => part.raw_body().to_vec(),
        None => part.decoded().into_owned(),
    };
    ParsedAttachment {
        filename: part.attachment_name().map(str::to_owned),
        mime_type: part.content_type().map(|kind| {
            let subtype = kind.subtype().unwrap_or("octet-stream");
            let mut name = format!("{}/{subtype}", kind.ctype());
            // For the preview. The file itself keeps its bytes.
            let charset = kind.attribute("charset").filter(|charset| {
                let word = |c: char| c.is_ascii_alphanumeric() || "-_.:".contains(c);
                kind.ctype().eq_ignore_ascii_case("text")
                    && !subtype.eq_ignore_ascii_case("calendar")
                    && charset.chars().all(word)
            });
            if let Some(charset) = charset {
                name.push_str(";charset=");
                name.push_str(charset);
            }
            name.to_ascii_lowercase()
        }),
        content_id: part.content_id().map(bare),
        embedded: false,
        content,
    }
}

/// Replace `cid:` references with `data:` URLs, so the body shows its own pictures while every
/// remote address stays blocked. Only raster formats: an SVG can carry markup.
fn embed_images(html: &str, attachments: &mut [ParsedAttachment]) -> String {
    let mut by_id: HashMap<String, usize> = HashMap::new();
    for (index, part) in attachments.iter().enumerate() {
        let raster = matches!(
            part.mime_type.as_deref(),
            Some(
                "image/png" | "image/jpeg" | "image/jpg" | "image/gif" | "image/webp" | "image/bmp"
            )
        );
        if let Some(id) = part.content_id.clone().filter(|_| raster) {
            by_id.entry(id).or_insert(index);
        }
    }
    let mut out = String::with_capacity(html.len());
    let mut budget = MAX_INLINE_BYTES;
    let mut rest = html;
    while let Some(at) = find_ignore_case(rest, "cid:") {
        let (before, from) = rest.split_at(at);
        out.push_str(before);
        let id_len = from[4..]
            .find(|c: char| matches!(c, '"' | '\'' | ')' | '>' | '<') || c.is_whitespace())
            .map_or(from.len(), |end| end + 4);
        let id = percent_decode(&from[4..id_len]);
        let part = by_id
            .get(&id)
            .map(|index| &mut attachments[*index])
            .filter(|part| part.content.len() <= budget);
        match part {
            Some(part) => {
                budget -= part.content.len();
                part.embedded = true;
                out.push_str("data:");
                out.push_str(part.mime_type.as_deref().unwrap_or("image/png"));
                out.push_str(";base64,");
                STANDARD.encode_string(&part.content, &mut out);
            }
            None => out.push_str(&from[..id_len]),
        }
        rest = &from[id_len..];
    }
    out.push_str(rest);
    out
}

fn find_ignore_case(text: &str, needle: &str) -> Option<usize> {
    text.as_bytes()
        .windows(needle.len())
        .position(|window| window.eq_ignore_ascii_case(needle.as_bytes()))
}

/// The text behind `%41` and the like. What is no such code stays as it is.
pub fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let hex = (bytes[at] == b'%')
            .then(|| bytes.get(at + 1..at + 3))
            .flatten()
            .and_then(|digits| std::str::from_utf8(digits).ok())
            .and_then(|digits| u8::from_str_radix(digits, 16).ok());
        match hex {
            Some(byte) => {
                out.push(byte);
                at += 3;
            }
            None => {
                out.push(bytes[at]);
                at += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn headers(message: &Message<'_>) -> Headers {
    let ids = |list: Option<mail_parser::TextList<'_>>| {
        let ids: Vec<_> = list?.iter().map(bracketed).collect();
        (!ids.is_empty()).then(|| ids.join(" "))
    };
    let raw = |name: &'static str| {
        let headers = message.headers();
        let value = headers.get(name)?;
        let text = String::from_utf8_lossy(value.raw_value());
        let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
        (!flat.is_empty()).then_some(flat)
    };
    Headers {
        message_id: message.message_id().map(bracketed),
        in_reply_to: ids(message.in_reply_to()),
        references: ids(message.references()),
        list_id: raw("List-Id").or_else(|| raw("List-Unsubscribe")),
        subject: message.subject().map(str::to_owned),
        from: addresses(message.from()),
        to: addresses(message.to()),
        cc: addresses(message.cc()),
        bcc: addresses(message.bcc()),
        reply_to: addresses(message.reply_to()),
        date: message
            .date()
            .filter(mail_parser::DateTime::is_valid)
            .map(|date| date.to_timestamp().saturating_mul(1000)),
    }
}

fn addresses(list: Option<AddressList<'_>>) -> Vec<Address> {
    list.into_iter()
        .flat_map(|list| list.mailboxes().collect::<Vec<_>>())
        .filter_map(|mailbox| {
            Some(Address {
                name: mailbox
                    .name()
                    .map(str::trim)
                    .filter(|name| !name.is_empty())
                    .map(str::to_owned),
                address: mailbox.address()?.trim().to_owned(),
            })
        })
        .filter(|address| !address.address.is_empty())
        .collect()
}

fn bare(id: &str) -> String {
    id.trim().trim_matches(['<', '>']).to_owned()
}

fn bracketed(id: &str) -> String {
    format!("<{}>", bare(id))
}

#[cfg(test)]
mod tests {
    use super::*;

    const RICH: &[u8] = b"From: =?UTF-8?Q?Caf=C3=A9_Owner?= <Owner@Example.test>\r\n\
To: \"Doe, John\" <john@example.test>, team@example.test\r\n\
Subject: =?UTF-8?B?0J/RgNC40LLRltGC?=\r\n\
Date: Mon, 21 Dec 2026 10:00:00 +0200\r\n\
Message-ID: <m2@example.test>\r\n\
In-Reply-To: <m1@example.test>\r\n\
References: <m0@example.test>\r\n <m1@example.test>\r\n\
List-Id: News\r\n <news.example.test>\r\n\
MIME-Version: 1.0\r\n\
Content-Type: multipart/mixed; boundary=mix\r\n\r\n\
--mix\r\nContent-Type: multipart/related; boundary=rel\r\n\r\n\
--rel\r\nContent-Type: multipart/alternative; boundary=alt\r\n\r\n\
--alt\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nCaf=C3=A9 plain\r\n\
--alt\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Hi</p><img src=\"cid:logo%40x\"><img src=\"CID:absent\">\r\n--alt--\r\n\
--rel\r\nContent-Type: image/png\r\nContent-ID: <logo@x>\r\nContent-Disposition: inline; filename=logo.png\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw==\r\n--rel--\r\n\
--mix\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=\"plan.pdf\"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERg==\r\n--mix--\r\n";

    #[test]
    fn reads_headers_bodies_and_attachments() {
        let message = parse_message(RICH).unwrap();
        let headers = &message.headers;
        assert_eq!(headers.subject.as_deref(), Some("Привіт"));
        assert_eq!(headers.from[0].name.as_deref(), Some("Café Owner"));
        assert_eq!(headers.to.len(), 2);
        assert_eq!(headers.to[0].name.as_deref(), Some("Doe, John"));
        assert_eq!(headers.message_id.as_deref(), Some("<m2@example.test>"));
        assert_eq!(headers.in_reply_to.as_deref(), Some("<m1@example.test>"));
        assert_eq!(
            headers.references.as_deref(),
            Some("<m0@example.test> <m1@example.test>")
        );
        assert_eq!(headers.list_id.as_deref(), Some("News <news.example.test>"));
        assert_eq!(headers.date, Some(1_797_840_000_000));
        assert_eq!(message.text.as_deref().map(str::trim), Some("Café plain"));
        let html = message.html.unwrap();
        assert!(html.contains("data:image/png;base64,iVBORw=="), "{html}");
        assert!(html.contains("CID:absent"));
        let files: Vec<_> = message
            .attachments
            .iter()
            .map(|part| (part.filename.as_deref(), part.embedded, part.content.len()))
            .collect();
        assert_eq!(
            files,
            [(Some("logo.png"), true, 4), (Some("plan.pdf"), false, 4)]
        );
        assert_eq!(&parse_headers(RICH), headers);
    }

    #[test]
    fn html_only_mail_still_has_text_to_search() {
        let message =
            parse_message(b"Subject: x\r\nContent-Type: text/html\r\n\r\n<p>Pay <b>now</b></p>")
                .unwrap();
        assert!(message.html.is_some());
        assert!(message.text.unwrap().contains("Pay now"));
        let plain = parse_message(b"Subject: x\r\n\r\njust text").unwrap();
        assert_eq!(plain.html, None);
    }

    #[test]
    fn decodes_attachment_names() {
        for (parameter, name) in [
            ("filename=\"plan \\\"v2\\\".pdf\"", "plan \"v2\".pdf"),
            ("filename=\"=?UTF-8?B?0LfQstGW0YIucGRm?=\"", "звіт.pdf"),
            ("filename*=UTF-8''%D0%B7%D0%B2%D1%96%D1%82.pdf", "звіт.pdf"),
        ] {
            assert_eq!(
                attachment_name(parameter).as_deref(),
                Some(name),
                "{parameter}"
            );
        }
        assert_eq!(attachment_name("filename=\"\""), None);
    }

    /// Cut and corrupt a real message at every position: nothing may panic or hang.
    #[test]
    fn damaged_messages_never_panic() {
        for end in 0..RICH.len() {
            let _ = parse_message(&RICH[..end]);
            let _ = parse_headers(&RICH[..end]);
        }
        let mut state = 0x2545_F491_4F6C_DD1D_u64;
        for _ in 0..3000 {
            let mut bytes = RICH.to_vec();
            for _ in 0..8 {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                let at = state as usize % bytes.len();
                bytes[at] = (state >> 32) as u8;
            }
            if let Some(message) = parse_message(&bytes) {
                let _ = message.html.as_deref().map(sanitize_html);
            }
        }
    }

    #[test]
    fn deep_nesting_is_bounded() {
        let mut raw = String::from("Subject: deep\r\n");
        for level in 0..5000 {
            raw.push_str(&format!(
                "Content-Type: multipart/mixed; boundary=b{level}\r\n\r\n--b{level}\r\n"
            ));
        }
        let _ = parse_message(raw.as_bytes());
    }

    #[test]
    fn a_text_file_keeps_its_bytes_and_the_name_of_its_letters() {
        let raw = b"Content-Type: multipart/mixed; boundary=b\r\n\r\n\
            --b\r\nContent-Type: text/plain\r\n\r\nHi\r\n\
            --b\r\nContent-Type: Text/CSV; charset=\"Windows-1251\"; name=a.csv\r\n\
            Content-Disposition: attachment\r\n\r\n\xcf\xeb\xe0\xed\r\n\
            --b\r\nContent-Type: text/plain; charset=\"a,b;c\"; name=b.txt\r\n\
            Content-Disposition: attachment\r\n\r\nPlan\r\n--b--\r\n";
        let files = parse_message(raw).unwrap().attachments;
        let kinds: Vec<_> = files.iter().map(|file| file.mime_type.as_deref()).collect();
        assert_eq!(
            kinds,
            [Some("text/csv;charset=windows-1251"), Some("text/plain")]
        );
        assert_eq!(files[0].content, b"\xcf\xeb\xe0\xed");
    }

    /// Some programs send the calendar part only as another form of the text.
    #[test]
    fn an_invitation_without_a_file_name_is_still_a_file() {
        let raw = b"Content-Type: multipart/alternative; boundary=b\r\n\r\n\
            --b\r\nContent-Type: text/plain\r\n\r\nCome\r\n\
            --b\r\nContent-Type: text/html\r\n\r\n<p>Come</p>\r\n\
            --b\r\nContent-Type: text/calendar; method=REQUEST; charset=utf-8\r\n\
            Content-Transfer-Encoding: base64\r\n\r\nQkVHSU46VkNBTEVOREFS\r\n--b--\r\n";
        let message = parse_message(raw).unwrap();
        assert!(message.text.unwrap().trim() == "Come");
        let [file] = &message.attachments[..] else {
            panic!("{:?}", message.attachments);
        };
        assert_eq!(file.mime_type.as_deref(), Some("text/calendar"));
        assert_eq!(file.content, b"BEGIN:VCALENDAR");
    }
}
