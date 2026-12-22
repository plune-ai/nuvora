//! Engine events for the interface, the return of snoozed mail, and reminders.

use notify_rust::Notification;
use nuvora_core::view::{Connection, ConnectionState, Outbox};
use nuvora_sync::{Engine, Event};
use serde::Serialize;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use tokio::sync::broadcast::error::RecvError;

/// How often to look for snoozed mail that is due and for events that start soon.
const CLOCK_CHECK: Duration = Duration::from_secs(20);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    account_id: i64,
    folder: Option<String>,
    folder_index: usize,
    folder_count: usize,
    stored: usize,
    done: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NewMail {
    account_id: String,
    count: usize,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Unsnoozed {
    message_ids: Vec<i64>,
}

pub fn emit(app: &AppHandle, channel: &str, payload: impl Serialize + Clone) {
    // It fails only while the window is closing.
    let _ = app.emit(channel, payload);
}

/// Subscribes at once, so nothing that happens after this call is missed.
pub fn forward(app: AppHandle, engine: &Engine) {
    let mut events = engine.events();
    let (snoozed, window) = (engine.clone(), app.clone());
    tauri::async_runtime::spawn(async move {
        loop {
            match events.recv().await {
                Ok(event) => publish(&app, event),
                Err(RecvError::Lagged(_)) => {}
                Err(RecvError::Closed) => break,
            }
        }
    });
    tauri::async_runtime::spawn(async move {
        loop {
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |time| time.as_millis() as i64);
            // A busy database is asked again at the next check.
            if let Ok(message_ids) = snoozed.store(|store| store.wake_snoozed(now))
                && !message_ids.is_empty()
            {
                emit(&window, "mail:unsnoozed", Unsnoozed { message_ids });
            }
            if let Ok(Some((title, text))) = snoozed.due_reminders(now) {
                let identifier = window.config().identifier.clone();
                std::thread::spawn(move || remind(&identifier, &title, &text));
            }
            tokio::time::sleep(CLOCK_CHECK).await;
        }
    });
}

/// Tauri has a plugin for this, but it also replaces `Notification` in the pages of web apps.
fn remind(identifier: &str, title: &str, text: &str) {
    let mut notification = Notification::new();
    notification.summary(title).body(text).auto_icon();
    // Windows shows nothing for a name it does not know, and it knows only installed apps.
    #[cfg(windows)]
    if !std::env::current_exe().is_ok_and(|exe| exe.components().any(|c| c.as_os_str() == "target"))
    {
        notification.app_id(identifier);
    }
    #[cfg(target_os = "macos")]
    let _ = notify_rust::set_application(identifier);
    #[cfg(target_os = "linux")]
    let _ = identifier;
    match notification.show() {
        // GNOME takes a notification away together with the connection that sent it.
        #[cfg(target_os = "linux")]
        Ok(shown) => shown.on_close(|| {}),
        #[cfg(not(target_os = "linux"))]
        Ok(_) => {}
        Err(error) => eprintln!("reminder: {error}"),
    }
}

fn publish(app: &AppHandle, event: Event) {
    match event {
        Event::Progress {
            account,
            folder,
            index,
            count,
            stored,
        } => {
            let done = folder.is_none();
            let progress = Progress {
                account_id: account,
                folder,
                folder_index: index,
                folder_count: count,
                stored,
                done,
            };
            emit(app, "sync:progress", progress);
        }
        Event::Connection {
            syncing,
            error,
            problems,
        } => {
            let state = match (&error, syncing) {
                (Some(_), _) => ConnectionState::Error,
                (None, true) => ConnectionState::Syncing,
                (None, false) => ConnectionState::Idle,
            };
            let connection = Connection {
                state,
                detail: error,
                problems,
            };
            emit(app, "sync:connection", connection);
        }
        Event::NewMail { account, messages } => {
            let account_id = account.to_string();
            let count = messages.len();
            emit(app, "mail:new", NewMail { account_id, count });
        }
        // Every pass that changes something also reports progress, and lists reload on that.
        Event::Changed { .. } => {}
        Event::Outbox(counts) => {
            let counts = Outbox {
                queued: counts.queued,
                sending: counts.sending,
                failed: counts.failed,
            };
            emit(app, "outbox:changed", counts);
        }
    }
}
