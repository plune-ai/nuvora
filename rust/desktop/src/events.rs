//! Engine events for the interface, and the return of snoozed mail.

use nuvora_sync::{Engine, Event};
use serde::Serialize;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use tokio::sync::broadcast::error::RecvError;

const SNOOZE_CHECK: Duration = Duration::from_secs(20);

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
struct Connection {
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NewMail {
    account_id: String,
    count: usize,
}

#[derive(Clone, Serialize)]
struct Outbox {
    queued: i64,
    sending: i64,
    failed: i64,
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
            tokio::time::sleep(SNOOZE_CHECK).await;
        }
    });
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
        Event::Connection { syncing, error } => {
            let state = match (&error, syncing) {
                (Some(_), _) => "error",
                (None, true) => "syncing",
                (None, false) => "idle",
            };
            let detail = error;
            emit(app, "sync:connection", Connection { state, detail });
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
