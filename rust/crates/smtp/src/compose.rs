use lettre::{
    Address as SmtpAddress, Message,
    address::Envelope,
    message::{Attachment, Mailbox, MultiPart, SinglePart, header::ContentType},
};
use nuvora_core::{Address, ComposedMessage};
use std::{fmt, path::PathBuf};

#[derive(Debug, Eq, PartialEq)]
pub enum ComposeError {
    NoRecipients,
    /// The text that is not an email address.
    InvalidAddress(String),
    /// The name of the file that could not be read.
    MissingFile(String),
    Invalid,
}

impl fmt::Display for ComposeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NoRecipients => f.write_str("Add at least one recipient."),
            Self::InvalidAddress(text) => write!(f, "This is not an email address: {text}"),
            Self::MissingFile(name) => write!(f, "The attached file cannot be read: {name}"),
            Self::Invalid => f.write_str("The message could not be built."),
        }
    }
}

impl std::error::Error for ComposeError {}

/// A finished message: its bytes and who gets it.
#[derive(Clone, Debug)]
pub struct Outgoing {
    pub(crate) envelope: Envelope,
    /// Without the Bcc header.
    pub raw: Vec<u8>,
}

/// Build the message once; every delivery attempt then sends the same bytes and Message-ID.
pub async fn compose(from: &Address, message: &ComposedMessage) -> Result<Outgoing, ComposeError> {
    build(from, message, false).await
}

/// The bytes to keep in the Drafts folder: unfinished is fine, and Bcc stays readable.
pub async fn compose_draft(
    from: &Address,
    message: &ComposedMessage,
) -> Result<Vec<u8>, ComposeError> {
    Ok(build(from, message, true).await?.raw)
}

/// Find a wrong address while the person can still correct it, not when the message leaves.
pub fn check_recipients(message: &ComposedMessage) -> Result<(), ComposeError> {
    let mut people = message.to.iter().chain(&message.cc).chain(&message.bcc);
    people.try_for_each(|person| mailbox(person).map(|_| ()))
}

async fn build(
    from: &Address,
    message: &ComposedMessage,
    draft: bool,
) -> Result<Outgoing, ComposeError> {
    let sender: SmtpAddress = from
        .address
        .trim()
        .parse()
        .map_err(|_| ComposeError::InvalidAddress(from.address.clone()))?;
    let mut builder = Message::builder()
        .from(Mailbox::new(from.name.clone(), sender.clone()))
        .subject(&message.subject)
        .message_id(message.message_id.clone());
    if draft {
        // The builder insists on a recipient; a draft may not have one yet.
        let envelope = Envelope::new(Some(sender.clone()), vec![sender]);
        builder = builder
            .envelope(envelope.map_err(|_| ComposeError::Invalid)?)
            .keep_bcc();
    } else if message.to.is_empty() && message.cc.is_empty() && message.bcc.is_empty() {
        return Err(ComposeError::NoRecipients);
    }
    for person in &message.to {
        builder = builder.to(mailbox(person)?);
    }
    for person in &message.cc {
        builder = builder.cc(mailbox(person)?);
    }
    for person in &message.bcc {
        builder = builder.bcc(mailbox(person)?);
    }
    if let Some(id) = &message.in_reply_to {
        builder = builder.in_reply_to(one_line(id));
    }
    if let Some(ids) = &message.references {
        builder = builder.references(one_line(ids));
    }

    let (mut inline, mut files) = (Vec::new(), Vec::new());
    for attachment in &message.attachments {
        let missing = || ComposeError::MissingFile(attachment.filename.clone());
        let content = match (&attachment.content, &attachment.path) {
            (Some(text), _) => text.clone().into_bytes(),
            (None, Some(path)) => tokio::fs::read(PathBuf::from(path))
                .await
                .map_err(|_| missing())?,
            (None, None) => return Err(missing()),
        };
        let kind = attachment
            .content_type
            .as_deref()
            .or_else(|| known_type(&attachment.filename, &content))
            .and_then(|kind| ContentType::parse(kind).ok())
            .or_else(|| ContentType::parse("application/octet-stream").ok())
            .ok_or(ComposeError::Invalid)?;
        match &attachment.cid {
            Some(cid) => inline.push(Attachment::new_inline(one_line(cid)).body(content, kind)),
            None => files.push(Attachment::new(attachment.filename.clone()).body(content, kind)),
        }
    }

    let text = message.text.clone().unwrap_or_default();
    let body = match &message.html {
        None => Body::Single(SinglePart::plain(text)),
        Some(html) => {
            let html = SinglePart::html(html.clone());
            let alternative = MultiPart::alternative().singlepart(SinglePart::plain(text));
            Body::Multi(if inline.is_empty() {
                alternative.singlepart(html)
            } else {
                let related = MultiPart::related().singlepart(html);
                alternative.multipart(inline.into_iter().fold(related, MultiPart::singlepart))
            })
        }
    };
    let built = if files.is_empty() {
        match body {
            Body::Single(part) => builder.singlepart(part),
            Body::Multi(part) => builder.multipart(part),
        }
    } else {
        let mixed = match body {
            Body::Single(part) => MultiPart::mixed().singlepart(part),
            Body::Multi(part) => MultiPart::mixed().multipart(part),
        };
        builder.multipart(files.into_iter().fold(mixed, MultiPart::singlepart))
    }
    .map_err(|_| ComposeError::Invalid)?;
    Ok(Outgoing {
        envelope: built.envelope().clone(),
        raw: built.formatted(),
    })
}

/// The type of a file by the ending of its name, for the kinds that mail programs show themselves.
/// A message in a file is left out: it may not be encoded like a file (RFC 2046, section 5.2.1).
fn known_type(name: &str, content: &[u8]) -> Option<&'static str> {
    let (_, ending) = name.rsplit_once('.')?;
    Some(match ending.to_ascii_lowercase().as_str() {
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "heic" => "image/heic",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "zip" => "application/zip",
        "ics" => "text/calendar; charset=utf-8",
        "vcf" => "text/vcard; charset=utf-8",
        "csv" if std::str::from_utf8(content).is_ok() => "text/csv; charset=utf-8",
        "txt" if std::str::from_utf8(content).is_ok() => "text/plain; charset=utf-8",
        "doc" => "application/msword",
        "xls" => "application/vnd.ms-excel",
        "ppt" => "application/vnd.ms-powerpoint",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "odt" => "application/vnd.oasis.opendocument.text",
        "ods" => "application/vnd.oasis.opendocument.spreadsheet",
        "odp" => "application/vnd.oasis.opendocument.presentation",
        _ => return None,
    })
}

enum Body {
    Single(SinglePart),
    Multi(MultiPart),
}

/// `ann@example.test` or `Ann <ann@example.test>`.
fn mailbox(text: &str) -> Result<Mailbox, ComposeError> {
    text.trim()
        .parse()
        .map_err(|_| ComposeError::InvalidAddress(text.to_owned()))
}

/// Header values from other people's mail: a line break would start a header of its own.
fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_quoted_name_is_read_as_it_was_written() {
        for (text, name) in [
            (r#""Lee, Bo" <a@example.test>"#, "Lee, Bo"),
            (r#""Help (EU)" <a@example.test>"#, "Help (EU)"),
            (r#""ann@x.test" <a@example.test>"#, "ann@x.test"),
            (r#""Bo \\ \"B;\" Lee" <a@example.test>"#, r#"Bo \ "B;" Lee"#),
            (r#"".NET" <a@example.test>"#, ".NET"),
            ("J. Ivaş-Li <a@example.test>", "J. Ivaş-Li"),
        ] {
            let person = mailbox(text).unwrap();
            assert_eq!(person.name.as_deref(), Some(name));
            assert_eq!(person.email.to_string(), "a@example.test");
        }
        // Without quotes it is not clear who is meant: a comma may be missing.
        assert!(mailbox("Help (EU) <a@example.test>").is_err());
        assert!(mailbox("ann@x.test Bo <a@example.test>").is_err());
    }
}
