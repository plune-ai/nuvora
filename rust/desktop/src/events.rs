//! Engine events for the interface, the return of snoozed mail, reminders, and notifications.

use crate::commands::Mail;
use notify_rust::{Notification, NotificationResponse};
use nuvora_core::view::{Connection, ConnectionState, InboxRow, Lane, Outbox, Progress};
use nuvora_store::StoreError;
use nuvora_sync::{Engine, Event};
use serde::Serialize;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::broadcast::error::RecvError;

/// How often to look for snoozed mail that is due, for mail without a reply and for events that
/// start soon.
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
            let now = crate::commands::now();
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
            if let Ok(late) = snoozed.store(|store| store.take_due_follow_ups(now))
                && let Some((title, text)) = unanswered(&late)
            {
                let message_ids = late.iter().map(|row| row.id).collect();
                emit(&window, "mail:unsnoozed", Unsnoozed { message_ids });
                tell(&window, title, text, late);
            }
            if let Some(text) = daily(&snoozed, now) {
                tell(&window, "Your mail today".into(), text, Vec::new());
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
    if !crate::tray::chosen(app).notify || crate::windows::in_front(app) {
        return;
    }
    let mail = app.state::<Mail>();
    let news = mail.engine.store(|store| store.unread_in_inbox(arrived));
    let news = news.unwrap_or_default();
    if let Some((title, text)) = headline(&news) {
        tell(app, title, text, news);
    }
}

/// Show a notification about messages. A click on it leads to them.
pub fn tell(app: &AppHandle, title: String, text: String, news: Vec<InboxRow>) {
    // The check of the real app must not show anything on the screen.
    if cfg!(feature = "smoke") {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if !notify(&app.config().identifier, &title, &text) {
            return;
        }
        if news.is_empty() {
            crate::windows::show_or_open(&app);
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

/// The title and the text of a notification about messages that nobody has replied to.
fn unanswered(late: &[InboxRow]) -> Option<(String, String)> {
    let subject = |row: &InboxRow| {
        let subject = row.subject.clone().filter(|text| !text.trim().is_empty());
        subject.unwrap_or_else(|| "(no subject)".into())
    };
    match late {
        [] => None,
        [row] => {
            let to = row.to.as_deref().unwrap_or_default().join(", ");
            Some(("No reply yet".into(), format!("To {to}: {}", subject(row))))
        }
        rows => {
            let named: Vec<_> = rows.iter().take(NAMED).map(subject).collect();
            let title = format!("{} messages without a reply", rows.len());
            Some((title, named.join(", ")))
        }
    }
}

/// The summary of the day, when a person wants it and its time has come.
fn daily(engine: &Engine, now: i64) -> Option<String> {
    const DAY: i64 = 24 * 60 * 60 * 1000;
    let found = engine.store(|store| {
        if !store.take_summary(now)? {
            return Ok(None);
        }
        let today = store.today_start()?;
        let unread = store.lane_counts(today)?.remove(&Lane::Inbox).unwrap_or(0);
        let waiting = store.unanswered(None)?.len() as i64;
        Ok::<_, StoreError>(Some((today, unread, waiting)))
    });
    let (today, unread, waiting) = found.ok()??;
    let events = engine.events_between(today, today + DAY).ok()?;
    let events = events.iter().filter(|event| !event.cancelled).count() as i64;
    summary(unread, waiting, events)
}

/// Only what there is. A day with nothing needs no notification.
fn summary(unread: i64, waiting: i64, events: i64) -> Option<String> {
    let events_name = if events == 1 { "event" } else { "events" };
    let parts = [
        (unread, "unread"),
        (waiting, "without a reply"),
        (events, &format!("{events_name} today")),
    ];
    let parts = parts.iter().filter(|(count, _)| *count > 0);
    let parts: Vec<_> = parts.map(|(count, of)| format!("{count} {of}")).collect();
    (!parts.is_empty()).then(|| parts.join(", "))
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
    fn the_summary_names_only_what_there_is() {
        let all = "8 unread, 2 without a reply, 1 event today";
        assert_eq!(summary(8, 2, 1).unwrap(), all);
        assert_eq!(summary(0, 0, 3).unwrap(), "3 events today");
        assert_eq!(summary(0, 0, 0), None);
    }

    #[test]
    fn a_reminder_says_to_whom_the_message_went() {
        let row = InboxRow {
            to: Some(vec!["Olena Bondar".into()]),
            ..from(None, "Quote")
        };
        let (title, text) = unanswered(std::slice::from_ref(&row)).unwrap();
        assert_eq!(
            (&title[..], &text[..]),
            ("No reply yet", "To Olena Bondar: Quote")
        );
        let (title, text) = unanswered(&[row.clone(), row]).unwrap();
        assert_eq!(title, "2 messages without a reply");
        assert_eq!(text, "Quote, Quote");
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
