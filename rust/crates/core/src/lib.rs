//! Mail types shared by the protocol crates and the store. No I/O and no UI.

pub mod view;

use serde::{Deserialize, Serialize};
use std::fmt;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ServerConfig {
    pub host: String,
    pub port: u16,
    /// `true`: TLS from the first byte. `false`: the connection must upgrade with STARTTLS.
    /// There is no plaintext mode.
    pub implicit_tls: bool,
}

/// What a login needs. `Debug` never prints the secret.
#[derive(Clone, Eq, PartialEq)]
pub enum Credentials {
    Password { user: String, password: String },
    XOAuth2 { user: String, access_token: String },
}

impl Credentials {
    pub fn user(&self) -> &str {
        match self {
            Self::Password { user, .. } | Self::XOAuth2 { user, .. } => user,
        }
    }
}

impl fmt::Debug for Credentials {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let kind = match self {
            Self::Password { .. } => "Password",
            Self::XOAuth2 { .. } => "XOAuth2",
        };
        f.debug_struct(kind).finish_non_exhaustive()
    }
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Address {
    pub name: Option<String>,
    pub address: String,
}

/// The message flags mirrored from the server.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Flags {
    pub seen: bool,
    pub flagged: bool,
    pub answered: bool,
    pub deleted: bool,
}

/// What the server says about a message that is already here.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct MessageState {
    pub uid: u32,
    pub flags: Flags,
    /// Gmail user labels; `None` when the server has no labels at all.
    pub labels: Option<Vec<String>>,
}

/// The well-known purpose of a folder (RFC 6154), as stored in `folders.role`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FolderRole {
    Drafts,
    Sent,
    Junk,
    Trash,
    Archive,
}

impl FolderRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Drafts => "drafts",
            Self::Sent => "sent",
            Self::Junk => "junk",
            Self::Trash => "trash",
            Self::Archive => "archive",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Mailbox {
    pub name: String,
    pub role: Option<FolderRole>,
}

/// The header fields the message list, threading and lanes need.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Headers {
    pub message_id: Option<String>,
    pub in_reply_to: Option<String>,
    /// Space-separated Message-IDs.
    pub references: Option<String>,
    /// `List-Id`, or `List-Unsubscribe` when the sender sets only that one.
    pub list_id: Option<String>,
    pub subject: Option<String>,
    pub from: Vec<Address>,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    /// Only a draft has it.
    pub bcc: Vec<Address>,
    pub reply_to: Vec<Address>,
    /// Epoch milliseconds.
    pub date: Option<i64>,
}

/// One part of a message that is worth an `attachments` row.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct AttachmentPart {
    pub filename: Option<String>,
    pub mime_type: Option<String>,
    pub size: Option<i64>,
    pub content_id: Option<String>,
    pub part_id: Option<String>,
    /// Shown inside the body (a `cid:` image), so it must not light the paperclip.
    pub inline: bool,
}

/// Reply subject prefixes: `AW` in German, `SV` in Swedish, Danish and Norwegian, `Odp` in Polish.
pub const REPLY_PREFIXES: [&str; 4] = ["re", "aw", "sv", "odp"];
/// Forward subject prefixes: `WG` in German.
pub const FORWARD_PREFIXES: [&str; 4] = ["fwd", "fw", "forward", "wg"];
/// Every reply or forward subject prefix dropped when grouping conversations.
pub const SUBJECT_PREFIXES: [&str; REPLY_PREFIXES.len() + FORWARD_PREFIXES.len()] = {
    let mut all = [""; REPLY_PREFIXES.len() + FORWARD_PREFIXES.len()];
    let mut i = 0;
    while i < REPLY_PREFIXES.len() {
        all[i] = REPLY_PREFIXES[i];
        i += 1;
    }
    let mut j = 0;
    while j < FORWARD_PREFIXES.len() {
        all[REPLY_PREFIXES.len() + j] = FORWARD_PREFIXES[j];
        j += 1;
    }
    all
};

/// The subject without the `known` words before it: `Re:`, `Re[2]:` and the like.
pub fn without_prefixes<'a>(subject: &'a str, known: &[&str]) -> &'a str {
    let mut rest = subject.trim();
    while let Some((prefix, tail)) = rest.split_once(':') {
        let prefix = prefix.trim_end();
        let word = match prefix.split_once('[') {
            Some((word, count))
                if count.strip_suffix(']').is_some_and(|digits| {
                    !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())
                }) =>
            {
                word
            }
            _ => prefix,
        };
        if !known.iter().any(|known| word.eq_ignore_ascii_case(known)) {
            break;
        }
        rest = tail.trim_start();
    }
    rest
}

/// Everything a list row needs, without the body.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Envelope {
    pub uid: u32,
    pub headers: Headers,
    pub flags: Flags,
    pub size: Option<i64>,
    /// Gmail user labels; `None` when the server has no labels at all.
    pub labels: Option<Vec<String>>,
    pub attachments: Vec<AttachmentPart>,
}

/// A message as the composer hands it over. Queued sends store exactly this shape.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ComposedMessage {
    pub to: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub cc: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub bcc: Vec<String>,
    pub subject: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub html: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<ComposedAttachment>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub in_reply_to: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub references: Option<String>,
    /// Chosen when the message is queued, so every attempt sends the same message.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    /// Remind about it at this time (epoch milliseconds) if nobody has replied. The message
    /// itself says nothing about that.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remind_at: Option<i64>,
    /// Do not send it at its time if somebody replies in the conversation first. The value is the
    /// date (epoch milliseconds) of the newest message known then; the engine fills it in.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unless_reply: Option<i64>,
    /// The stored draft it was written in. That one goes away once the message is sent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub draft: Option<StoredDraft>,
}

/// A draft on the server.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct StoredDraft {
    /// The local number. Another message may have it later, so it is not enough to delete by.
    pub id: i64,
    pub message_id: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ComposedAttachment {
    pub filename: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// Text content, for generated files such as calendar replies.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cid: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_output_of_credentials_hides_the_secret() {
        let text = format!(
            "{:?} {:?}",
            Credentials::Password {
                user: "ann".into(),
                password: "hunter2".into()
            },
            Credentials::XOAuth2 {
                user: "ann".into(),
                access_token: "ya29.token".into()
            }
        );
        assert!(
            !text.contains("hunter2") && !text.contains("ya29"),
            "{text}"
        );
    }
}
