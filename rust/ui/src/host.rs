//! The desktop host: its commands and events.

use nuvora_core::view::{FlagChanges, InboxRow, Lane, MailAccount, MessageBody};
use serde::{Serialize, de::DeserializeOwned};
use std::collections::BTreeMap;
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
    label_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    attachment_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    query: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    changes: Option<FlagChanges>,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<&'static str>,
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
}

pub async fn messages(scope: Scope) -> Answer<Vec<InboxRow>> {
    let none = Arguments::default();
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
    }
}

pub async fn search(query: String) -> Answer<Vec<InboxRow>> {
    let query = Some(query);
    let arguments = Arguments {
        query,
        ..Arguments::default()
    };
    call("search", arguments).await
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

/// `target` is `archive` or `trash`.
pub async fn move_to(message: i64, target: &'static str) -> Answer<()> {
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

pub async fn download(attachment: i64) -> Answer<serde::de::IgnoredAny> {
    let attachment_id = Some(attachment);
    let arguments = Arguments {
        attachment_id,
        ..Arguments::default()
    };
    call("download_attachment", arguments).await
}
