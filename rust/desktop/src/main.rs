#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

use nuvora_core::{InboxCursor, InboxRow, MailStore, SearchFilters, demo::synthetic_mailbox};
use serde::{Deserialize, Serialize};
use std::{io::Read, path::Path, sync::Mutex};
use tauri::{
    AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder, webview::NewWindowResponse,
};

struct Demo(Mutex<MailStore>);
struct Smoke(bool);

#[derive(Serialize, Deserialize)]
struct Cursor {
    id: i64,
    date: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    id: i64,
    account_id: i64,
    subject: Option<String>,
    thread_id: Option<i64>,
    from_name: Option<String>,
    from_address: Option<String>,
    date: Option<i64>,
    seen: bool,
    flagged: bool,
    has_attachments: bool,
    snippet: Option<String>,
}

impl From<InboxRow> for Summary {
    fn from(row: InboxRow) -> Self {
        Self {
            id: row.id,
            account_id: row.account_id,
            subject: row.subject,
            thread_id: row.thread_id,
            from_name: row.from_name,
            from_address: row.from_address,
            date: row.date,
            seen: row.seen,
            flagged: row.flagged,
            has_attachments: row.has_attachments,
            snippet: row.snippet,
        }
    }
}

#[derive(Serialize)]
struct Page {
    rows: Vec<Summary>,
    next: Option<Cursor>,
}

#[derive(Serialize)]
struct Message {
    subject: Option<String>,
    body: Option<String>,
    fetched: bool,
}

#[derive(Serialize)]
struct Account {
    id: i64,
    email: String,
    display_name: Option<String>,
    unread: i64,
    folders: Vec<Folder>,
}

#[derive(Serialize)]
struct Folder {
    id: i64,
    name: String,
    unread: i64,
}

#[tauri::command]
fn accounts(demo: State<'_, Demo>) -> Result<Vec<Account>, &'static str> {
    let store = demo.0.lock().map_err(|_| "Preview unavailable")?;
    store
        .list_accounts()
        .map_err(|_| "Accounts unavailable")?
        .into_iter()
        .map(|account| {
            let folders = store
                .list_folders(account.id)
                .map_err(|_| "Folders unavailable")?;
            let unread = folders
                .iter()
                .filter(|f| f.name == "INBOX")
                .map(|f| f.unread)
                .sum();
            Ok(Account {
                id: account.id,
                email: account.email,
                display_name: account.display_name,
                unread,
                folders: folders
                    .into_iter()
                    .map(|f| Folder {
                        id: f.id,
                        name: f.name,
                        unread: f.unread,
                    })
                    .collect(),
            })
        })
        .collect()
}

#[tauri::command]
fn folder(demo: State<'_, Demo>, folder_id: i64) -> Result<Vec<Summary>, &'static str> {
    let store = demo.0.lock().map_err(|_| "Preview unavailable")?;
    Ok(store
        .list_folder(folder_id)
        .map_err(|_| "Folder unavailable")?
        .into_iter()
        .map(Into::into)
        .collect())
}

#[tauri::command]
fn inbox(
    demo: State<'_, Demo>,
    account_id: Option<i64>,
    cursor: Option<Cursor>,
) -> Result<Page, &'static str> {
    let store = demo.0.lock().map_err(|_| "Preview unavailable")?;
    let after = cursor.map(|c| InboxCursor {
        id: c.id,
        date: c.date,
    });
    let page = store
        .inbox_page(account_id, after, 1)
        .map_err(|_| "Inbox unavailable")?;
    Ok(Page {
        rows: page.rows.into_iter().map(Into::into).collect(),
        next: page.next.map(|c| Cursor {
            id: c.id,
            date: c.date,
        }),
    })
}

#[derive(Serialize)]
struct Scheduled {
    id: i64,
    send_at: i64,
}

#[tauri::command]
fn scheduled(
    demo: State<'_, Demo>,
    account_id: Option<i64>,
) -> Result<Vec<Scheduled>, &'static str> {
    let store = demo.0.lock().map_err(|_| "Preview unavailable")?;
    Ok(store
        .list_scheduled_sends(account_id)
        .map_err(|_| "Schedule unavailable")?
        .into_iter()
        .map(|row| Scheduled {
            id: row.id,
            send_at: row.send_at,
        })
        .collect())
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct SearchInput {
    account_id: Option<i64>,
    folder_id: Option<i64>,
    date_from: Option<i64>,
    date_to: Option<i64>,
    has_attachments: bool,
}

impl From<SearchInput> for SearchFilters {
    fn from(input: SearchInput) -> Self {
        Self {
            account_id: input.account_id,
            folder_id: input.folder_id,
            date_from: input.date_from,
            date_to: input.date_to,
            has_attachments: input.has_attachments,
        }
    }
}

#[derive(Serialize)]
struct SearchSummary {
    #[serde(flatten)]
    summary: Summary,
    highlight: String,
}

#[tauri::command]
fn search(
    demo: State<'_, Demo>,
    query: String,
    filters: Option<SearchInput>,
) -> Result<Vec<SearchSummary>, &'static str> {
    if query.encode_utf16().count() > 200 {
        return Err("Search text is too long");
    }
    let store = demo.0.lock().map_err(|_| "Preview unavailable")?;
    let filters = filters.unwrap_or_default().into();
    Ok(store
        .search_hits(&query, &filters)
        .map_err(|_| "Search unavailable")?
        .into_iter()
        .map(|hit| SearchSummary {
            summary: hit.message.into(),
            highlight: hit.highlight,
        })
        .collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AttachmentSummary {
    id: i64,
    message_id: i64,
    filename: String,
    mime_type: Option<String>,
    size: Option<i64>,
    has_file: bool,
    account_id: i64,
    subject: Option<String>,
    from_name: Option<String>,
    from_address: Option<String>,
    date: Option<i64>,
}

#[derive(Deserialize)]
struct FlagsInput {
    seen: Option<bool>,
    flagged: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FlagsEvent {
    message_id: i64,
    seen: bool,
    flagged: bool,
}

#[tauri::command]
fn set_flags(
    demo: State<'_, Demo>,
    account_id: i64,
    id: i64,
    changes: FlagsInput,
) -> Result<Option<FlagsEvent>, &'static str> {
    let store = demo.0.lock().map_err(|_| "Preview unavailable")?;
    Ok(store
        .set_local_flags(account_id, id, changes.seen, changes.flagged)
        .map_err(|_| "Could not change local flags")?
        .map(|flags| FlagsEvent {
            message_id: id,
            seen: flags.seen,
            flagged: flags.flagged,
        }))
}

#[derive(Deserialize)]
struct RehearsalEndpoint {
    host: String,
    port: u16,
    secure: bool,
}

impl From<RehearsalEndpoint> for nuvora_core::onboarding::RehearsalServer {
    fn from(endpoint: RehearsalEndpoint) -> Self {
        Self {
            host: endpoint.host,
            port: endpoint.port,
            secure: endpoint.secure,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RehearsalInput {
    email: String,
    display_name: Option<String>,
    imap: RehearsalEndpoint,
    smtp: RehearsalEndpoint,
}

#[tauri::command]
fn add_rehearsal_account(demo: State<'_, Demo>, input: RehearsalInput) -> Result<i64, String> {
    let mut store = demo.0.lock().map_err(|_| "Preview unavailable")?;
    let account = nuvora_core::onboarding::RehearsalAccount {
        email: input.email,
        display_name: input.display_name,
        imap: input.imap.into(),
        smtp: input.smtp.into(),
    };
    store
        .add_rehearsal_account(&account)
        .map_err(|error| error.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DraftRow {
    id: i64,
    account_id: i64,
    account_email: String,
    subject: String,
    updated_at: i64,
}

#[derive(Deserialize, Serialize)]
struct DraftInput {
    to: Vec<String>,
    #[serde(default)]
    cc: Vec<String>,
    #[serde(default)]
    bcc: Vec<String>,
    subject: String,
    #[serde(default)]
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    html: Option<String>,
}

#[tauri::command]
fn local_drafts(demo: State<'_, Demo>) -> Result<Vec<DraftRow>, &'static str> {
    let store = demo.0.lock().map_err(|_| "Preview unavailable")?;
    let mut rows = Vec::new();
    for account in store.list_accounts().map_err(|_| "Accounts unavailable")? {
        let drafts = store
            .list_local_drafts(account.id)
            .map_err(|_| "Drafts unavailable")?;
        rows.extend(drafts.into_iter().map(|draft| DraftRow {
            id: draft.id,
            account_id: account.id,
            account_email: account.email.clone(),
            subject: draft.subject,
            updated_at: draft.updated_at,
        }));
    }
    rows.sort_unstable_by_key(|row| std::cmp::Reverse((row.updated_at, row.id)));
    Ok(rows)
}

#[tauri::command]
fn local_draft(
    demo: State<'_, Demo>,
    account_id: i64,
    draft_id: i64,
) -> Result<Option<DraftInput>, &'static str> {
    let store = demo.0.lock().map_err(|_| "Preview unavailable")?;
    Ok(store
        .read_local_draft(account_id, draft_id)
        .map_err(|_| "Draft unavailable")?
        .map(|draft| DraftInput {
            to: draft.content.to,
            cc: draft.content.cc,
            bcc: draft.content.bcc,
            subject: draft.content.subject,
            text: draft.content.body_text,
            html: draft.content.body_html,
        }))
}

#[tauri::command]
fn save_local_draft(
    demo: State<'_, Demo>,
    account_id: i64,
    draft_id: Option<i64>,
    draft: DraftInput,
) -> Result<Option<i64>, String> {
    let mut store = demo.0.lock().map_err(|_| "Preview unavailable")?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "Could not read the clock")?
        .as_millis();
    let now = i64::try_from(now).map_err(|_| "Could not read the clock")?;
    let content = nuvora_core::drafts::DraftContent {
        to: draft.to,
        cc: draft.cc,
        bcc: draft.bcc,
        subject: draft.subject,
        body_text: draft.text,
        body_html: draft.html,
    };
    store
        .save_local_draft(account_id, draft_id, &content, now)
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn move_local(
    demo: State<'_, Demo>,
    account_id: i64,
    id: i64,
    folder_id: Option<i64>,
) -> Result<bool, &'static str> {
    let store = demo.0.lock().map_err(|_| "Preview unavailable")?;
    match folder_id {
        Some(folder) => store.move_local_message(account_id, id, folder),
        None => store.archive_local_message(account_id, id),
    }
    .map_err(|_| "Could not move the local message")
}

#[tauri::command]
fn search_attachments(
    demo: State<'_, Demo>,
    query: String,
    filters: Option<SearchInput>,
) -> Result<Vec<AttachmentSummary>, &'static str> {
    if query.encode_utf16().count() > 200 {
        return Err("Search text is too long");
    }
    let store = demo.0.lock().map_err(|_| "Preview unavailable")?;
    let filters = filters.unwrap_or_default().into();
    Ok(store
        .search_attachments(&query, &filters)
        .map_err(|_| "Attachment search unavailable")?
        .into_iter()
        .map(|row| AttachmentSummary {
            id: row.id,
            message_id: row.message_id,
            filename: row.filename,
            mime_type: row.mime_type,
            size: row.size,
            has_file: false,
            account_id: row.account_id,
            subject: row.subject,
            from_name: row.from_name,
            from_address: row.from_address,
            date: row.date,
        })
        .collect())
}

#[tauri::command]
fn thread(demo: State<'_, Demo>, account_id: i64, id: i64) -> Result<Vec<Summary>, &'static str> {
    let store = demo.0.lock().map_err(|_| "Preview unavailable")?;
    Ok(store
        .thread_messages(account_id, id)
        .map_err(|_| "Conversation unavailable")?
        .into_iter()
        .map(Into::into)
        .collect())
}

#[tauri::command]
fn message(
    demo: State<'_, Demo>,
    account_id: i64,
    id: i64,
) -> Result<Option<Message>, &'static str> {
    let store = demo.0.lock().map_err(|_| "Preview unavailable")?;
    Ok(store
        .read_plain_message(account_id, id)
        .map_err(|_| "Message unavailable")?
        .map(|row| Message {
            subject: row.subject,
            body: row.body_text,
            fetched: row.body_fetched,
        }))
}

#[tauri::command]
fn smoke_result(
    app: AppHandle,
    smoke: State<'_, Smoke>,
    error: Option<String>,
) -> Result<(), &'static str> {
    if !smoke.0 {
        return Err("Smoke mode is disabled");
    }
    if let Some(path) = std::env::var_os("NUVORA_SMOKE_REPORT") {
        if std::fs::write(path, error.as_deref().unwrap_or("PASS")).is_err() {
            return Err("Could not write the local smoke report");
        }
    }
    let code = match error {
        None => {
            println!(
                "PASS: Tauri WebView, unified Inbox, account switching, paging and scoped message reads."
            );
            0
        }
        Some(error) => {
            eprintln!("FAIL: {error}");
            1
        }
    };
    // Called from an invoke handler on Windows: schedule termination off the WebView callback.
    std::thread::spawn(move || app.exit(code));
    Ok(())
}

/// Only a small explicit theme export may cross between the two profiles.
/// Return hard-coded tokens so file content is never inserted as JavaScript.
fn legacy_theme(path: &Path) -> Option<&'static str> {
    let mut contents = String::new();
    std::fs::File::open(path)
        .ok()?
        .take(65)
        .read_to_string(&mut contents)
        .ok()?;
    if contents.len() > 64 {
        return None;
    }
    match contents.trim_end_matches(['\r', '\n']) {
        "nuvora-theme-v1=light" => Some("light"),
        "nuvora-theme-v1=dark" => Some("dark"),
        _ => None,
    }
}

fn legacy_theme_script(profile: &Path) -> Option<String> {
    let theme = legacy_theme(&profile.join("legacy-theme.txt"))?;
    Some(format!("window.__NUVORA_LEGACY_THEME__ = '{theme}';"))
}

#[cfg(feature = "mime-smoke")]
fn seed_mime_smoke(store: &mut MailStore) -> Result<(), Box<dyn std::error::Error>> {
    use nuvora_core::onboarding::*;
    let endpoint = || RehearsalServer {
        host: "127.0.0.1".into(),
        port: 1993,
        secure: true,
    };
    let existing = store
        .list_accounts()?
        .into_iter()
        .find(|account| account.email == "mime-smoke@example.test");
    let account = if let Some(account) = existing {
        account.id
    } else {
        store.add_rehearsal_account(&RehearsalAccount {
            email: "mime-smoke@example.test".into(),
            display_name: Some("MIME fixture".into()),
            imap: endpoint(),
            smtp: endpoint(),
        })?
    };
    let folder = store
        .list_folders(account)?
        .into_iter()
        .find(|folder| folder.name == "INBOX")
        .ok_or("Missing fixture Inbox")?
        .id;
    if !store.list_folder(folder)?.is_empty() {
        return Ok(());
    }
    let samples: [&[u8]; 2] = [
        b"Subject: =?UTF-8?Q?Caf=C3=A9_notes?=\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nCaf=C3=A9 body",
        b"Subject: HTML-only specimen\r\nContent-Type: text/html\r\n\r\n<p>omit-html-smoke</p><img src='https://example.test/never'>",
    ];
    let mut rows = Vec::new();
    for (index, bytes) in samples.into_iter().enumerate() {
        let message = nuvora_core::mime::decode_plain(bytes).ok_or("Invalid MIME smoke fixture")?;
        rows.push((
            index as u32 + 1,
            message.subject,
            false,
            false,
            Some(message.text),
        ));
    }
    store.apply_uid_page(account, folder, 81, 0, &rows)?;
    Ok(())
}

fn preview_profile(app: &tauri::App) -> tauri::Result<std::path::PathBuf> {
    let path = app.path().app_local_data_dir()?;
    Ok(if cfg!(feature = "refresh-eval") {
        path.join("refresh-evaluation")
    } else if cfg!(feature = "mime-smoke") {
        path.join("mime-evaluation")
    } else {
        path
    })
}

#[tauri::command]
fn refresh_fixture(demo: State<'_, Demo>) -> Result<(), &'static str> {
    #[cfg(not(feature = "refresh-eval"))]
    {
        let _ = demo;
        Err("Offline refresh demo is disabled")
    }
    #[cfg(feature = "refresh-eval")]
    {
        use nuvora_core::receive_batch::{ReceiveMode, WireMessage, commit_received_batch};
        let mut store = demo.0.lock().map_err(|_| "Fixture unavailable")?;
        let account = store
            .list_accounts()
            .map_err(|_| "Fixture unavailable")?
            .into_iter()
            .find(|a| a.email == "mime-smoke@example.test")
            .ok_or("Fixture unavailable")?
            .id;
        let folder = store
            .list_folders(account)
            .map_err(|_| "Fixture unavailable")?
            .into_iter()
            .find(|f| f.name == "INBOX")
            .ok_or("Fixture unavailable")?
            .id;
        let cursor = match store
            .list_folder(folder)
            .map_err(|_| "Fixture unavailable")?
            .len()
        {
            2 => 2,
            4 => 4,
            _ => return Err("Unexpected offline fixture state"),
        };
        let pair: [&[u8]; 2] = [
            b"Subject: Offline Refresh plain\r\n\r\nText from the local refresh fixture",
            b"Subject: Offline Refresh metadata\r\nContent-Type: text/html\r\n\r\n<p>refresh-html-hidden</p>",
        ];
        let wire = pair
            .into_iter()
            .enumerate()
            .map(|(i, content)| WireMessage {
                uid: 3 + i as u32,
                seen: false,
                flagged: false,
                declared_size: content.len(),
                content,
            })
            .collect::<Vec<_>>();
        commit_received_batch(
            &mut store,
            account,
            folder,
            ReceiveMode::Incremental {
                validity: 81,
                cursor,
            },
            2,
            &wire,
        )
        .map_err(|_| "Offline refresh failed")?;
        Ok(())
    }
}

fn main() {
    let smoke = std::env::args().skip(1).any(|arg| arg == "--smoke");
    // Only the debug smoke harness may supply a fixture path. Normal launches
    // use synthetic storage in the Rust preview application directory.
    let fixture = if let Some(path) = (cfg!(debug_assertions) && smoke)
        .then(|| std::env::var_os("NUVORA_SMOKE_SNAPSHOT"))
        .flatten()
        .map(std::path::PathBuf::from)
    {
        if std::env::args()
            .skip(1)
            .any(|arg| arg == "--seed-smoke-snapshot")
        {
            // Reserve without truncating anything, even if the path already exists.
            std::fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&path)
                .expect("fresh smoke snapshot path");
            nuvora_core::demo::write_synthetic_snapshot(&path).expect("write synthetic snapshot");
        }
        MailStore::open_snapshot(&path).expect("validate smoke snapshot read-only");
        Some(path)
    } else {
        None
    };
    let seed_smoke_snapshot = smoke
        && std::env::args()
            .skip(1)
            .any(|arg| arg == "--seed-smoke-snapshot");
    let smoke_profile = (cfg!(debug_assertions) && smoke)
        .then(|| std::env::var_os("NUVORA_SMOKE_WEBVIEW"))
        .flatten()
        .map(std::path::PathBuf::from);
    tauri::Builder::default()
        .manage(Smoke(smoke))
        .invoke_handler(tauri::generate_handler![
            accounts,
            folder,
            inbox,
            thread,
            message,
            search,
            search_attachments,
            set_flags,
            move_local,
            local_drafts,
            local_draft,
            save_local_draft,
            add_rehearsal_account,
            scheduled,
            smoke_result,
            refresh_fixture
        ])
        .setup(move |app| {
            let store = if let Some(source) = fixture.as_ref() {
                let profile = source.with_file_name("rust-demo-mailbox-v1.sqlite");
                nuvora_core::demo::open_synthetic_profile(&profile)?
            } else if smoke {
                synthetic_mailbox()?
            } else {
                let profile = preview_profile(app)?;
                std::fs::create_dir_all(&profile)?;
                nuvora_core::demo::open_synthetic_profile(
                    &profile.join("rust-demo-mailbox-v1.sqlite"),
                )?
            };
            #[cfg(feature = "mime-smoke")]
            let store = {
                let mut store = store;
                if !smoke || (seed_smoke_snapshot && fixture.is_some()) {
                    seed_mime_smoke(&mut store)?;
                }
                store
            };
            app.manage(Demo(Mutex::new(store)));
            let mut window =
                WebviewWindowBuilder::new(app, "preview", WebviewUrl::App("index.html".into()))
                    .title(if cfg!(feature = "refresh-eval") {
                        "Nuvora · Offline Refresh Evaluation"
                    } else if cfg!(feature = "mime-smoke") {
                        "Nuvora · Offline MIME Evaluation"
                    } else {
                        "Nuvora · Rust migration build"
                    })
                    .inner_size(1280.0, 800.0)
                    .visible(!smoke)
                    .on_navigation(|url| {
                        matches!(
                            (
                                url.scheme(),
                                url.host_str(),
                                url.port(),
                                url.path(),
                                url.query(),
                                url.fragment()
                            ),
                            (
                                "http",
                                Some("tauri.localhost"),
                                None,
                                "/" | "/index.html",
                                None,
                                None
                            ) | (
                                "tauri",
                                Some("localhost"),
                                None,
                                "/" | "/index.html",
                                None,
                                None
                            )
                        )
                    })
                    .on_new_window(|_, _| NewWindowResponse::Deny);
            if smoke {
                if let Some(ref profile) = smoke_profile {
                    window = window.data_directory(profile.clone());
                    if cfg!(feature = "mime-smoke") {
                        window =
                            window.initialization_script("window.__NUVORA_SMOKE_MIME__ = true;");
                    }
                    if let Some(script) = profile.parent().and_then(legacy_theme_script) {
                        window = window.initialization_script(script);
                    }
                    let phase = if seed_smoke_snapshot {
                        "seed"
                    } else {
                        "verify"
                    };
                    window = window.initialization_script(format!(
                        "window.__NUVORA_SMOKE_PREF__ = '{phase}';"
                    ));
                } else {
                    window = window.incognito(true);
                }
                window = window.initialization_script("window.__NUVORA_SMOKE__ = true;");
            } else {
                // The Rust preview has its own bundle identifier and does not share
                // Chromium storage with the installed Electron app.
                let profile = preview_profile(app)?;
                if let Some(script) = legacy_theme_script(&profile) {
                    window = window.initialization_script(script);
                }
                window = window.data_directory(profile.join("renderer"));
            }
            if cfg!(feature = "refresh-eval") {
                window = window.initialization_script("window.__NUVORA_OFFLINE_REFRESH__ = true;");
            }
            window.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Nuvora preview host");
}
