//! What the interface can ask for. Its other side is `ui/src/host.rs`.
//!
//! Commands that only touch the store run on Tauri's worker threads (`async`), never on the
//! thread that draws the window.

use crate::{events::emit, windows::Profile};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use nuvora_auth::{Grant, Provider, Secret};
use nuvora_core::{
    ComposedMessage, Credentials, FolderRole, ServerConfig,
    view::{
        AttachmentMeta, AttachmentPreview, Autoconfig, CalendarEvent, CalendarServer, Contact,
        DriveFile, FlagChanges, FlagsChanged, Imported, InboxRow, Invitation, LabelsChanged, Lane,
        MailAccount, ManualAccount, MessageBody, OnlineCalendar, PickedFile, Removed, ReplyContext,
        Rsvp, Rule, RuleAction, RuleCondition, RuleRun, RuleValue, SendState, Server, Signature,
        Template, UNDO_MS, UnsentSend,
    },
};
use nuvora_imap::{Error as ImapError, ImapClient};
use nuvora_mime::{Card, write_vcards};
use nuvora_net::Tls;
use nuvora_pop3::{Error as Pop3Error, Pop3Client};
use nuvora_providers::Source;
use nuvora_smtp::Delivery;
use nuvora_store::{
    AttachmentSearchHit, AuthType, NewAccount, SearchFilters, StoreError, StoredAttachment,
};
use nuvora_sync::{ConnectError, Engine, SendResult};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashSet},
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, State, WebviewWindow};

/// Larger attachments are not shown inside the window; they can still be saved.
const PREVIEW_LIMIT: u64 = 25 * 1024 * 1024;
/// An invitation is a few kilobytes. A larger calendar file is only a file.
const INVITATION_LIMIT: u64 = 1024 * 1024;

type Result<T> = std::result::Result<T, String>;

pub struct Mail {
    pub engine: Engine,
    tls: Tls,
    http: reqwest::Client,
    /// Files a person chose in the system dialog. Nothing else can be attached, so the page
    /// alone cannot send an arbitrary file from this computer.
    chosen: Mutex<HashSet<PathBuf>>,
}

impl Mail {
    pub fn new(engine: Engine, tls: Tls, http: reqwest::Client) -> Self {
        Self {
            engine,
            tls,
            http,
            chosen: Mutex::default(),
        }
    }

    fn choose(&self, paths: impl IntoIterator<Item = PathBuf>) {
        let mut chosen = self.chosen.lock().unwrap_or_else(|lock| lock.into_inner());
        chosen.extend(paths);
    }

    fn check_attachments(&self, message: &ComposedMessage) -> Result<()> {
        let chosen = self.chosen.lock().unwrap_or_else(|lock| lock.into_inner());
        let foreign = |path: &String| !chosen.contains(Path::new(path));
        let mut paths = message.attachments.iter().filter_map(|a| a.path.as_ref());
        match paths.find(|path| foreign(path)) {
            Some(path) => Err(format!("Attach {path} again with the file dialog.")),
            None => Ok(()),
        }
    }

    fn attachment(&self, id: i64) -> Result<Option<StoredAttachment>> {
        self.engine
            .store(|store| store.attachment(id))
            .map_err(text)
    }

    /// The attachment with its file on disk, fetching the message first when it is not there.
    async fn attachment_file(&self, id: i64) -> Result<Option<(StoredAttachment, PathBuf)>> {
        let Some(mut attachment) = self.attachment(id)? else {
            return Ok(None);
        };
        if attachment.storage_path.is_none() {
            self.engine
                .fetch_body(attachment.message_id)
                .await
                .map_err(text)?;
            match self.attachment(id)? {
                Some(fetched) => attachment = fetched,
                None => return Ok(None),
            }
        }
        let path = attachment.storage_path.clone();
        Ok(path.map(|path| (attachment, path)))
    }
}

pub fn text(error: impl ToString) -> String {
    error.to_string()
}

#[derive(Serialize)]
pub struct Problem {
    ok: bool,
    code: String,
    message: String,
}

fn problem(code: &str, message: impl ToString) -> Problem {
    Problem {
        ok: false,
        code: code.into(),
        message: message.to_string(),
    }
}

/// `{ ok: true, ... }`, or `{ ok: false, code, message }` for a problem the page explains.
#[derive(Serialize)]
#[serde(untagged)]
pub enum Outcome<T> {
    Done(T),
    Problem(Problem),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Added {
    ok: bool,
    account_id: i64,
    email: String,
}

#[derive(Serialize)]
pub struct Works {
    ok: bool,
}

// Accounts

fn server(config: ServerConfig) -> Server {
    Server {
        host: config.host,
        port: config.port,
        secure: config.implicit_tls,
    }
}

fn server_config(server: Server) -> ServerConfig {
    ServerConfig {
        host: server.host.trim().into(),
        port: server.port,
        implicit_tls: server.secure,
    }
}

fn is_pop3(input: &ManualAccount) -> bool {
    input.protocol.as_deref() == Some("pop3")
}

#[tauri::command]
pub async fn autoconfig(mail: State<'_, Mail>, email: String) -> Result<Autoconfig> {
    let found = nuvora_providers::resolve(&mail.http, &email).await;
    Ok(match found {
        Some(settings) => Autoconfig {
            found: true,
            source: match settings.source {
                Source::BuiltIn => "builtin",
                Source::Ispdb => "ispdb",
            }
            .into(),
            imap: settings.imap.map(server),
            smtp: settings.smtp.map(server),
            oauth_required: settings.oauth_required,
            display_name: settings.name,
        },
        None => Autoconfig {
            source: "none".into(),
            ..Autoconfig::default()
        },
    })
}

#[derive(Serialize)]
pub struct ConnectionTest {
    imap: Outcome<Works>,
    smtp: Outcome<Works>,
}

fn network_code(kind: ErrorKind) -> &'static str {
    match kind {
        ErrorKind::ConnectionRefused => "ECONNREFUSED",
        ErrorKind::TimedOut => "ETIMEDOUT",
        _ => "NETWORK",
    }
}

#[tauri::command]
pub async fn test_connection(
    mail: State<'_, Mail>,
    input: ManualAccount,
) -> Result<ConnectionTest> {
    let pop3 = is_pop3(&input);
    let credentials = Credentials::Password {
        user: input.username.trim().into(),
        password: input.password,
    };
    let (incoming, outgoing) = (server_config(input.imap), server_config(input.smtp));
    let imap = async {
        let failed = if pop3 {
            match Pop3Client::connect(&mail.tls, &incoming, &credentials).await {
                Ok(client) => {
                    client.quit().await;
                    None
                }
                Err(error) => Some(match error {
                    Pop3Error::Auth => problem("AUTH", error),
                    Pop3Error::Network(kind) => problem(network_code(kind), error),
                    _ => problem("PROTOCOL", error),
                }),
            }
        } else {
            match ImapClient::connect(&mail.tls, &incoming, &credentials).await {
                Ok(client) => {
                    client.logout().await;
                    None
                }
                Err(error) => Some(match error {
                    ImapError::Auth => problem("AUTH", error),
                    ImapError::Network(kind) => problem(network_code(kind), error),
                    _ => problem("PROTOCOL", error),
                }),
            }
        };
        failed.map_or(Outcome::Done(Works { ok: true }), Outcome::Problem)
    };
    let smtp = async {
        match nuvora_smtp::check(&mail.tls, &outgoing, &credentials).await {
            Delivery::Accepted => Outcome::Done(Works { ok: true }),
            Delivery::AuthFailed => {
                Outcome::Problem(problem("AUTH", "the mail server rejected the sign-in"))
            }
            Delivery::Retry(why) | Delivery::Rejected(why) => {
                Outcome::Problem(problem("SMTP", why))
            }
            Delivery::Unknown => Outcome::Problem(problem("NETWORK", "the connection broke")),
        }
    };
    let (imap, smtp) = tokio::join!(imap, smtp);
    Ok(ConnectionTest { imap, smtp })
}

#[tauri::command]
pub async fn add_account(mail: State<'_, Mail>, input: ManualAccount) -> Result<Outcome<Added>> {
    let provider = if is_pop3(&input) { "pop3" } else { "imap" };
    let email = input.email.trim().to_lowercase();
    let name = input.display_name.map(|name| name.trim().to_owned());
    let account = NewAccount {
        email: email.clone(),
        display_name: name.filter(|name| !name.is_empty()),
        provider: provider.into(),
        auth: AuthType::Password,
        incoming: server_config(input.imap),
        smtp: server_config(input.smtp),
    };
    let secret = Secret::Password {
        user: input.username.trim().into(),
        password: input.password,
    };
    Ok(match mail.engine.add_account(&account, secret).await {
        Ok(account_id) => Outcome::Done(Added {
            ok: true,
            account_id,
            email,
        }),
        Err(error) => Outcome::Problem(problem("INVALID", error)),
    })
}

#[tauri::command]
pub async fn connect_provider(mail: State<'_, Mail>, provider: String) -> Result<Outcome<Added>> {
    let provider = match provider.as_str() {
        "google" => Provider::Google,
        "microsoft" => Provider::Microsoft,
        _ => return Err("Unknown provider.".into()),
    };
    let open = |url: &str| open::that_detached(url);
    Ok(match mail.engine.connect_provider(provider, open).await {
        Ok((account_id, email)) => Outcome::Done(Added {
            ok: true,
            account_id,
            email,
        }),
        Err(ConnectError::Auth(error)) => Outcome::Problem(problem(error.code(), error)),
        Err(ConnectError::Other(error)) => Outcome::Problem(problem("FAILED", error)),
    })
}

#[tauri::command]
pub async fn change_password(
    mail: State<'_, Mail>,
    account_id: i64,
    password: String,
) -> Result<()> {
    let changed = mail.engine.change_password(account_id, password);
    changed.await.map_err(text)
}

#[tauri::command]
pub async fn remove_account(mail: State<'_, Mail>, account_id: i64) -> Result<()> {
    mail.engine.remove_account(account_id).await.map_err(text)
}

// Lists

#[tauri::command(async)]
pub fn list_accounts(mail: State<'_, Mail>) -> Result<Vec<MailAccount>> {
    mail.engine
        .store(|store| store.list_accounts())
        .map_err(text)
}

#[tauri::command(async)]
pub fn list_lane(
    mail: State<'_, Mail>,
    lane: Lane,
    account_id: Option<i64>,
    limit: usize,
) -> Result<Vec<InboxRow>> {
    mail.engine
        .store(|store| store.list_lane(lane, account_id, store.today_start()?, limit))
        .map_err(text)
}

#[tauri::command(async)]
pub fn list_folder(mail: State<'_, Mail>, folder_id: i64, limit: usize) -> Result<Vec<InboxRow>> {
    mail.engine
        .store(|store| store.list_folder(folder_id, limit))
        .map_err(text)
}

#[tauri::command(async)]
pub fn list_label(mail: State<'_, Mail>, label_id: i64, limit: usize) -> Result<Vec<InboxRow>> {
    mail.engine
        .store(|store| store.list_label(label_id, limit))
        .map_err(text)
}

#[tauri::command(async)]
pub fn lane_counts(mail: State<'_, Mail>) -> Result<BTreeMap<Lane, i64>> {
    mail.engine
        .store(|store| store.lane_counts(store.today_start()?))
        .map_err(text)
}

#[tauri::command(async)]
pub fn search(
    mail: State<'_, Mail>,
    query: String,
    filters: Option<SearchFilters>,
) -> Result<Vec<InboxRow>> {
    mail.engine
        .store(|store| store.search_messages(&query, &filters.unwrap_or_default()))
        .map_err(text)
}

#[tauri::command(async)]
pub fn search_attachments(
    mail: State<'_, Mail>,
    query: String,
    filters: Option<SearchFilters>,
) -> Result<Vec<AttachmentSearchHit>> {
    mail.engine
        .store(|store| store.search_attachments(&query, &filters.unwrap_or_default()))
        .map_err(text)
}

#[tauri::command(async)]
pub fn thread(mail: State<'_, Mail>, message_id: i64) -> Result<Vec<InboxRow>> {
    mail.engine
        .store(|store| store.thread_messages(message_id))
        .map_err(text)
}

// One message

/// The body for the reading pane. Opening a message is what marks it as read.
#[tauri::command]
pub async fn message_body(
    app: AppHandle,
    mail: State<'_, Mail>,
    message_id: i64,
) -> Result<MessageBody> {
    // Offline, whatever is on disk is still shown.
    if let Err(error) = mail.engine.fetch_body(message_id).await {
        eprintln!("message {message_id}: {error}");
    }
    let stored = mail
        .engine
        .store(|store| store.message(message_id))
        .map_err(text)?;
    let Some(message) = stored else {
        return Ok(MessageBody {
            id: message_id,
            ..MessageBody::default()
        });
    };
    if !message.seen {
        change_flags(&app, &mail, message_id, Some(true), None)?;
    }
    let body_html = message.html.as_deref().map(nuvora_mime::sanitize_html);
    Ok(MessageBody {
        id: message_id,
        trackers: body_html
            .as_deref()
            .map(nuvora_mime::trackers)
            .unwrap_or_default(),
        to: message.to,
        body_unavailable: message.fetched && message.html.is_none() && message.text.is_none(),
        body_html,
        body_text: message.text,
        fetched: message.fetched,
        attachments: message
            .attachments
            .into_iter()
            .map(|file| AttachmentMeta {
                id: file.id,
                filename: file.filename,
                mime_type: file.mime_type,
                size: file.size,
            })
            .collect(),
    })
}

#[tauri::command]
pub async fn reply_context(mail: State<'_, Mail>, message_id: i64) -> Result<Option<ReplyContext>> {
    mail.engine.reply_context(message_id).await.map_err(text)
}

#[derive(Default, Serialize)]
pub struct Saved {
    saved: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
}

/// Ask where to save, then write. A name from a message is only a suggestion in the dialog.
async fn save_as(window: &WebviewWindow, name: &str, content: &[u8]) -> Result<Saved> {
    let dialog = rfd::AsyncFileDialog::new()
        .set_parent(window)
        .set_file_name(file_name(name));
    let Some(target) = dialog.save_file().await else {
        return Ok(Saved::default());
    };
    tokio::fs::write(target.path(), content)
        .await
        .map_err(|error| format!("The file could not be saved: {error}"))?;
    Ok(Saved {
        saved: true,
        path: Some(target.path().to_string_lossy().into_owned()),
    })
}

/// A name without anything that is a path or a control character on some system. Windows also
/// takes no dot or space at the end, and some names are devices there.
fn file_name(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let clean = shortened(&clean);
    let clean = clean.trim_start().trim_start_matches('.');
    let clean = clean.trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    match clean {
        "" => "message".into(),
        clean if is_device(clean) => format!("_{clean}"),
        clean => clean.into(),
    }
}

/// At most 120 characters. The extension stays: it says which program opens the file.
fn shortened(name: &str) -> String {
    const LONGEST: usize = 120;
    if name.chars().count() <= LONGEST {
        return name.into();
    }
    let dot = name.rfind('.').unwrap_or(name.len());
    let (stem, extension) = match name.split_at(dot) {
        (stem, extension) if extension.chars().count() <= 12 => (stem, extension),
        _ => (name, ""),
    };
    let room = LONGEST - extension.chars().count();
    let stem: String = stem.chars().take(room).collect();
    format!("{}{extension}", stem.trim_end())
}

/// `CON`, `nul.txt` and the like.
fn is_device(name: &str) -> bool {
    let name = name.split('.').next().unwrap_or_default();
    let name = name.trim_end().to_ascii_uppercase();
    let port = name.strip_prefix("COM").or(name.strip_prefix("LPT"));
    let port = port.is_some_and(|port| {
        let mut port = port.chars();
        let number = port.next().is_some_and(|c| "123456789¹²³".contains(c));
        number && port.next().is_none()
    });
    port || matches!(name.as_str(), "CON" | "PRN" | "AUX" | "NUL")
}

#[tauri::command]
pub async fn download_attachment(
    window: WebviewWindow,
    mail: State<'_, Mail>,
    attachment_id: i64,
) -> Result<Saved> {
    let Some((attachment, path)) = mail.attachment_file(attachment_id).await? else {
        return Ok(Saved::default());
    };
    let content = tokio::fs::read(path).await.map_err(text)?;
    let name = attachment.filename.as_deref().unwrap_or("attachment");
    save_as(&window, name, &content).await
}

#[tauri::command]
pub async fn attachment_bytes(
    mail: State<'_, Mail>,
    attachment_id: i64,
) -> Result<Option<AttachmentPreview>> {
    let Some((attachment, path)) = mail.attachment_file(attachment_id).await? else {
        return Ok(None);
    };
    let too_large = |file: std::fs::Metadata| file.len() > PREVIEW_LIMIT;
    if tokio::fs::metadata(&path).await.map_or(true, too_large) {
        return Ok(None);
    }
    let content = tokio::fs::read(path).await.map_err(text)?;
    let mime_type = attachment
        .mime_type
        .unwrap_or_else(|| "application/octet-stream".into());
    Ok(Some(AttachmentPreview {
        data_url: format!("data:{mime_type};base64,{}", STANDARD.encode(content)),
        mime_type,
    }))
}

#[tauri::command]
pub async fn export_message(
    window: WebviewWindow,
    mail: State<'_, Mail>,
    message_id: i64,
) -> Result<Saved> {
    let Some(raw) = mail.engine.source(message_id).await.map_err(text)? else {
        return Ok(Saved::default());
    };
    let row = mail
        .engine
        .store(|store| store.message_row(message_id))
        .map_err(text)?;
    let subject = row.and_then(|row| row.subject).unwrap_or_default();
    save_as(&window, &format!("{}.eml", file_name(&subject)), &raw).await
}

// Writing

#[derive(Serialize)]
#[serde(untagged)]
pub enum Sent {
    #[serde(rename_all = "camelCase")]
    Now {
        ok: bool,
        message_id: String,
        accepted: Vec<String>,
        rejected: Vec<String>,
    },
    Later {
        ok: bool,
        queued: bool,
    },
    Failed {
        ok: bool,
        kind: &'static str,
        message: String,
    },
}

#[tauri::command]
pub async fn send_message(
    mail: State<'_, Mail>,
    account_id: i64,
    message: ComposedMessage,
) -> Result<Sent> {
    mail.check_attachments(&message)?;
    let accepted = message.to.clone();
    let failed = |kind, message| Sent::Failed {
        ok: false,
        kind,
        message,
    };
    Ok(match mail.engine.send(account_id, message).await {
        Ok(SendResult::Sent) => Sent::Now {
            ok: true,
            message_id: String::new(),
            accepted,
            rejected: Vec::new(),
        },
        Ok(SendResult::Queued(_)) => Sent::Later {
            ok: true,
            queued: true,
        },
        Ok(SendResult::Failed(why)) => failed("permanent", why),
        Ok(SendResult::SignInNeeded(why)) => failed("auth", why),
        Ok(SendResult::Unknown) => failed(
            "permanent",
            "The connection broke while sending. The message may have been delivered: look in \
             your Sent folder before you send it again."
                .into(),
        ),
        Err(error) => failed("permanent", error.to_string()),
    })
}

#[tauri::command]
pub async fn import_files(
    window: WebviewWindow,
    mail: State<'_, Mail>,
    account_id: i64,
) -> Result<Option<Imported>> {
    let dialog = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("Import mail, contacts or events")
        .add_filter(
            "Mail, contacts and events",
            &["eml", "mbox", "mbx", "vcf", "ics"],
        )
        .add_filter("All files", &["*"]);
    let Some(files) = dialog.pick_files().await else {
        return Ok(None);
    };
    let files = files.iter().map(|file| file.path().to_owned()).collect();
    let done = mail.engine.import(account_id, files).await;
    done.map(Some).map_err(text)
}

#[tauri::command]
pub async fn export_contacts(window: WebviewWindow, mail: State<'_, Mail>) -> Result<Saved> {
    let contacts = mail.engine.store(|store| store.contacts()).map_err(text)?;
    let cards = contacts.into_iter().map(|contact| Card {
        name: contact.name,
        email: contact.email,
        categories: contact.groups,
        details: contact.details,
    });
    let cards: Vec<_> = cards.collect();
    save_as(&window, "contacts.vcf", write_vcards(&cards).as_bytes()).await
}

/// Ask for a folder, and copy the profile into a new one inside it.
#[tauri::command]
pub async fn back_up(window: WebviewWindow, profile: State<'_, Profile>) -> Result<Option<String>> {
    let dialog = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("Where to put the backup");
    let Some(folder) = dialog.pick_folder().await else {
        return Ok(None);
    };
    let profile = profile.0.clone();
    let work = move || nuvora_store::back_up(&profile, folder.path());
    let path = tokio::task::spawn_blocking(work).await.map_err(text)?;
    Ok(Some(path.map_err(text)?.to_string_lossy().into_owned()))
}

/// Ask for a backup and check it, then start again with it. `false` when nothing was chosen.
#[tauri::command]
pub async fn restore(
    app: AppHandle,
    window: WebviewWindow,
    profile: State<'_, Profile>,
) -> Result<bool> {
    let dialog = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("Choose the folder of a backup");
    let Some(folder) = dialog.pick_folder().await else {
        return Ok(false);
    };
    let profile = profile.0.clone();
    let work = move || nuvora_store::stage_restore(folder.path(), &profile);
    let staged = tokio::task::spawn_blocking(work).await.map_err(text)?;
    staged.map_err(text)?;
    app.request_restart();
    Ok(true)
}

#[tauri::command]
pub async fn pick_attachments(
    window: WebviewWindow,
    mail: State<'_, Mail>,
) -> Result<Vec<PickedFile>> {
    let dialog = rfd::AsyncFileDialog::new().set_parent(&window);
    let files = dialog.pick_files().await.unwrap_or_default();
    mail.choose(files.iter().map(|file| file.path().to_owned()));
    Ok(files
        .iter()
        .map(|file| PickedFile {
            path: file.path().to_string_lossy().into_owned(),
            filename: file.file_name(),
            size: std::fs::metadata(file.path())
                .ok()
                .and_then(|file| i64::try_from(file.len()).ok()),
        })
        .collect())
}

/// Ask in the browser for access to the Drive of an account. False when the person refuses.
#[tauri::command]
pub async fn connect_drive(mail: State<'_, Mail>, account_id: i64) -> Result<bool> {
    let open = |url: &str| open::that_detached(url);
    let connected = mail.engine.allow(account_id, Grant::Drive, open).await;
    connected.map_err(text)
}

/// The same for its calendar.
#[tauri::command]
pub async fn connect_calendar(mail: State<'_, Mail>, account_id: i64) -> Result<bool> {
    let open = |url: &str| open::that_detached(url);
    let connected = mail.engine.connect_calendar(account_id, open).await;
    connected.map_err(text)
}

/// The same for its address book.
#[tauri::command]
pub async fn connect_contacts(mail: State<'_, Mail>, account_id: i64) -> Result<bool> {
    let open = |url: &str| open::that_detached(url);
    let connected = mail.engine.connect_contacts(account_id, open).await;
    connected.map_err(text)
}

/// False, while the person has not given access.
#[tauri::command]
pub async fn refresh_contacts(mail: State<'_, Mail>, account_id: i64) -> Result<bool> {
    let done = mail.engine.refresh_contacts(account_id).await;
    done.map_err(text)
}

#[tauri::command]
pub async fn disconnect_contacts(mail: State<'_, Mail>, account_id: i64) -> Result<()> {
    let done = mail.engine.disconnect_contacts(account_id).await;
    done.map_err(text)
}

/// Nothing, while the person has not given access.
#[tauri::command]
pub async fn drive_files(
    mail: State<'_, Mail>,
    account_id: i64,
    query: String,
) -> Result<Option<Vec<DriveFile>>> {
    let files = mail.engine.drive_files(account_id, &query);
    files.await.map_err(text)
}

/// Download a file from Drive. The person chose it in the window, and it comes from their Drive,
/// so the page learns nothing about this computer.
#[tauri::command]
pub async fn attach_drive_file(
    mail: State<'_, Mail>,
    account_id: i64,
    file_id: String,
) -> Result<Option<PickedFile>> {
    let file = mail.engine.drive_file(account_id, &file_id);
    let file = file.await.map_err(text)?;
    mail.choose(file.iter().map(|file| PathBuf::from(&file.path)));
    Ok(file)
}

/// The files of a stored draft, for going on with it. They are mail that is already here, so
/// attaching them again gives the page nothing new to read.
#[tauri::command]
pub async fn draft_files(mail: State<'_, Mail>, message_id: i64) -> Result<Vec<PickedFile>> {
    mail.engine.fetch_body(message_id).await.map_err(text)?;
    let files = mail
        .engine
        .store(|store| store.attachments(message_id))
        .map_err(text)?;
    files
        .into_iter()
        .map(|file| {
            let filename = file.filename.unwrap_or_else(|| "attachment".into());
            let path = file
                .storage_path
                .ok_or_else(|| format!("The file {filename} of this draft is not here."))?;
            mail.choose([path.clone()]);
            Ok(PickedFile {
                path: path.to_string_lossy().into_owned(),
                filename,
                size: file.size,
            })
        })
        .collect()
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum Stored {
    Done { ok: bool },
    Scheduled { ok: bool, id: i64 },
    Failed { ok: bool, message: String },
}

fn not_stored(error: impl ToString) -> Stored {
    Stored::Failed {
        ok: false,
        message: error.to_string(),
    }
}

#[tauri::command]
pub async fn save_draft(
    mail: State<'_, Mail>,
    account_id: i64,
    message: ComposedMessage,
) -> Result<Stored> {
    mail.check_attachments(&message)?;
    // The page deletes the version this one replaces itself.
    Ok(
        match mail.engine.save_draft(account_id, &message, None).await {
            Ok(()) => Stored::Done { ok: true },
            Err(error) => not_stored(error),
        },
    )
}

#[tauri::command]
pub async fn delete_draft(mail: State<'_, Mail>, message_id: i64) -> Result<()> {
    mail.engine.delete_draft(message_id).await.map_err(text)
}

#[tauri::command(async)]
pub fn schedule_send(
    mail: State<'_, Mail>,
    account_id: i64,
    message: ComposedMessage,
    send_at: i64,
) -> Result<Stored> {
    mail.check_attachments(&message)?;
    Ok(match mail.engine.schedule(account_id, message, send_at) {
        Ok(id) => Stored::Scheduled { ok: true, id },
        Err(error) => not_stored(error),
    })
}

#[tauri::command(async)]
pub fn list_contacts(mail: State<'_, Mail>) -> Result<Vec<Contact>> {
    mail.engine.store(|store| store.contacts()).map_err(text)
}

#[tauri::command(async)]
pub fn save_contact(mail: State<'_, Mail>, contact: Contact) -> Result<()> {
    if !contact.email.contains('@') || contact.email.contains([',', ';', '<', '>']) {
        return Err("This does not look like a mail address.".into());
    }
    let saved = mail.engine.store(|store| store.save_contact(&contact));
    match saved.map_err(text)? {
        true => Ok(()),
        false => Err("Another contact has this address.".into()),
    }
}

#[tauri::command(async)]
pub fn delete_contact(mail: State<'_, Mail>, id: i64) -> Result<()> {
    mail.engine
        .store(|store| store.delete_contact(id))
        .map_err(text)
}

#[tauri::command(async)]
pub fn list_rules(mail: State<'_, Mail>) -> Result<Vec<Rule>> {
    mail.engine.store(|store| store.rules()).map_err(text)
}

/// A rule that can never do anything is refused: it would look saved and not work.
fn checked(mut rule: Rule) -> Result<Rule> {
    if rule.conditions.is_empty() {
        return Err("Add a condition.".into());
    }
    if rule.actions.is_empty() {
        return Err("Add an action.".into());
    }
    let blank = |condition: &RuleCondition| matches!(&condition.value, RuleValue::Text(text) if text.trim().is_empty());
    if rule.conditions.iter().any(blank) {
        return Err("Every condition needs a text to look for.".into());
    }
    for action in &rule.actions {
        match action {
            RuleAction::Move { folder_id: ..=0 } => return Err("Choose a folder.".into()),
            RuleAction::Label { name } if name.trim().is_empty() => {
                return Err("Name the label.".into());
            }
            _ => {}
        }
    }
    if rule.name.trim().is_empty() {
        rule.name = "Untitled rule".into();
    }
    Ok(rule)
}

#[tauri::command(async)]
pub fn save_rule(mail: State<'_, Mail>, rule: Rule) -> Result<()> {
    let rule = checked(rule)?;
    mail.engine
        .store(|store| store.save_rule(&rule))
        .map_err(text)
}

#[tauri::command(async)]
pub fn order_rules(mail: State<'_, Mail>, ids: Vec<i64>) -> Result<()> {
    mail.engine
        .store(|store| store.order_rules(&ids))
        .map_err(text)
}

#[tauri::command(async)]
pub fn delete_rule(mail: State<'_, Mail>, id: i64) -> Result<()> {
    mail.engine
        .store(|store| store.delete_rule(id))
        .map_err(text)
}

#[tauri::command(async)]
pub fn run_rules(mail: State<'_, Mail>) -> Result<RuleRun> {
    let sorted = mail.engine.store(|store| store.apply_rules(None));
    let run = sorted.map_err(text)?.run;
    if run.actions > 0 {
        mail.engine.flush_all();
    }
    Ok(run)
}

#[tauri::command(async)]
pub fn list_signatures(mail: State<'_, Mail>) -> Result<Vec<Signature>> {
    let list = mail.engine.store(|store| store.signatures());
    let mut list = list.map_err(text)?;
    for signature in &mut list {
        signature.html = nuvora_mime::sanitize_html(&signature.html);
    }
    Ok(list)
}

/// Other people will open it, so it is cleaned like the mail that comes in.
#[tauri::command(async)]
pub fn save_signature(mail: State<'_, Mail>, mut signature: Signature) -> Result<()> {
    signature.text = signature.text.trim().to_owned();
    signature.html = nuvora_mime::sanitize_html(&signature.html);
    // A logo is enough.
    if signature.text.is_empty() && !nuvora_mime::has_picture(&signature.html) {
        return Err("Write something in the signature first.".into());
    }
    if signature.name.trim().is_empty() {
        signature.name = "Untitled signature".into();
    }
    mail.engine
        .store(|store| store.save_signature(&signature))
        .map_err(text)
}

#[tauri::command(async)]
pub fn delete_signature(mail: State<'_, Mail>, id: i64) -> Result<()> {
    mail.engine
        .store(|store| store.delete_signature(id))
        .map_err(text)
}

#[tauri::command(async)]
pub fn list_templates(mail: State<'_, Mail>) -> Result<Vec<Template>> {
    mail.engine.store(|store| store.templates()).map_err(text)
}

#[tauri::command(async)]
pub fn save_template(mail: State<'_, Mail>, mut template: Template) -> Result<()> {
    if template.text.trim().is_empty() {
        return Err("Write something in the template first.".into());
    }
    if template.name.trim().is_empty() {
        template.name = "Untitled template".into();
    }
    mail.engine
        .store(|store| store.save_template(&template))
        .map_err(text)
}

#[tauri::command(async)]
pub fn delete_template(mail: State<'_, Mail>, id: i64) -> Result<()> {
    mail.engine
        .store(|store| store.delete_template(id))
        .map_err(text)
}

/// Every message that is not delivered.
#[tauri::command(async)]
pub fn list_unsent(mail: State<'_, Mail>) -> Result<Vec<UnsentSend>> {
    mail.engine
        .store(|store| store.unsent_sends())
        .map_err(text)
}

#[tauri::command(async)]
pub fn list_scheduled(mail: State<'_, Mail>) -> Result<Vec<UnsentSend>> {
    let mut sends = list_unsent(mail)?;
    sends.retain(|send| send.state == SendState::Scheduled);
    Ok(sends)
}

#[tauri::command(async)]
pub fn cancel_scheduled(mail: State<'_, Mail>, id: i64) -> Result<Option<UnsentSend>> {
    let send = mail.engine.cancel_send(id).map_err(text)?;
    if let Some(send) = &send {
        // It goes back to the composer with files that were chosen before.
        let files = send.message.attachments.iter();
        mail.choose(files.filter_map(|file| file.path.as_ref().map(PathBuf::from)));
    }
    Ok(send)
}

#[tauri::command(async)]
pub fn retry_send(mail: State<'_, Mail>, id: i64) -> Result<()> {
    mail.engine.retry_send(id).map_err(text)
}

// The calendar

#[tauri::command(async)]
pub fn list_events(mail: State<'_, Mail>, from: i64, to: i64) -> Result<Vec<CalendarEvent>> {
    mail.engine.events_between(from, to).map_err(text)
}

/// Nothing, while the person has not given access.
#[tauri::command]
pub async fn online_events(
    mail: State<'_, Mail>,
    account_id: i64,
    from: i64,
    to: i64,
) -> Result<Option<Vec<CalendarEvent>>> {
    let events = mail.engine.online_events(account_id, from, to);
    events.await.map_err(text)
}

#[tauri::command(async)]
pub fn calendar_servers(mail: State<'_, Mail>) -> Result<Vec<CalendarServer>> {
    let servers = mail.engine.store(|store| store.calendar_servers());
    servers.map_err(text)
}

#[tauri::command]
pub async fn add_calendar_server(
    mail: State<'_, Mail>,
    address: String,
    user: String,
    password: String,
) -> Result<()> {
    let added = mail.engine.add_calendar_server(&address, &user, &password);
    added.await.map(drop).map_err(text)
}

/// Ask in the browser whether new events may go to the calendar of an account.
#[tauri::command]
pub async fn allow_calendar_changes(mail: State<'_, Mail>, account_id: i64) -> Result<bool> {
    let open = |url: &str| open::that_detached(url);
    let allowed = mail.engine.allow_calendar_changes(account_id, open).await;
    allowed.map_err(text)
}

/// False, while the person has not allowed it.
#[tauri::command]
pub async fn create_online_event(
    mail: State<'_, Mail>,
    event: CalendarEvent,
    name: String,
) -> Result<bool> {
    let created = mail.engine.create_online_event(&event, &name);
    created.await.map_err(text)
}

/// False, while the person has not allowed it.
#[tauri::command]
pub async fn change_online_event(
    mail: State<'_, Mail>,
    before: CalendarEvent,
    event: CalendarEvent,
) -> Result<bool> {
    let changed = mail.engine.change_online_event(&before, &event);
    changed.await.map_err(text)
}

#[tauri::command]
pub async fn create_server_event(
    mail: State<'_, Mail>,
    id: i64,
    link: String,
    event: CalendarEvent,
    name: String,
) -> Result<()> {
    let created = mail.engine.create_server_event(id, &link, &event, &name);
    created.await.map_err(text)
}

#[tauri::command]
pub async fn remove_calendar_server(mail: State<'_, Mail>, id: i64) -> Result<()> {
    mail.engine.remove_calendar_server(id).await.map_err(text)
}

#[tauri::command]
pub async fn server_events(
    mail: State<'_, Mail>,
    id: i64,
    from: i64,
    to: i64,
) -> Result<Vec<CalendarEvent>> {
    let events = mail.engine.server_events(id, from, to);
    events.await.map_err(text)
}

/// Show an event where it lives.
#[tauri::command(async)]
pub fn open_event(link: String) -> Result<()> {
    let known = [OnlineCalendar::Google, OnlineCalendar::Microsoft];
    if !known.iter().any(|calendar| calendar.has_page(&link)) {
        return Err("This is not an address of an online calendar.".into());
    }
    open::that_detached(link).map_err(text)
}

#[tauri::command(async)]
pub fn save_event(mail: State<'_, Mail>, event: CalendarEvent) -> Result<()> {
    mail.engine.change_event(&event).map_err(text)
}

#[tauri::command(async)]
pub fn delete_event(mail: State<'_, Mail>, id: i64) -> Result<()> {
    mail.engine.delete_event(id).map_err(text)
}

#[tauri::command(async)]
pub fn answer_event(mail: State<'_, Mail>, id: i64, start: i64, answer: Rsvp) -> Result<()> {
    mail.engine.answer_event(id, start, answer).map_err(text)
}

/// The message of a calendar file, and what is in the file.
async fn calendar_file(mail: &Mail, attachment: i64) -> Result<Option<(i64, Vec<u8>)>> {
    let Some((attachment, path)) = mail.attachment_file(attachment).await? else {
        return Ok(None);
    };
    let file = tokio::fs::metadata(&path).await.map_err(text)?;
    if file.len() > INVITATION_LIMIT {
        return Ok(None);
    }
    let raw = tokio::fs::read(path).await.map_err(text)?;
    Ok(Some((attachment.message_id, raw)))
}

#[tauri::command]
pub async fn invitation(mail: State<'_, Mail>, attachment_id: i64) -> Result<Option<Invitation>> {
    match calendar_file(&mail, attachment_id).await? {
        Some((message, raw)) => mail.engine.invitation(message, &raw).map_err(text),
        None => Ok(None),
    }
}

#[tauri::command]
pub async fn take_invitation(
    mail: State<'_, Mail>,
    attachment_id: i64,
    answer: Option<Rsvp>,
) -> Result<()> {
    let file = calendar_file(&mail, attachment_id).await?;
    let (message, raw) = file.ok_or("The invitation could not be read.")?;
    let taken = mail.engine.take_invitation(message, &raw, answer);
    taken.map_err(text)
}

// Actions

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Unsnoozed {
    message_ids: [i64; 1],
}

fn change_flags(
    app: &AppHandle,
    mail: &Mail,
    message_id: i64,
    seen: Option<bool>,
    flagged: Option<bool>,
) -> Result<()> {
    let (flags, account) = mail
        .engine
        .store(|store| {
            let flags = store.set_flags(message_id, seen, flagged)?;
            Ok::<_, StoreError>((flags, store.locate(message_id)?))
        })
        .map_err(text)?;
    if let Some(flags) = flags {
        emit(app, "mail:flags", FlagsChanged { message_id, flags });
    }
    if let Some(place) = account {
        mail.engine.flush(place.account_id);
    }
    Ok(())
}

#[tauri::command(async)]
pub fn set_flags(
    app: AppHandle,
    mail: State<'_, Mail>,
    message_id: i64,
    changes: FlagChanges,
) -> Result<()> {
    change_flags(&app, &mail, message_id, changes.seen, changes.flagged)
}

#[tauri::command(async)]
pub fn set_label(
    app: AppHandle,
    mail: State<'_, Mail>,
    message_id: i64,
    name: String,
    op: String,
) -> Result<()> {
    let on = match op.as_str() {
        "add" => true,
        "remove" => false,
        _ => return Err("Unknown label operation.".into()),
    };
    let changed = mail.engine.store(|store| {
        let labels = store.set_label(message_id, &name, on)?;
        Ok::<_, StoreError>(labels.zip(store.locate(message_id)?))
    });
    if let Some((labels, place)) = changed.map_err(text)? {
        emit(&app, "mail:labels", LabelsChanged { message_id, labels });
        mail.engine.flush(place.account_id);
    }
    Ok(())
}

#[tauri::command(async)]
pub fn snooze(
    app: AppHandle,
    mail: State<'_, Mail>,
    message_id: i64,
    until: Option<i64>,
) -> Result<()> {
    if until.is_some_and(|until| until <= now()) {
        return Err("Choose a time in the future.".into());
    }
    let changed = mail
        .engine
        .store(|store| store.set_snooze(message_id, until))
        .map_err(text)?;
    match (changed, until) {
        (false, _) => {}
        (true, Some(_)) => emit(
            &app,
            "mail:removed",
            Removed {
                message_id,
                snoozed: true,
            },
        ),
        (true, None) => {
            let message_ids = [message_id];
            emit(&app, "mail:unsnoozed", Unsnoozed { message_ids });
        }
    }
    Ok(())
}

/// Remind about a message of one's own if nobody replies by `until`, or not any more.
#[tauri::command(async)]
pub fn remind_about(
    app: AppHandle,
    mail: State<'_, Mail>,
    message_id: i64,
    until: Option<i64>,
) -> Result<()> {
    if until.is_some_and(|until| until <= now()) {
        return Err("Choose a time in the future.".into());
    }
    let kept = mail
        .engine
        .store(|store| store.remind_about(message_id, until));
    if !kept.map_err(text)? {
        return Err("This message is not in the Sent folder.".into());
    }
    let message_ids = [message_id];
    emit(&app, "mail:unsnoozed", Unsnoozed { message_ids });
    Ok(())
}

pub(crate) fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_millis() as i64)
}

/// Move with `work`, then take the message out of the open lists. Returns the folder it came
/// from, or `None` when there is no way back: mail from a file, deleted from the Trash.
fn relocate(
    app: &AppHandle,
    mail: &Mail,
    message_id: i64,
    refused: impl Into<String>,
    work: impl FnOnce(&mut nuvora_store::MailStore) -> std::result::Result<bool, StoreError>,
) -> Result<Option<i64>> {
    // One second more than the interface gives, so that the last moment is not a race.
    let hold = UNDO_MS + 1_000;
    let done = mail
        .engine
        .store(|store| {
            let place = store.locate(message_id)?;
            let from = store.folder_of(message_id)?;
            if !work(store)? {
                return Ok(None);
            }
            store.hold_move(message_id, now() + hold)?;
            let from = from.filter(|_| matches!(store.folder_of(message_id), Ok(Some(_))));
            Ok::<_, StoreError>(Some((from, place)))
        })
        .map_err(text)?;
    let Some((from, place)) = done else {
        return Err(refused.into());
    };
    emit(
        app,
        "mail:removed",
        Removed {
            message_id,
            snoozed: false,
        },
    );
    if let Some(place) = place {
        let engine = mail.engine.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(hold as u64 + 50)).await;
            engine.flush(place.account_id);
        });
    }
    Ok(from)
}

#[tauri::command(async)]
pub fn move_message(
    app: AppHandle,
    mail: State<'_, Mail>,
    message_id: i64,
    target: String,
) -> Result<Option<i64>> {
    let role = match target.as_str() {
        "trash" => FolderRole::Trash,
        "archive" => FolderRole::Archive,
        _ => return Err("Unknown folder.".into()),
    };
    let refused = format!("This account has no {target} folder.");
    relocate(&app, &mail, message_id, refused, |store| {
        store.move_to_role(message_id, role)
    })
}

// ponytail: only inside one account. A move to another one needs a copy, a confirmation from
// its server and then the delete; the outbox has no such operation yet.
#[tauri::command(async)]
pub fn move_to_folder(
    app: AppHandle,
    mail: State<'_, Mail>,
    message_id: i64,
    folder_id: i64,
) -> Result<Option<i64>> {
    let refused = "The message cannot be moved to this folder.";
    relocate(&app, &mail, message_id, refused, |store| {
        store.move_to_folder(message_id, folder_id)
    })
}

/// Take a move back. `folder_id` is the folder the message came from.
#[tauri::command(async)]
pub fn undo_move(
    app: AppHandle,
    mail: State<'_, Mail>,
    message_id: i64,
    folder_id: i64,
) -> Result<()> {
    let back = mail
        .engine
        .store(|store| store.undo_move(message_id, folder_id, now()))
        .map_err(text)?;
    if !back {
        return Err("It is too late to undo: the message has moved already.".into());
    }
    let message_ids = [message_id];
    emit(&app, "mail:unsnoozed", Unsnoozed { message_ids });
    Ok(())
}

// Folders and the connection

#[tauri::command]
pub async fn create_folder(mail: State<'_, Mail>, account_id: i64, name: String) -> Result<()> {
    mail.engine
        .create_folder(account_id, &name)
        .await
        .map_err(text)
}

#[tauri::command]
pub async fn rename_folder(mail: State<'_, Mail>, folder_id: i64, name: String) -> Result<()> {
    mail.engine
        .rename_folder(folder_id, &name)
        .await
        .map_err(text)
}

#[tauri::command]
pub async fn delete_folder(mail: State<'_, Mail>, folder_id: i64) -> Result<()> {
    mail.engine.delete_folder(folder_id).await.map_err(text)
}

#[derive(Serialize)]
pub struct Cancelled {
    cancelled: bool,
}

#[tauri::command(async)]
pub fn cancel_sync(mail: State<'_, Mail>, account_id: i64) -> Cancelled {
    Cancelled {
        cancelled: mail.engine.cancel(account_id),
    }
}

#[derive(Serialize)]
pub struct Rearmed {
    rearmed: bool,
}

/// `online` comes from the page. Going offline needs nothing: the connections fail by
/// themselves and are retried.
#[tauri::command]
pub async fn network_changed(mail: State<'_, Mail>, online: bool) -> Result<Rearmed> {
    if online {
        mail.engine.reconnect();
    }
    Ok(Rearmed { rearmed: online })
}

#[cfg(test)]
mod tests {
    use super::file_name;

    #[test]
    fn a_file_gets_a_name_that_every_system_takes() {
        for (name, clean) in [
            ("Звіт за грудень.pdf", "Звіт за грудень.pdf"),
            ("Re: a/b\\c \"d\"?\n", "Re_ a_b_c _d___"),
            ("..hidden", "hidden"),
            (" report. . ", "report"),
            ("...", "message"),
            ("aux.txt", "_aux.txt"),
            ("Con", "_Con"),
            ("NUL.tar.gz", "_NUL.tar.gz"),
            ("com¹", "_com¹"),
            ("Contract.txt", "Contract.txt"),
            ("COM10", "COM10"),
        ] {
            assert_eq!(file_name(name), clean, "{name:?}");
        }
    }

    #[test]
    fn a_long_name_keeps_its_extension() {
        let long = "я".repeat(200);
        let stem = "я".repeat(116);
        assert_eq!(file_name(&format!("{long}.eml")), format!("{stem}.eml"));
        assert_eq!(file_name(&long), "я".repeat(120));
        // A dot in the middle of a sentence is no extension.
        let sentence = format!("Hello. {long}");
        assert_eq!(file_name(&sentence).chars().count(), 120);
    }
}
