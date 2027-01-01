//! IMAP client for synchronization and mailbox actions. One value is one logged-in connection.
//!
//! Errors never contain credentials or server text that could echo them. Every command has a
//! time limit; after any error except [`Error::Refused`] and [`Error::Renumbered`] the
//! connection is in an unknown state and must be dropped.

mod parts;
pub mod utf7;

use async_imap::{
    Authenticator, Client, Session,
    error::Error as ImapError,
    extensions::idle::IdleResponse,
    types::{Capabilities, Fetch, Flag, Name, NameAttribute},
};
use futures_util::{StreamExt, TryStreamExt};
use nuvora_core::{Credentials, Envelope, Flags, FolderRole, Mailbox, MessageState, ServerConfig};
use nuvora_net::{StartTls, Tls, TlsStream};
use std::{fmt, io, time::Duration};
use tokio::time::timeout;

const COMMAND_TIMEOUT: Duration = Duration::from_secs(120);
const BODY_TIMEOUT: Duration = Duration::from_secs(300);
const HEADER_FIELDS: &str = "DATE SUBJECT FROM TO CC BCC REPLY-TO MESSAGE-ID IN-REPLY-TO \
     REFERENCES LIST-ID LIST-UNSUBSCRIBE";

#[derive(Debug)]
pub enum Error {
    /// Connecting, TLS or the connection itself failed. Trying again later can help.
    Network(io::ErrorKind),
    /// The server rejected the sign-in. Trying again with the same secret cannot help.
    Auth,
    /// The server cannot check the sign-in now and asks to come back later.
    Busy,
    /// The server understood the command and said no.
    Refused,
    /// The server sent something this client cannot read.
    Protocol,
    /// The message is larger than the client accepts.
    TooLarge,
    /// The folder was renumbered since the UID was recorded, so the UID is meaningless.
    Renumbered,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Network(kind) => write!(f, "connection to the mail server failed: {kind}"),
            Self::Auth => f.write_str("the mail server rejected the sign-in"),
            Self::Busy => f.write_str("the mail server is not available now and asks to wait"),
            Self::Refused => f.write_str("the mail server refused the command"),
            Self::Protocol => f.write_str("the mail server sent an unreadable response"),
            Self::TooLarge => f.write_str("the message is too large to open"),
            Self::Renumbered => f.write_str("the folder changed on the server"),
        }
    }
}

impl std::error::Error for Error {}

impl From<ImapError> for Error {
    fn from(error: ImapError) -> Self {
        match error {
            ImapError::Io(error) if error.kind() == io::ErrorKind::Other => Self::Protocol,
            ImapError::Io(error) => Self::Network(error.kind()),
            ImapError::ConnectionLost => Self::Network(io::ErrorKind::ConnectionAborted),
            ImapError::No(_) | ImapError::Append => Self::Refused,
            _ => Self::Protocol,
        }
    }
}

impl From<io::Error> for Error {
    fn from(error: io::Error) -> Self {
        Self::Network(error.kind())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// The sync points of an opened folder.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Opened {
    pub uid_validity: u32,
    pub uid_next: u32,
    /// Present when the server supports CONDSTORE (RFC 7162).
    pub highest_modseq: Option<u64>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Wake {
    /// The server reported a change in the folder.
    Activity,
    /// Nothing happened within the time limit.
    Quiet,
}

pub struct ImapClient {
    session: Session<TlsStream>,
    capabilities: Capabilities,
}

struct XOAuth2(Option<String>);

impl Authenticator for XOAuth2 {
    type Response = String;

    fn process(&mut self, _challenge: &[u8]) -> String {
        // A second challenge carries the error; the empty answer asks for the final reply.
        self.0.take().unwrap_or_default()
    }
}

async fn limited<T, E: Into<Error>>(
    limit: Duration,
    work: impl Future<Output = std::result::Result<T, E>>,
) -> Result<T> {
    match timeout(limit, work).await {
        Ok(result) => result.map_err(Into::into),
        Err(_) => Err(Error::Network(io::ErrorKind::TimedOut)),
    }
}

/// Why a sign-in failed. Response codes (RFC 5530) tell a server in trouble from a wrong secret.
fn refusal(error: ImapError) -> Error {
    if let ImapError::No(why) = &error {
        let why = why.to_ascii_uppercase();
        if ["[UNAVAILABLE]", "[INUSE]"]
            .iter()
            .any(|code| why.contains(code))
        {
            return Error::Busy;
        }
    }
    match Error::from(error) {
        // `NO` and `BAD` to a sign-in both mean: this secret does not work here.
        Error::Refused | Error::Protocol => Error::Auth,
        other => other,
    }
}

impl ImapClient {
    pub async fn connect(
        tls: &Tls,
        server: &ServerConfig,
        credentials: &Credentials,
    ) -> Result<Self> {
        let client = if server.implicit_tls {
            let mut client = Client::new(tls.connect(&server.host, server.port).await?);
            limited(COMMAND_TIMEOUT, client.read_response())
                .await?
                .ok_or(Error::Network(io::ErrorKind::UnexpectedEof))?;
            client
        } else {
            Client::new(
                tls.connect_starttls(&server.host, server.port, StartTls::Imap)
                    .await?,
            )
        };
        let login = async {
            match credentials {
                Credentials::Password { user, password } => client.login(user, password).await,
                Credentials::XOAuth2 { user, access_token } => {
                    let response = format!("user={user}\x01auth=Bearer {access_token}\x01\x01");
                    client
                        .authenticate("XOAUTH2", XOAuth2(Some(response)))
                        .await
                }
            }
            .map_err(|(error, _)| refusal(error))
        };
        let mut session = limited(COMMAND_TIMEOUT, login).await?;
        let capabilities = limited(COMMAND_TIMEOUT, session.capabilities()).await?;
        Ok(Self {
            session,
            capabilities,
        })
    }

    pub fn supports_idle(&self) -> bool {
        self.capabilities.has_str("IDLE")
    }

    /// Folders that can hold messages, with their well-known purpose.
    pub async fn list(&mut self) -> Result<Vec<Mailbox>> {
        limited(COMMAND_TIMEOUT, async {
            let names: Vec<_> = self
                .session
                .list(Some(""), Some("*"))
                .await?
                .try_collect()
                .await?;
            let mut folders: Vec<_> = names
                .iter()
                .filter(|name| !name.attributes().contains(&NameAttribute::NoSelect))
                .map(|name| Mailbox {
                    name: server_name(name.name()),
                    role: name.attributes().iter().find_map(role),
                })
                .collect();
            guess_roles(&mut folders, &names);
            Ok::<_, ImapError>(folders)
        })
        .await
    }

    /// Open a folder without write access: reading can never mark mail as read.
    pub async fn examine(&mut self, folder: &str) -> Result<Opened> {
        let name = utf7::encode(folder);
        opened(&limited(COMMAND_TIMEOUT, self.session.examine(name)).await?)
    }

    /// Open a folder for changes. Fails when it was renumbered since `uid_validity`.
    async fn select(&mut self, folder: &str, uid_validity: Option<u32>) -> Result<()> {
        let name = utf7::encode(folder);
        let state = opened(&limited(COMMAND_TIMEOUT, self.session.select(name)).await?)?;
        match uid_validity {
            Some(known) if known != state.uid_validity => Err(Error::Renumbered),
            _ => Ok(()),
        }
    }

    /// Every UID in the open folder, ascending.
    // ponytail: O(mailbox) per pass to find removed mail; QRESYNC's VANISHED answers the same
    // question for the servers that have it, when this shows on a profile.
    pub async fn uids(&mut self) -> Result<Vec<u32>> {
        let found = limited(COMMAND_TIMEOUT, self.session.uid_search("ALL")).await?;
        let mut uids: Vec<_> = found.into_iter().collect();
        uids.sort_unstable();
        Ok(uids)
    }

    /// Add the envelopes of these UIDs to `page`. Messages that vanished meanwhile are simply
    /// absent. What was read before an error stays in `page`. The list of files is asked for only
    /// with `files`: a server can describe the parts of a message in a way nobody can read.
    pub async fn envelopes(
        &mut self,
        uids: &[u32],
        files: bool,
        page: &mut Vec<Envelope>,
    ) -> Result<()> {
        if uids.is_empty() {
            return Ok(());
        }
        let labels = self.labels_item();
        let structure = if files { " BODYSTRUCTURE" } else { "" };
        let query = format!(
            "(UID FLAGS INTERNALDATE RFC822.SIZE{structure}{labels} \
             BODY.PEEK[HEADER.FIELDS ({HEADER_FIELDS})])"
        );
        let known = page.len();
        let result = limited(COMMAND_TIMEOUT, async {
            let mut stream = self.session.uid_fetch(uid_set(uids), query).await?;
            while let Some(message) = stream.next().await {
                page.extend(envelope(&message?));
            }
            Ok::<_, ImapError>(())
        })
        .await;
        // A server may add unsolicited FETCH data for other messages; it is not an envelope.
        let read = page.split_off(known);
        page.extend(read.into_iter().filter(|message| {
            uids.binary_search(&message.uid).is_ok() || uids.contains(&message.uid)
        }));
        result
    }

    fn labels_item(&self) -> &'static str {
        match self.capabilities.has_str("X-GM-EXT-1") {
            true => " X-GM-LABELS",
            false => "",
        }
    }

    /// Flags and labels of every message, or only of those changed after `since`.
    pub async fn states(&mut self, since: Option<u64>) -> Result<Vec<MessageState>> {
        let labels = self.labels_item();
        let changed_since =
            since.map_or_else(String::new, |modseq| format!(" (CHANGEDSINCE {modseq})"));
        let query = format!("(UID FLAGS{labels}){changed_since}");
        let mut changed = Vec::new();
        limited(COMMAND_TIMEOUT, async {
            let mut stream = self.session.uid_fetch("1:*", query).await?;
            while let Some(message) = stream.next().await {
                let message = message?;
                if let Some(uid) = message.uid {
                    changed.push(MessageState {
                        uid,
                        flags: flags(&message),
                        labels: labels_of(&message),
                    });
                }
            }
            Ok::<_, ImapError>(())
        })
        .await?;
        Ok(changed)
    }

    /// The raw message. `None` when it no longer exists.
    pub async fn body(
        &mut self,
        folder: &str,
        uid_validity: Option<u32>,
        uid: u32,
    ) -> Result<Option<Vec<u8>>> {
        let state = self.examine(folder).await?;
        if uid_validity.is_some_and(|known| known != state.uid_validity) {
            return Err(Error::Renumbered);
        }
        let limit = nuvora_mime::MAX_MESSAGE_BYTES;
        // One byte over the limit is enough to know, without downloading the rest.
        let query = format!("(UID BODY.PEEK[]<0.{}>)", limit + 1);
        let mut body = None;
        limited(BODY_TIMEOUT, async {
            let mut stream = self.session.uid_fetch(uid.to_string(), query).await?;
            while let Some(message) = stream.next().await {
                let message = message?;
                if message.uid == Some(uid) {
                    body = message.body().map(<[u8]>::to_vec);
                }
            }
            Ok::<_, ImapError>(())
        })
        .await?;
        match body {
            Some(bytes) if bytes.len() > limit => Err(Error::TooLarge),
            body => Ok(body),
        }
    }

    pub async fn change_flags(
        &mut self,
        folder: &str,
        uid_validity: Option<u32>,
        uid: u32,
        add: &[String],
        remove: &[String],
    ) -> Result<()> {
        self.select(folder, uid_validity).await?;
        for (sign, names) in [('+', add), ('-', remove)] {
            if !names.is_empty() {
                self.store(uid, &format!("{sign}FLAGS.SILENT ({})", names.join(" ")))
                    .await?;
            }
        }
        Ok(())
    }

    /// Add and remove Gmail labels.
    pub async fn change_labels(
        &mut self,
        folder: &str,
        uid_validity: Option<u32>,
        uid: u32,
        add: &[String],
        remove: &[String],
    ) -> Result<()> {
        self.select(folder, uid_validity).await?;
        for (sign, names) in [('+', add), ('-', remove)] {
            if !names.is_empty() {
                let names: Vec<_> = names
                    .iter()
                    .map(|name| quoted(&utf7::encode(name)))
                    .collect();
                self.store(uid, &format!("{sign}X-GM-LABELS ({})", names.join(" ")))
                    .await?;
            }
        }
        Ok(())
    }

    /// Move one message. Safe to repeat: a message that already moved is a no-op.
    ///
    /// Without the MOVE extension this is copy, mark, expunge that one UID. An interruption
    /// after the copy can leave a second copy in the target, never a lost message. Without
    /// UIDPLUS the source stays marked as deleted, because a plain EXPUNGE would also destroy
    /// every other message someone marked.
    pub async fn move_message(
        &mut self,
        folder: &str,
        uid_validity: Option<u32>,
        uid: u32,
        target: &str,
    ) -> Result<()> {
        self.select(folder, uid_validity).await?;
        let target = utf7::encode(target);
        let set = uid.to_string();
        if self.capabilities.has_str("MOVE") {
            return limited(COMMAND_TIMEOUT, self.session.uid_mv(&set, &target)).await;
        }
        limited(COMMAND_TIMEOUT, self.session.uid_copy(&set, &target)).await?;
        self.store(uid, "+FLAGS.SILENT (\\Deleted)").await?;
        self.expunge(uid).await
    }

    /// Delete one message for good. Used for drafts that a newer version replaced.
    pub async fn delete_message(
        &mut self,
        folder: &str,
        uid_validity: Option<u32>,
        uid: u32,
    ) -> Result<()> {
        self.select(folder, uid_validity).await?;
        self.store(uid, "+FLAGS.SILENT (\\Deleted)").await?;
        self.expunge(uid).await
    }

    /// Without UIDPLUS the message stays marked: a plain EXPUNGE would also destroy every
    /// other message someone marked.
    async fn expunge(&mut self, uid: u32) -> Result<()> {
        if !self.capabilities.has_str("UIDPLUS") {
            return Ok(());
        }
        limited(COMMAND_TIMEOUT, async {
            let removed: Vec<_> = self
                .session
                .uid_expunge(uid.to_string())
                .await?
                .try_collect()
                .await?;
            drop(removed);
            Ok::<_, ImapError>(())
        })
        .await
    }

    async fn store(&mut self, uid: u32, query: &str) -> Result<()> {
        limited(COMMAND_TIMEOUT, async {
            let updates: Vec<_> = self
                .session
                .uid_store(uid.to_string(), query)
                .await?
                .try_collect()
                .await?;
            drop(updates);
            Ok::<_, ImapError>(())
        })
        .await
    }

    /// Upload a message, for the Sent and Drafts folders.
    pub async fn append(&mut self, folder: &str, flags: &str, message: &[u8]) -> Result<()> {
        let name = utf7::encode(folder);
        limited(
            BODY_TIMEOUT,
            self.session.append(name, Some(flags), None, message),
        )
        .await
    }

    pub async fn create_folder(&mut self, name: &str) -> Result<()> {
        limited(COMMAND_TIMEOUT, self.session.create(utf7::encode(name))).await
    }

    pub async fn rename_folder(&mut self, from: &str, to: &str) -> Result<()> {
        let (from, to) = (utf7::encode(from), utf7::encode(to));
        limited(COMMAND_TIMEOUT, self.session.rename(from, to)).await
    }

    pub async fn delete_folder(&mut self, name: &str) -> Result<()> {
        let result = limited(COMMAND_TIMEOUT, self.session.delete(utf7::encode(name))).await;
        // The answer to an earlier try may have been lost: a folder that is gone is deleted.
        if matches!(result, Err(Error::Refused))
            && !self.list().await?.iter().any(|folder| folder.name == name)
        {
            return Ok(());
        }
        result
    }

    /// Wait in IDLE until the open folder changes or `limit` passes. Servers may drop a
    /// connection after 30 minutes, so `limit` must stay below that.
    pub async fn idle(self, limit: Duration) -> Result<(Self, Wake)> {
        let mut handle = self.session.idle();
        limited(COMMAND_TIMEOUT, handle.init()).await?;
        let (wait, _stop) = handle.wait_with_timeout(limit);
        let wake = match wait.await? {
            IdleResponse::NewData(_) => Wake::Activity,
            _ => Wake::Quiet,
        };
        let session = limited(COMMAND_TIMEOUT, handle.done()).await?;
        let client = Self {
            session,
            capabilities: self.capabilities,
        };
        Ok((client, wake))
    }

    /// Say goodbye. A failure is irrelevant: the connection is closed either way.
    pub async fn logout(mut self) {
        let _ = timeout(Duration::from_secs(5), self.session.logout()).await;
    }
}

fn opened(mailbox: &async_imap::types::Mailbox) -> Result<Opened> {
    // Without UIDVALIDITY and UIDNEXT no UID can be trusted across connections.
    Ok(Opened {
        uid_validity: mailbox.uid_validity.ok_or(Error::Protocol)?,
        uid_next: mailbox.uid_next.ok_or(Error::Protocol)?,
        highest_modseq: mailbox.highest_modseq,
    })
}

/// Fill in the roles a server does not announce. Gmail has no archive folder: archiving there
/// means that only "All Mail" keeps the message. Older servers announce nothing at all.
fn guess_roles(folders: &mut [Mailbox], names: &[Name]) {
    let missing = |folders: &[Mailbox], role| folders.iter().all(|f| f.role != Some(role));
    if missing(folders, FolderRole::Archive)
        && let Some(all) = names
            .iter()
            .find(|name| name.attributes().contains(&NameAttribute::All))
    {
        let all = server_name(all.name());
        for folder in folders.iter_mut().filter(|folder| folder.name == all) {
            folder.role = Some(FolderRole::Archive);
        }
    }
    for (role, usual) in [
        (
            FolderRole::Drafts,
            &[
                "drafts",
                "entwürfe",
                "чернетки",
                "brouillons",
                "szkice",
                "kopie robocze",
                "borradores",
                "bozze",
                "concepten",
                "rascunhos",
                "koncepty",
                "rozepsané",
                "utkast",
            ][..],
        ),
        (
            FolderRole::Sent,
            &[
                "sent",
                "sent items",
                "sent messages",
                "gesendet",
                "gesendete objekte",
                "gesendete elemente",
                "надіслані",
                "envoyés",
                "wysłane",
                "enviados",
                "posta inviata",
                "verzonden",
                "enviadas",
                "odeslaná pošta",
                "odeslané",
                "skickat",
            ],
        ),
        (
            FolderRole::Junk,
            &[
                "junk",
                "spam",
                "junk email",
                "spamverdacht",
                "unerwünscht",
                "спам",
                "небажана пошта",
                "pourriels",
                "skräp",
            ],
        ),
        (
            FolderRole::Trash,
            &[
                "trash",
                "deleted items",
                "deleted messages",
                "papierkorb",
                "gelöschte objekte",
                "gelöschte elemente",
                "кошик",
                "видалені",
                "corbeille",
                "kosz",
                "papelera",
                "cestino",
                "prullenbak",
                "lixo",
                "lixeira",
                "koš",
                "papperskorgen",
                "papperskorg",
            ],
        ),
        (
            FolderRole::Archive,
            &[
                "archive",
                "archives",
                "archiv",
                "архів",
                "archiwum",
                "archivi",
                "archieven",
                "arquivo",
                "arquivamento",
                "arkiv",
            ],
        ),
    ] {
        if missing(folders, role)
            && let Some(index) = usual.iter().find_map(|&candidate| {
                folders.iter().position(|folder| {
                    let last = folder.name.rsplit(['/', '.']).next().unwrap_or_default();
                    folder.role.is_none() && last.to_lowercase() == candidate
                })
            })
        {
            folders[index].role = Some(role);
        }
    }
}

fn role(attribute: &NameAttribute<'_>) -> Option<FolderRole> {
    Some(match attribute {
        NameAttribute::Drafts => FolderRole::Drafts,
        NameAttribute::Sent => FolderRole::Sent,
        NameAttribute::Junk => FolderRole::Junk,
        NameAttribute::Trash => FolderRole::Trash,
        NameAttribute::Archive => FolderRole::Archive,
        _ => return None,
    })
}

fn flags(message: &Fetch) -> Flags {
    let mut flags = Flags::default();
    for flag in message.flags() {
        match flag {
            Flag::Seen => flags.seen = true,
            Flag::Flagged => flags.flagged = true,
            Flag::Answered => flags.answered = true,
            Flag::Deleted => flags.deleted = true,
            _ => {}
        }
    }
    flags
}

fn labels_of(message: &Fetch) -> Option<Vec<String>> {
    let labels = message.gmail_labels()?;
    Some(labels.iter().map(|label| server_name(label)).collect())
}

fn envelope(message: &Fetch) -> Option<Envelope> {
    let mut headers = message
        .header()
        .map(nuvora_mime::parse_headers)
        .unwrap_or_default();
    // Mail without a usable Date sorts by when the server received it.
    headers.date = headers
        .date
        .or_else(|| Some(message.internal_date()?.timestamp_millis()));
    Some(Envelope {
        uid: message.uid?,
        headers,
        flags: flags(message),
        size: message.size.map(i64::from),
        labels: labels_of(message),
        attachments: message
            .bodystructure()
            .map(parts::attachments)
            .unwrap_or_default(),
    })
}

/// A folder or label name as a person reads it. The parser hands over a quoted string with its
/// escapes still in place; only `\\` and `\"` are escapes, so `\Inbox` stays as it is.
fn server_name(raw: &str) -> String {
    let mut name = String::with_capacity(raw.len());
    let mut rest = raw.chars().peekable();
    while let Some(c) = rest.next() {
        match (c, rest.peek()) {
            ('\\', Some('\\' | '"')) => name.extend(rest.next()),
            _ => name.push(c),
        }
    }
    utf7::decode(&name)
}

/// A label as an IMAP string. UTF-7 has already removed everything but printable ASCII.
fn quoted(name: &str) -> String {
    format!("\"{}\"", name.replace('\\', "\\\\").replace('"', "\\\""))
}

/// `1,2,3,7` as `1:3,7`: a page of consecutive UIDs stays a short command.
fn uid_set(uids: &[u32]) -> String {
    let mut sorted = uids.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    let mut ranges: Vec<(u32, u32)> = Vec::new();
    for uid in sorted {
        match ranges.last_mut() {
            Some((_, last)) if *last + 1 == uid => *last = uid,
            _ => ranges.push((uid, uid)),
        }
    }
    ranges
        .iter()
        .map(|(first, last)| match first == last {
            true => first.to_string(),
            false => format!("{first}:{last}"),
        })
        .collect::<Vec<_>>()
        .join(",")
}

#[cfg(test)]
mod tests {
    #[test]
    fn names_from_the_server_lose_only_real_escapes() {
        for (raw, name) in [
            (r#"Say \"hi\""#, r#"Say "hi""#),
            (r"a\\b", r"a\b"),
            (r"\Inbox", r"\Inbox"),
            (r"\\Inbox", r"\Inbox"),
        ] {
            assert_eq!(super::server_name(raw), name);
        }
    }

    #[test]
    fn uid_sets_are_compact() {
        assert_eq!(super::uid_set(&[9, 3, 2, 1, 7, 2]), "1:3,7,9");
        assert_eq!(super::uid_set(&[u32::MAX, 4]), "4,4294967295");
    }

    #[test]
    fn guesses_localized_folder_roles_and_respects_server_announced_roles() {
        use nuvora_core::{FolderRole, Mailbox};

        let mut german = vec![
            Mailbox {
                name: "INBOX/Entwürfe".into(),
                role: None,
            },
            Mailbox {
                name: "Gesendet".into(),
                role: None,
            },
            Mailbox {
                name: "Spamverdacht".into(),
                role: None,
            },
            Mailbox {
                name: "INBOX.Papierkorb".into(),
                role: None,
            },
            Mailbox {
                name: "Archiv".into(),
                role: None,
            },
        ];
        super::guess_roles(&mut german, &[]);
        assert_eq!(
            german.iter().map(|f| f.role).collect::<Vec<_>>(),
            vec![
                Some(FolderRole::Drafts),
                Some(FolderRole::Sent),
                Some(FolderRole::Junk),
                Some(FolderRole::Trash),
                Some(FolderRole::Archive),
            ]
        );

        let mut ukrainian = vec![
            Mailbox {
                name: "Чернетки".into(),
                role: None,
            },
            Mailbox {
                name: "Надіслані".into(),
                role: None,
            },
            Mailbox {
                name: "Спам".into(),
                role: None,
            },
            Mailbox {
                name: "Кошик".into(),
                role: None,
            },
            Mailbox {
                name: "Архів".into(),
                role: None,
            },
        ];
        super::guess_roles(&mut ukrainian, &[]);
        assert_eq!(
            ukrainian.iter().map(|f| f.role).collect::<Vec<_>>(),
            vec![
                Some(FolderRole::Drafts),
                Some(FolderRole::Sent),
                Some(FolderRole::Junk),
                Some(FolderRole::Trash),
                Some(FolderRole::Archive),
            ]
        );

        for names in [
            ["Concepten", "Verzonden", "Spam", "Prullenbak", "Archieven"],
            ["Rascunhos", "Enviadas", "Spam", "INBOX.Lixo", "Arquivo"],
            ["Rascunhos", "Enviados", "Spam", "Lixeira", "Arquivamento"],
            ["Koncepty", "Odeslaná pošta", "Spam", "Koš", "Archiv"],
            ["Rozepsané", "Odeslané", "Spam", "INBOX/Koš", "Archiv"],
            ["Utkast", "Skickat", "Skräp", "Papperskorgen", "Arkiv"],
            [
                "INBOX.Brouillons",
                "Envoyés",
                "Pourriels",
                "Corbeille",
                "Archives",
            ],
            ["Szkice", "Wysłane", "Spam", "INBOX/Kosz", "Archiwum"],
            ["Bozze", "Posta inviata", "Spam", "Cestino", "Archivi"],
        ] {
            let mut folders = names.map(|name| Mailbox {
                name: name.into(),
                role: None,
            });
            super::guess_roles(&mut folders, &[]);
            assert_eq!(
                folders.map(|folder| folder.role),
                [
                    Some(FolderRole::Drafts),
                    Some(FolderRole::Sent),
                    Some(FolderRole::Junk),
                    Some(FolderRole::Trash),
                    Some(FolderRole::Archive),
                ],
                "{names:?}"
            );
        }

        // "Archivos" is the usual Spanish word for files, so it is not taken for the archive.
        let mut spanish = ["Borradores", "Enviados", "Papelera", "Archivos"].map(|name| Mailbox {
            name: name.into(),
            role: None,
        });
        super::guess_roles(&mut spanish, &[]);
        assert_eq!(
            spanish.map(|folder| folder.role),
            [
                Some(FolderRole::Drafts),
                Some(FolderRole::Sent),
                Some(FolderRole::Trash),
                None,
            ]
        );

        // A role announced by the server via RFC 6154 always wins over a name guess.
        let mut announced = vec![
            Mailbox {
                name: "Gesendet".into(),
                role: None,
            },
            Mailbox {
                name: "Outbox".into(),
                role: Some(FolderRole::Sent),
            },
        ];
        super::guess_roles(&mut announced, &[]);
        assert_eq!(announced[0].role, None);
        assert_eq!(announced[1].role, Some(FolderRole::Sent));

        // Earlier names in the role table (English) win over localized names regardless of server order.
        let mut english_priority = vec![
            Mailbox {
                name: "Gesendet".into(),
                role: None,
            },
            Mailbox {
                name: "Sent".into(),
                role: None,
            },
            Mailbox {
                name: "Papierkorb".into(),
                role: None,
            },
            Mailbox {
                name: "Trash".into(),
                role: None,
            },
            Mailbox {
                name: "Небажана пошта".into(),
                role: None,
            },
        ];
        super::guess_roles(&mut english_priority, &[]);
        assert_eq!(english_priority[0].role, None);
        assert_eq!(english_priority[1].role, Some(FolderRole::Sent));
        assert_eq!(english_priority[2].role, None);
        assert_eq!(english_priority[3].role, Some(FolderRole::Trash));
        assert_eq!(english_priority[4].role, Some(FolderRole::Junk));
    }
}
