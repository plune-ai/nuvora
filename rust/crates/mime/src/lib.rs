use mail_parser::MessageParser;

pub const MAX_WIRE_BYTES: usize = 256 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub struct PlainProjection {
    pub subject: String,
    pub text: Option<String>,
}

/// Decode only inline plain text. No HTML fallback, file access, or external resources.
pub fn decode_plain(raw: &[u8]) -> Option<PlainProjection> {
    if raw.len() > MAX_WIRE_BYTES || !raw.windows(4).any(|part| part == b"\r\n\r\n") {
        return None;
    }
    let message = MessageParser::new()
        .max_depth(12)
        .max_parts(64)
        .max_encoded_nesting(0)
        .parse(raw)?;
    if message.parts().any(|part| !part.flags().is_empty()) {
        return None;
    }
    let subject = message.subject()?.to_string();
    if subject.len() > 4096 {
        return None;
    }
    let plain = message.text_body().find(|part| {
        !part.is_attachment()
            && !part.is_content_type("text", "html")
            && (part.is_content_type("text", "plain") || part.content_type().is_none())
    });
    let text = match plain {
        None => None,
        Some(part) => {
            let (text, problems) = part.text_checked()?;
            use mail_parser::DecodeProblems;
            if problems.contains(DecodeProblems::MALFORMED_TRANSFER_ENCODING)
                || problems.contains(DecodeProblems::MALFORMED_CHARSET)
            {
                return None;
            }
            if problems.is_empty() {
                Some(text.into_owned())
            } else {
                None
            }
        }
    };
    Some(PlainProjection { subject, text })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn decodes_plain_alternative_and_ignores_html_and_attachments() {
        let bytes=b"Subject: =?UTF-8?Q?Caf=C3=A9?=\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=fixture\r\n\r\n--fixture\r\nContent-Type: text/html\r\n\r\n<img src=\"https://example.test/never\">\r\n--fixture\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nCaf=C3=A9 notes\r\n--fixture\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename=x.txt\r\n\r\nAttachment not body\r\n--fixture--\r\n";
        assert_eq!(
            decode_plain(bytes),
            Some(PlainProjection {
                subject: "Café".into(),
                text: Some("Café notes".into())
            })
        );
        assert_eq!(
            decode_plain(b"Subject: HTML\r\nContent-Type: text/html\r\n\r\n<b>ignored</b>")
                .unwrap()
                .text,
            None
        );
        assert_eq!(decode_plain(b"malformed"), None);
        assert_eq!(decode_plain(&vec![b'a'; MAX_WIRE_BYTES + 1]), None);
    }
}
