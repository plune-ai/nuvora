//! The desktop host: its commands and events.

use nuvora_core::{
    ComposedMessage,
    view::{
        Agent, AppUpdate, Assistant, AssistantTask, AttachmentPreview, AttachmentSearchHit,
        Autoconfig, CalendarEvent, CalendarServer, Contact, DriveFile, FlagChanges, FoundAgent,
        Imported, InboxRow, Invitation, Lane, LogEntry, MailAccount, ManualAccount, MessageBody,
        Permission, PickedFile, Question, ReplyContext, Rsvp, Rule, RuleRun, SearchFilters,
        Settings, Signature, Template, UnsentSend, WebApp,
    },
};
use serde::{
    Deserialize, Serialize,
    de::{DeserializeOwned, IgnoredAny},
};
use std::{collections::BTreeMap, pin::Pin};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(catch, js_namespace = ["window", "__TAURI__", "core"], js_name = invoke)]
    async fn invoke(command: &str, arguments: JsValue) -> Result<JsValue, JsValue>;

    #[wasm_bindgen(catch, js_namespace = ["window", "__TAURI__", "event"], js_name = listen)]
    async fn listen(name: &str, handler: &Closure<dyn FnMut(JsValue)>) -> Result<JsValue, JsValue>;
}

/// The host reports a failure as text that is meant for people.
pub type Answer<T> = std::result::Result<T, String>;
pub type Pending = Pin<Box<dyn Future<Output = Answer<()>>>>;

/// Every argument that some command takes. The host ignores the absent ones.
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Arguments {
    #[serde(skip_serializing_if = "Option::is_none")]
    lane: Option<Lane>,
    #[serde(skip_serializing_if = "Option::is_none")]
    account_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    folder_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    limit: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    label_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    attachment_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    query: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    filters: Option<SearchFilters>,
    #[serde(skip_serializing_if = "Option::is_none")]
    changes: Option<FlagChanges>,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<ComposedMessage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    send_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    op: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    until: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    password: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    user: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    provider: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    input: Option<ManualAccount>,
    #[serde(skip_serializing_if = "Option::is_none")]
    online: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    images: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    signature: Option<Signature>,
    #[serde(skip_serializing_if = "Option::is_none")]
    template: Option<Template>,
    #[serde(skip_serializing_if = "Option::is_none")]
    contact: Option<Contact>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rule: Option<Rule>,
    #[serde(skip_serializing_if = "Option::is_none")]
    settings: Option<Settings>,
    #[serde(skip_serializing_if = "Option::is_none")]
    assistant: Option<Assistant>,
    #[serde(skip_serializing_if = "Option::is_none")]
    agent: Option<Agent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    on: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    permission: Option<Permission>,
    #[serde(skip_serializing_if = "Option::is_none")]
    task: Option<AssistantTask>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ids: Option<Vec<i64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    from: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    to: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    start: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    answer: Option<Rsvp>,
    #[serde(skip_serializing_if = "Option::is_none")]
    event: Option<CalendarEvent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    before: Option<CalendarEvent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    app: Option<WebApp>,
    #[serde(skip_serializing_if = "Option::is_none")]
    app_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    file_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    link: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    later: Option<bool>,
}

async fn call<T: DeserializeOwned>(command: &str, arguments: Arguments) -> Answer<T> {
    let unreadable = |error: serde_wasm_bindgen::Error| format!("{command}: {error}");
    let serializer = serde_wasm_bindgen::Serializer::json_compatible();
    let arguments = arguments.serialize(&serializer).map_err(unreadable)?;
    let answer = invoke(command, arguments).await.map_err(|error| {
        let text = error.as_string();
        text.unwrap_or_else(|| format!("{error:?}"))
    })?;
    serde_wasm_bindgen::from_value(answer).map_err(unreadable)
}

/// Run `handler` for every event, for as long as the window lives.
pub fn on<T: DeserializeOwned>(name: &'static str, handler: impl Fn(T) + 'static) {
    let closure = Closure::<dyn FnMut(JsValue)>::new(move |event: JsValue| {
        let payload = js_sys::Reflect::get(&event, &"payload".into()).unwrap_or_default();
        match serde_wasm_bindgen::from_value(payload) {
            Ok(payload) => handler(payload),
            Err(error) => leptos::logging::error!("{name}: {error}"),
        }
    });
    leptos::task::spawn_local(async move {
        if let Err(error) = listen(name, &closure).await {
            leptos::logging::error!("{name}: {error:?}");
        }
        closure.forget();
    });
}

/// What the message list shows.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Scope {
    /// The inbox of one account, or of all.
    Inbox(Option<i64>),
    Lane(Lane),
    Folder(i64),
    Label(i64),
    /// Messages that are not delivered. They are not mail yet, so they have their own list.
    Outbox,
    /// Events, in place of a list of mail.
    Calendar,
}

/// The first `limit` rows.
pub async fn messages(scope: Scope, limit: usize) -> Answer<Vec<InboxRow>> {
    let none = Arguments {
        limit: Some(limit),
        ..Arguments::default()
    };
    match scope {
        Scope::Inbox(account_id) => {
            let lane = Some(Lane::Inbox);
            let arguments = Arguments {
                lane,
                account_id,
                ..none
            };
            call("list_lane", arguments).await
        }
        Scope::Lane(lane) => {
            let lane = Some(lane);
            call("list_lane", Arguments { lane, ..none }).await
        }
        Scope::Folder(id) => {
            let folder_id = Some(id);
            call("list_folder", Arguments { folder_id, ..none }).await
        }
        Scope::Label(id) => {
            let label_id = Some(id);
            call("list_label", Arguments { label_id, ..none }).await
        }
        Scope::Outbox | Scope::Calendar => Ok(Vec::new()),
    }
}

fn looking_for(query: String, filters: SearchFilters) -> Arguments {
    Arguments {
        query: Some(query),
        filters: Some(filters),
        ..Arguments::default()
    }
}

pub async fn search(query: String, filters: SearchFilters) -> Answer<Vec<InboxRow>> {
    call("search", looking_for(query, filters)).await
}

pub async fn search_files(
    query: String,
    filters: SearchFilters,
) -> Answer<Vec<AttachmentSearchHit>> {
    call("search_attachments", looking_for(query, filters)).await
}

pub async fn accounts() -> Answer<Vec<MailAccount>> {
    call("list_accounts", Arguments::default()).await
}

pub async fn lane_counts() -> Answer<BTreeMap<Lane, i64>> {
    call("lane_counts", Arguments::default()).await
}

fn about(message: i64) -> Arguments {
    Arguments {
        message_id: Some(message),
        ..Arguments::default()
    }
}

/// The conversation of a message, newest first.
pub async fn thread(message: i64) -> Answer<Vec<InboxRow>> {
    call("thread", about(message)).await
}

/// The body. Asking for it marks the message as read.
pub async fn body(message: i64) -> Answer<MessageBody> {
    call("message_body", about(message)).await
}

pub async fn set_flags(message: i64, changes: FlagChanges) -> Answer<()> {
    let changes = Some(changes);
    call(
        "set_flags",
        Arguments {
            changes,
            ..about(message)
        },
    )
    .await
}

/// `target` is `archive` or `trash`. The answer is the folder the message came from, which
/// [`undo_move`] needs; `None` when it cannot come back.
pub async fn move_to(message: i64, target: &'static str) -> Answer<Option<i64>> {
    let target = Some(target);
    call(
        "move_message",
        Arguments {
            target,
            ..about(message)
        },
    )
    .await
}

pub async fn move_to_folder(message: i64, folder: i64) -> Answer<Option<i64>> {
    let folder_id = Some(folder);
    call(
        "move_to_folder",
        Arguments {
            folder_id,
            ..about(message)
        },
    )
    .await
}

/// Take a move back, for as long as the server has not heard of it.
pub async fn undo_move(message: i64, from: i64) -> Answer<()> {
    let folder_id = Some(from);
    call(
        "undo_move",
        Arguments {
            folder_id,
            ..about(message)
        },
    )
    .await
}

/// Hide a message until a moment, or show it again now.
pub async fn snooze(message: i64, until: Option<i64>) -> Answer<()> {
    call(
        "snooze",
        Arguments {
            until,
            ..about(message)
        },
    )
    .await
}

/// Remind about a message of one's own if nobody replies until a moment, or not any more.
pub async fn remind_about(message: i64, until: Option<i64>) -> Answer<()> {
    call(
        "remind_about",
        Arguments {
            until,
            ..about(message)
        },
    )
    .await
}

pub async fn set_label(message: i64, name: String, on: bool) -> Answer<()> {
    let arguments = Arguments {
        name: Some(name),
        op: Some(if on { "add" } else { "remove" }),
        ..about(message)
    };
    call("set_label", arguments).await
}

pub async fn create_folder(account: i64, name: String) -> Answer<()> {
    let arguments = Arguments {
        account_id: Some(account),
        name: Some(name),
        ..Arguments::default()
    };
    call("create_folder", arguments).await
}

pub async fn rename_folder(folder: i64, name: String) -> Answer<()> {
    let arguments = Arguments {
        folder_id: Some(folder),
        name: Some(name),
        ..Arguments::default()
    };
    call("rename_folder", arguments).await
}

/// Delete a folder with its mail.
pub async fn delete_folder(folder: i64) -> Answer<()> {
    let arguments = Arguments {
        folder_id: Some(folder),
        ..Arguments::default()
    };
    call("delete_folder", arguments).await
}

fn file(attachment: i64) -> Arguments {
    Arguments {
        attachment_id: Some(attachment),
        ..Arguments::default()
    }
}

pub async fn download(attachment: i64) -> Answer<serde::de::IgnoredAny> {
    call("download_attachment", file(attachment)).await
}

/// `None` when the file cannot be had now, or is too large to show.
pub async fn preview(attachment: i64) -> Answer<Option<AttachmentPreview>> {
    call("attachment_bytes", file(attachment)).await
}

pub async fn export(message: i64) -> Answer<serde::de::IgnoredAny> {
    call("export_message", about(message)).await
}

pub async fn contacts() -> Answer<Vec<Contact>> {
    call("list_contacts", Arguments::default()).await
}

pub async fn save_contact(contact: Contact) -> Answer<()> {
    let arguments = Arguments {
        contact: Some(contact),
        ..Arguments::default()
    };
    call("save_contact", arguments).await
}

pub async fn delete_contact(id: i64) -> Answer<()> {
    let arguments = Arguments {
        id: Some(id),
        ..Arguments::default()
    };
    call("delete_contact", arguments).await
}

/// `None` when the person closed the dialog. The other files answer the same way.
pub async fn import_files(account: i64) -> Answer<Option<Imported>> {
    let arguments = Arguments {
        account_id: Some(account),
        ..Arguments::default()
    };
    call("import_files", arguments).await
}

pub async fn export_contacts() -> Answer<serde::de::IgnoredAny> {
    call("export_contacts", Arguments::default()).await
}

/// The new folder.
pub async fn back_up() -> Answer<Option<String>> {
    call("back_up", Arguments::default()).await
}

/// `true` when the app is about to start again.
pub async fn restore() -> Answer<bool> {
    call("restore", Arguments::default()).await
}

pub async fn events(from: i64, to: i64) -> Answer<Vec<CalendarEvent>> {
    let arguments = Arguments {
        from: Some(from),
        to: Some(to),
        ..Arguments::default()
    };
    call("list_events", arguments).await
}

/// Nothing, while there is no access.
pub async fn online_events(account: i64, from: i64, to: i64) -> Answer<Option<Vec<CalendarEvent>>> {
    let arguments = Arguments {
        account_id: Some(account),
        from: Some(from),
        to: Some(to),
        ..Arguments::default()
    };
    call("online_events", arguments).await
}

pub async fn calendar_servers() -> Answer<Vec<CalendarServer>> {
    call("calendar_servers", Arguments::default()).await
}

pub async fn add_calendar_server(address: String, user: String, password: String) -> Answer<()> {
    let arguments = Arguments {
        address: Some(address),
        user: Some(user),
        password: Some(password),
        ..Arguments::default()
    };
    call("add_calendar_server", arguments).await
}

pub async fn remove_calendar_server(id: i64) -> Answer<()> {
    let arguments = Arguments {
        id: Some(id),
        ..Arguments::default()
    };
    call("remove_calendar_server", arguments).await
}

pub async fn server_events(id: i64, from: i64, to: i64) -> Answer<Vec<CalendarEvent>> {
    let arguments = Arguments {
        id: Some(id),
        from: Some(from),
        to: Some(to),
        ..Arguments::default()
    };
    call("server_events", arguments).await
}

pub async fn allow_calendar_changes(account: i64) -> Answer<bool> {
    call("allow_calendar_changes", of_account(account)).await
}

/// Put a new event into the online calendar of its account, once for each `name`. False, while
/// that is not allowed.
pub async fn create_online_event(event: CalendarEvent, name: String) -> Answer<bool> {
    let arguments = Arguments {
        event: Some(event),
        name: Some(name),
        ..Arguments::default()
    };
    call("create_online_event", arguments).await
}

/// Change an event in the online calendar of its account, if it still is as `before`. False, while
/// that is not allowed.
pub async fn change_online_event(before: CalendarEvent, event: CalendarEvent) -> Answer<bool> {
    let arguments = Arguments {
        before: Some(before),
        event: Some(event),
        ..Arguments::default()
    };
    call("change_online_event", arguments).await
}

/// The same for a calendar on a server.
pub async fn create_server_event(
    server: i64,
    calendar: String,
    event: CalendarEvent,
    name: String,
) -> Answer<()> {
    let arguments = Arguments {
        id: Some(server),
        link: Some(calendar),
        event: Some(event),
        name: Some(name),
        ..Arguments::default()
    };
    call("create_server_event", arguments).await
}

pub async fn open_event(link: String) -> Answer<()> {
    let arguments = Arguments {
        link: Some(link),
        ..Arguments::default()
    };
    call("open_event", arguments).await
}

pub async fn save_event(event: CalendarEvent) -> Answer<()> {
    let arguments = Arguments {
        event: Some(event),
        ..Arguments::default()
    };
    call("save_event", arguments).await
}

pub async fn delete_event(id: i64) -> Answer<()> {
    let arguments = Arguments {
        id: Some(id),
        ..Arguments::default()
    };
    call("delete_event", arguments).await
}

pub async fn answer_event(id: i64, start: i64, answer: Rsvp) -> Answer<()> {
    let arguments = Arguments {
        id: Some(id),
        start: Some(start),
        answer: Some(answer),
        ..Arguments::default()
    };
    call("answer_event", arguments).await
}

/// The invitation in an attached file, when it has one.
pub async fn invitation(attachment: i64) -> Answer<Option<Invitation>> {
    let arguments = Arguments {
        attachment_id: Some(attachment),
        ..Arguments::default()
    };
    call("invitation", arguments).await
}

/// Put the event of an invitation into the calendar and send the answer, when there is one.
pub async fn take_invitation(attachment: i64, answer: Option<Rsvp>) -> Answer<()> {
    let arguments = Arguments {
        attachment_id: Some(attachment),
        answer,
        ..Arguments::default()
    };
    call("take_invitation", arguments).await
}

/// What a person has chosen, and whether there is a tray.
pub async fn known_update() -> Answer<AppUpdate> {
    call("known_update", Arguments::default()).await
}

pub async fn check_update() -> Answer<()> {
    call("check_update", Arguments::default()).await
}

pub async fn download_update() -> Answer<()> {
    call("download_update", Arguments::default()).await
}

/// `later`: put the notice away too, until the next check.
pub async fn stop_update(later: bool) -> Answer<()> {
    let arguments = Arguments {
        later: Some(later),
        ..Arguments::default()
    };
    call("stop_update", arguments).await
}

/// False when the app cannot restart now.
pub async fn install_update() -> Answer<bool> {
    call("install_update", Arguments::default()).await
}

/// The page about the newer version, in the browser.
pub async fn open_release() -> Answer<()> {
    call("open_release", Arguments::default()).await
}

pub async fn settings() -> Answer<(Settings, bool)> {
    call("settings", Arguments::default()).await
}

pub async fn save_settings(settings: Settings) -> Answer<()> {
    let arguments = Arguments {
        settings: Some(settings),
        ..Arguments::default()
    };
    call("save_settings", arguments).await
}

/// Whether agents are let in, all of them, and whether there is something in their log.
pub async fn agents() -> Answer<(bool, Vec<Agent>, bool)> {
    call("agents", Arguments::default()).await
}

pub async fn allow_agents(on: bool) -> Answer<()> {
    let arguments = Arguments {
        on: Some(on),
        ..Arguments::default()
    };
    call("allow_agents", arguments).await
}

/// A key for a new agent, and what to paste into its settings.
pub async fn new_agent_key() -> Answer<(String, String)> {
    call("new_agent_key", Arguments::default()).await
}

/// Only a new agent has a key here.
pub async fn save_agent(agent: Agent, key: Option<String>) -> Answer<()> {
    let arguments = Arguments {
        agent: Some(agent),
        key,
        ..Arguments::default()
    };
    call("save_agent", arguments).await
}

pub async fn remove_agent(id: i64) -> Answer<()> {
    let arguments = Arguments {
        id: Some(id),
        ..Arguments::default()
    };
    call("remove_agent", arguments).await
}

/// What agents did, the newest first.
pub async fn agent_log() -> Answer<Vec<LogEntry>> {
    call("agent_log", Arguments::default()).await
}

/// Take back what one line of the log says.
pub async fn undo_agent(id: i64) -> Answer<()> {
    let arguments = Arguments {
        id: Some(id),
        ..Arguments::default()
    };
    call("undo_agent", arguments).await
}

/// What agents want to send now.
pub async fn agent_questions() -> Answer<Vec<Question>> {
    call("agent_questions", Arguments::default()).await
}

pub async fn answer_agent(id: i64, permission: Permission) -> Answer<()> {
    let arguments = Arguments {
        id: Some(id),
        permission: Some(permission),
        ..Arguments::default()
    };
    call("answer_agent", arguments).await
}

/// Put text on the clipboard. `false` when the web view does not allow it.
pub async fn copy(text: &str) -> bool {
    let clipboard = leptos::prelude::window().navigator().clipboard();
    // It is missing where the web view does not trust the page.
    if AsRef::<JsValue>::as_ref(&clipboard).is_undefined() {
        return false;
    }
    let copy = clipboard.write_text(text);
    wasm_bindgen_futures::JsFuture::from(copy).await.is_ok()
}

/// With it, whether there is a key.
pub async fn assistant() -> Answer<(Assistant, bool)> {
    call("assistant", Arguments::default()).await
}

pub async fn save_assistant(assistant: Assistant) -> Answer<(Assistant, bool)> {
    let arguments = Arguments {
        assistant: Some(assistant),
        ..Arguments::default()
    };
    call("save_assistant", arguments).await
}

pub async fn assistant_agents() -> Answer<Vec<FoundAgent>> {
    call("assistant_agents", Arguments::default()).await
}

pub async fn assistant_models() -> Answer<Vec<String>> {
    call("assistant_models", Arguments::default()).await
}

/// The key is kept only if the provider takes it.
pub async fn save_assistant_key(key: String) -> Answer<Vec<String>> {
    let arguments = Arguments {
        password: Some(key),
        ..Arguments::default()
    };
    call("save_assistant_key", arguments).await
}

pub async fn remove_assistant_key() -> Answer<()> {
    call("remove_assistant_key", Arguments::default()).await
}

/// The whole text. Its pieces come before as events with this `id`.
pub async fn assistant_write(id: u32, message: i64, task: AssistantTask) -> Answer<String> {
    let arguments = Arguments {
        id: Some(id.into()),
        message_id: Some(message),
        task: Some(task),
        ..Arguments::default()
    };
    call("assistant_write", arguments).await
}

pub async fn stop_assistant(id: u32) -> Answer<()> {
    let arguments = Arguments {
        id: Some(id.into()),
        ..Arguments::default()
    };
    call("stop_assistant", arguments).await
}

pub async fn rules() -> Answer<Vec<Rule>> {
    call("list_rules", Arguments::default()).await
}

pub async fn save_rule(rule: Rule) -> Answer<()> {
    let arguments = Arguments {
        rule: Some(rule),
        ..Arguments::default()
    };
    call("save_rule", arguments).await
}

pub async fn order_rules(ids: Vec<i64>) -> Answer<()> {
    let arguments = Arguments {
        ids: Some(ids),
        ..Arguments::default()
    };
    call("order_rules", arguments).await
}

pub async fn delete_rule(id: i64) -> Answer<()> {
    let arguments = Arguments {
        id: Some(id),
        ..Arguments::default()
    };
    call("delete_rule", arguments).await
}

pub async fn run_rules() -> Answer<RuleRun> {
    call("run_rules", Arguments::default()).await
}

pub async fn cancel_sync(account: i64) -> Answer<()> {
    let arguments = Arguments {
        account_id: Some(account),
        ..Arguments::default()
    };
    // A pass that has ended meanwhile is fine too.
    call::<IgnoredAny>("cancel_sync", arguments).await.map(drop)
}

pub async fn apps() -> Answer<Vec<WebApp>> {
    call("list_apps", Arguments::default()).await
}

pub async fn save_app(app: WebApp) -> Answer<()> {
    let arguments = Arguments {
        app: Some(app),
        ..Arguments::default()
    };
    call("save_app", arguments).await
}

pub async fn delete_app(id: String) -> Answer<()> {
    let arguments = Arguments {
        app_id: Some(id),
        ..Arguments::default()
    };
    call("delete_app", arguments).await
}

pub async fn open_app(id: String) -> Answer<()> {
    let arguments = Arguments {
        app_id: Some(id),
        ..Arguments::default()
    };
    call("open_app", arguments).await
}

pub async fn signatures() -> Answer<Vec<Signature>> {
    call("list_signatures", Arguments::default()).await
}

pub async fn save_signature(signature: Signature) -> Answer<()> {
    let arguments = Arguments {
        signature: Some(signature),
        ..Arguments::default()
    };
    call("save_signature", arguments).await
}

pub async fn delete_signature(id: i64) -> Answer<()> {
    let arguments = Arguments {
        id: Some(id),
        ..Arguments::default()
    };
    call("delete_signature", arguments).await
}

pub async fn templates() -> Answer<Vec<Template>> {
    call("list_templates", Arguments::default()).await
}

pub async fn save_template(template: Template) -> Answer<()> {
    let arguments = Arguments {
        template: Some(template),
        ..Arguments::default()
    };
    call("save_template", arguments).await
}

pub async fn delete_template(id: i64) -> Answer<()> {
    let arguments = Arguments {
        id: Some(id),
        ..Arguments::default()
    };
    call("delete_template", arguments).await
}

/// Show a message in a window of its own.
pub async fn open_message(message: i64) -> Answer<()> {
    call("open_message", about(message)).await
}

pub async fn close_window() -> Answer<()> {
    call("close_window", Arguments::default()).await
}

/// Print a message, with its remote images or without them.
pub async fn print(message: i64, images: bool) -> Answer<()> {
    let images = Some(images);
    call(
        "print_message",
        Arguments {
            images,
            ..about(message)
        },
    )
    .await
}

/// The message this window is for. The main window has none.
pub fn lone_message() -> Option<i64> {
    let message = js_sys::Reflect::get(&leptos::prelude::window(), &"__NUVORA_MESSAGE__".into());
    message.ok()?.as_f64().map(|id| id as i64)
}

/// `None` when the message is gone.
pub async fn reply_context(message: i64) -> Answer<Option<ReplyContext>> {
    call("reply_context", about(message)).await
}

/// The files of a stored message, to attach them to the one that is being written.
pub async fn message_files(message: i64) -> Answer<Vec<PickedFile>> {
    call("message_files", about(message)).await
}

pub async fn delete_draft(message: i64) -> Answer<()> {
    call("delete_draft", about(message)).await
}

pub async fn pick_attachments() -> Answer<Vec<PickedFile>> {
    call("pick_attachments", Arguments::default()).await
}

/// Ask in the browser for access to the Drive of an account. False when the person refuses.
pub async fn connect_drive(account: i64) -> Answer<bool> {
    call("connect_drive", of_account(account)).await
}

/// The same for its calendar.
pub async fn connect_calendar(account: i64) -> Answer<bool> {
    call("connect_calendar", of_account(account)).await
}

pub async fn connect_contacts(account: i64) -> Answer<bool> {
    call("connect_contacts", of_account(account)).await
}

/// False, while there is no access.
pub async fn refresh_contacts(account: i64) -> Answer<bool> {
    call("refresh_contacts", of_account(account)).await
}

pub async fn disconnect_contacts(account: i64) -> Answer<()> {
    call("disconnect_contacts", of_account(account)).await
}

fn of_account(account: i64) -> Arguments {
    Arguments {
        account_id: Some(account),
        ..Arguments::default()
    }
}

/// Nothing, while there is no access.
pub async fn drive_files(account: i64, query: String) -> Answer<Option<Vec<DriveFile>>> {
    let arguments = Arguments {
        account_id: Some(account),
        query: Some(query),
        ..Arguments::default()
    };
    call("drive_files", arguments).await
}

pub async fn attach_drive_file(account: i64, file: String) -> Answer<Option<PickedFile>> {
    let arguments = Arguments {
        account_id: Some(account),
        file_id: Some(file),
        ..Arguments::default()
    };
    call("attach_drive_file", arguments).await
}

/// How the host answers when something may fail for a reason that a person can fix.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Verdict {
    pub ok: bool,
    pub code: Option<String>,
    /// Why it did not work.
    pub message: Option<String>,
    pub id: Option<i64>,
    pub email: Option<String>,
}

async fn attempt(command: &str, arguments: Arguments) -> Answer<Verdict> {
    let verdict: Verdict = call(command, arguments).await?;
    match verdict.ok || verdict.code.as_deref() == Some("CANCELLED") {
        true => Ok(verdict),
        false => Err(verdict.message.unwrap_or_else(|| "It did not work.".into())),
    }
}

pub async fn save_draft(account: i64, message: ComposedMessage) -> Answer<()> {
    let arguments = Arguments {
        account_id: Some(account),
        message: Some(message),
        ..Arguments::default()
    };
    attempt("save_draft", arguments).await.map(|_| ())
}

/// Send at `at`. The answer is the place in the queue.
pub async fn schedule(account: i64, message: ComposedMessage, at: i64) -> Answer<i64> {
    let arguments = Arguments {
        account_id: Some(account),
        message: Some(message),
        send_at: Some(at),
        ..Arguments::default()
    };
    let queued = attempt("schedule_send", arguments).await?;
    queued
        .id
        .ok_or_else(|| "The message was not queued.".into())
}

pub async fn unsent() -> Answer<Vec<UnsentSend>> {
    call("list_unsent", Arguments::default()).await
}

/// Send again what did not go out.
pub async fn retry_send(id: i64) -> Answer<()> {
    let id = Some(id);
    call(
        "retry_send",
        Arguments {
            id,
            ..Arguments::default()
        },
    )
    .await
}

/// `None` when it is already on its way.
pub async fn take_back(id: i64) -> Answer<Option<UnsentSend>> {
    let id = Some(id);
    call(
        "cancel_scheduled",
        Arguments {
            id,
            ..Arguments::default()
        },
    )
    .await
}

pub async fn autoconfig(email: &str) -> Answer<Autoconfig> {
    let arguments = Arguments {
        email: Some(email.into()),
        ..Arguments::default()
    };
    call("autoconfig", arguments).await
}

/// What each server said.
#[derive(Clone, Debug, Deserialize)]
pub struct ConnectionTest {
    pub imap: Verdict,
    pub smtp: Verdict,
}

fn with(input: ManualAccount) -> Arguments {
    Arguments {
        input: Some(input),
        ..Arguments::default()
    }
}

pub async fn test_connection(input: ManualAccount) -> Answer<ConnectionTest> {
    call("test_connection", with(input)).await
}

pub async fn add_account(input: ManualAccount) -> Answer<()> {
    attempt("add_account", with(input)).await.map(|_| ())
}

/// Sign in through the browser. The answer is the address, or `None` when the person backed out.
pub async fn connect_provider(provider: &'static str) -> Answer<Option<String>> {
    let arguments = Arguments {
        provider: Some(provider),
        ..Arguments::default()
    };
    let verdict = attempt("connect_provider", arguments).await?;
    Ok(verdict.email)
}

pub async fn change_password(account: i64, password: String) -> Answer<()> {
    let arguments = Arguments {
        account_id: Some(account),
        password: Some(password),
        ..Arguments::default()
    };
    call("change_password", arguments).await
}

pub async fn remove_account(account: i64) -> Answer<()> {
    let arguments = Arguments {
        account_id: Some(account),
        ..Arguments::default()
    };
    call("remove_account", arguments).await
}

/// The network came back or went away.
pub async fn network_changed(online: bool) -> Answer<serde::de::IgnoredAny> {
    let arguments = Arguments {
        online: Some(online),
        ..Arguments::default()
    };
    call("network_changed", arguments).await
}
