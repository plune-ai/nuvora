//! Engine events for the interface, the return of snoozed mail, reminders, and notifications.

use crate::commands::Mail;
use notify_rust::{Notification, NotificationResponse};
use nuvora_core::view::{Connection, ConnectionState, InboxRow, Outbox, Progress};
use nuvora_sync::{Engine, Event};
use serde::Serialize;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::broadcast::error::RecvError;

/// How often to look for snoozed mail that is due and for events that start soon.
const CLOCK_CHECK: Duration = Duration::from_secs(20);
/// How many senders a notification names.
const NAMED: usize = 3;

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
                std::thread::spawn(move || notify(&identifier, &title, &text));
            }
            tokio::time::sleep(CLOCK_CHECK).await;
        }
    });
}

/// Show a notification and wait until it goes away. Returns whether a person clicked it.
///
/// Tauri has a plugin for this, but it also replaces `Notification` in the pages of web apps.
fn notify(identifier: &str, title: &str, text: &str) -> bool {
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
    {
        let _ = identifier;
        // The text may have markup here, and it can come from the sender of a message.
        notification.body(&crate::windows::escape(text));
        // Without an action of this name a click only closes the notification.
        notification.action("default", "Open");
    }
    let mut clicked = false;
    // GNOME takes a notification away together with the connection that sent it, so waiting is
    // needed even when nobody asks about the click.
    let waited = notification.show().and_then(|shown| {
        shown.wait_for_response(|response: &NotificationResponse| {
            clicked = *response == NotificationResponse::Default;
        })
    });
    if let Err(error) = waited {
        eprintln!("notification: {error}");
    }
    clicked
}

/// Tell about mail that arrived, unless a person is looking at the window.
fn announce(app: &AppHandle, arrived: &[i64]) {
    // The check of the real app must not show anything on the screen.
    let wanted = crate::tray::chosen(app).notify;
    if cfg!(feature = "smoke") || !wanted || crate::windows::in_front(app) {
        return;
    }
    let mail = app.state::<Mail>();
    let news = mail.engine.store(|store| store.unread_in_inbox(arrived));
    let news = news.unwrap_or_default();
    let Some((title, text)) = headline(&news) else {
        return;
    };
    let app = app.clone();
    std::thread::spawn(move || {
        if !notify(&app.config().identifier, &title, &text) {
            return;
        }
        // One message opens by itself. So does the newest of several when the mail is closed.
        if news.len() == 1 || !crate::windows::show_mail(&app) {
            let open = crate::windows::open_message(app, news[0].id);
            if let Err(error) = tauri::async_runtime::block_on(open) {
                eprintln!("notification: {error}");
            }
        }
    });
}

/// The title and the text of a notification about new mail.
fn headline(news: &[InboxRow]) -> Option<(String, String)> {
    let sender = |row: &InboxRow| {
        let name = row.from_name.clone().filter(|name| !name.trim().is_empty());
        let name = name.or_else(|| row.from_address.clone());
        name.unwrap_or_else(|| "Unknown sender".into())
    };
    match news {
        [] => None,
        [row] => {
            let subject = row.subject.clone().filter(|text| !text.trim().is_empty());
            Some((
                sender(row),
                subject.unwrap_or_else(|| "(no subject)".into()),
            ))
        }
        rows => {
            let mut senders: Vec<String> = Vec::new();
            for sender in rows.iter().map(sender) {
                if !senders.contains(&sender) {
                    senders.push(sender);
                }
            }
            let more = senders.len().saturating_sub(NAMED);
            senders.truncate(NAMED);
            let mut text = senders.join(", ");
            if more > 0 {
                text += &format!(" and {more} more");
            }
            Some((format!("{} new messages", rows.len()), text))
        }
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
            announce(app, &messages);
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

#[cfg(test)]
mod tests {
    use super::*;

    fn from(name: Option<&str>, subject: &str) -> InboxRow {
        InboxRow {
            id: 1,
            account_id: 1,
            thread_id: None,
            subject: Some(subject.into()),
            from_name: name.map(Into::into),
            from_address: Some("ann@example.test".into()),
            to: None,
            date: None,
            seen: false,
            flagged: false,
            has_attachments: false,
            snippet: None,
            snooze_until: None,
            remind_at: None,
            labels: Vec::new(),
            highlight: None,
        }
    }

    #[test]
    fn a_notification_names_the_senders() {
        let text =
            |news: &[InboxRow]| headline(news).map(|(title, text)| format!("{title}: {text}"));
        assert_eq!(text(&[]), None);
        assert_eq!(text(&[from(Some("Ann"), "Lunch")]).unwrap(), "Ann: Lunch");
        assert_eq!(
            text(&[from(Some(" "), "")]).unwrap(),
            "ann@example.test: (no subject)"
        );
        let many = ["Ann", "Bob", "Ann", "Cy", "Di", "Ed"].map(|name| from(Some(name), "x"));
        assert_eq!(
            text(&many).unwrap(),
            "6 new messages: Ann, Bob, Cy and 2 more"
        );
    }
}
