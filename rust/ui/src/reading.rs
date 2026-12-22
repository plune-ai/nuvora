//! A conversation, newest message first. One message is open at a time.

use crate::{
    app::Mail,
    compose::QuickReply,
    draft::Reply,
    format::{self, Local},
    host,
    icons::{Glyph, Icon},
    list::Chips,
};
use leptos::{prelude::*, task::spawn_local};
use nuvora_core::view::{AttachmentMeta, InboxRow, MessageBody};

#[component]
pub fn Conversation(mail: Mail, message: i64) -> impl IntoView {
    let thread = LocalResource::new(move || host::thread(message));
    let close = move |_| mail.open.set(None);
    move || match thread.get() {
        None => view! {
            <section class="thread-view thread-view--state" role="status">
                <span class="inbox-state__spinner" aria-hidden="true"></span>
                <span>"Loading conversation…"</span>
            </section>
        }
        .into_any(),
        Some(Err(error)) => view! {
            <section class="thread-view thread-view--state" role="alert">
                <span>"Couldn’t open this conversation."</span>
                <span class="inbox-state__detail">{error}</span>
                <button type="button" class="inbox-state__retry" on:click=close>"Close"</button>
            </section>
        }
        .into_any(),
        Some(Ok(messages)) => {
            let subject = messages.first().and_then(|first| first.subject.clone());
            let count = (messages.len() > 1).then_some(messages.len());
            let open = RwSignal::new(messages.first().map(|first| first.id));
            let messages = messages
                .into_iter()
                .map(|row| view! { <Entry mail row open /> })
                .collect_view();
            view! {
                <section class="thread-view" aria-label="Conversation">
                    <header class="thread-view__header">
                        <button
                            type="button"
                            class="thread-view__back"
                            aria-label="Close conversation"
                            on:click=close
                        >
                            <Glyph icon=Icon::Close size=15 />
                        </button>
                        <h2 class="thread-view__subject">{format::subject(&subject)}</h2>
                        {count.map(|count| view! {
                            <span class="thread-view__count">{count}</span>
                        })}
                    </header>
                    <div class="thread-view__messages">{messages}</div>
                </section>
            }
            .into_any()
        }
    }
}

#[component]
fn Entry(mail: Mail, row: InboxRow, open: RwSignal<Option<i64>>) -> impl IntoView {
    let id = row.id;
    let expanded = Memo::new(move |_| open.get() == Some(id));
    let date = row.date.map(Local::at);
    let time = move || date.map(|date| format::message_time(date, Local::at(mail.now.get())));
    let snippet = row.snippet.clone();
    let collapsed = move || {
        let snippet = snippet.clone().filter(|_| !expanded.get());
        snippet.map(|text| view! { <span class="thread-msg__snippet">{text}</span> })
    };
    let labels = (!row.labels.is_empty()).then(|| {
        let labels = row.labels.clone();
        view! { <span class="thread-msg__labels"><Chips labels /></span> }
    });
    view! {
        <article class="thread-msg" class=("thread-msg--open", expanded)>
            <button
                type="button"
                class="thread-msg__header"
                aria-expanded=move || expanded.get().to_string()
                on:click=move |_| open.update(|open| *open = (*open != Some(id)).then_some(id))
            >
                <span class="thread-msg__sender">{format::sender(&row)}</span>
                <span class="thread-msg__time">{time}</span>
                {collapsed}
                {labels}
            </button>
            <Show when=move || expanded.get()>
                <Content mail id />
            </Show>
        </article>
    }
}

#[component]
fn Content(mail: Mail, id: i64) -> impl IntoView {
    let body = LocalResource::new(move || host::body(id));
    move || match body.get() {
        None => view! {
            <div class="thread-msg__content thread-msg__content--state" role="status">
                <span class="inbox-state__spinner" aria-hidden="true"></span>
                <span>"Loading message…"</span>
            </div>
        }
        .into_any(),
        Some(Err(error)) => view! {
            <div class="thread-msg__content thread-msg__content--state" role="alert">
                <span>"Couldn’t load this message."</span>
                <span class="inbox-state__detail">{error}</span>
            </div>
        }
        .into_any(),
        Some(Ok(body)) => {
            let notice = match &body {
                body if body.body_unavailable => Some("This message has no text."),
                body if !body.fetched => {
                    Some("This message hasn’t been downloaded yet — reconnect to load it.")
                }
                _ => None,
            };
            let files = body.attachments.clone();
            let files = (!files.is_empty()).then(|| {
                let files = files
                    .into_iter()
                    .map(|file| view! { <Attachment file /> })
                    .collect_view();
                view! { <ul class="attach-list">{files}</ul> }
            });
            view! {
                <div class="thread-msg__content">
                    <Actions mail id />
                    <Frame body />
                    {files}
                    {notice.map(|text| view! { <p class="thread-msg__notice">{text}</p> })}
                </div>
            }
            .into_any()
        }
    }
}

#[component]
fn Actions(mail: Mail, id: i64) -> impl IntoView {
    let replying = RwSignal::new(false);
    let action = move |name: &'static str, run: fn(Mail, i64)| {
        view! {
            <button type="button" class="thread-msg__action" on:click=move |_| run(mail, id)>
                {name}
            </button>
        }
    };
    view! {
        <div class="thread-msg__actions">
            <button
                type="button"
                class="thread-msg__action"
                aria-expanded=move || replying.get().to_string()
                on:click=move |_| replying.set(true)
            >
                "Reply"
            </button>
            {action("Reply all", |mail, id| mail.answer(id, Reply::All, String::new()))}
            {action("Forward", |mail, id| mail.answer(id, Reply::Forward, String::new()))}
            {action("Export", |mail, id| mail.run(async move {
                host::export(id).await.map(|_| ())
            }))}
        </div>
        <Show when=move || replying.get()>
            <QuickReply mail message=id open=replying />
        </Show>
    }
}

/// The message itself, in a frame that can run nothing and reach nothing.
#[component]
fn Frame(body: MessageBody) -> impl IntoView {
    let images = RwSignal::new(false);
    let remote = body
        .body_html
        .as_deref()
        .is_some_and(format::has_remote_images);
    let document = move || {
        let (html, text) = (body.body_html.as_deref(), body.body_text.as_deref());
        format::message_document(html, text, images.get())
    };
    view! {
        <div class="msg-body">
            <Show when=move || remote && !images.get()>
                <div class="msg-body__banner">
                    <span>"Remote images are blocked to protect your privacy."</span>
                    <button
                        type="button"
                        class="msg-body__show"
                        on:click=move |_| images.set(true)
                    >
                        "Show images"
                    </button>
                </div>
            </Show>
            <iframe
                class="msg-body__frame"
                title="Message content"
                sandbox=""
                srcdoc=document
            ></iframe>
        </div>
    }
}

#[component]
fn Attachment(file: AttachmentMeta) -> impl IntoView {
    let busy = RwSignal::new(false);
    let error = RwSignal::new(None::<String>);
    let save = move |_| {
        busy.set(true);
        spawn_local(async move {
            error.set(host::download(file.id).await.err());
            busy.set(false);
        });
    };
    let name = file.filename.filter(|name| !name.is_empty());
    let name = name.unwrap_or_else(|| "attachment".into());
    let label = format!("Download {name}");
    view! {
        <li class="attach-list__item">
            <span class="attach-list__icon" aria-hidden="true">
                <Glyph icon=Icon::Paperclip size=14 />
            </span>
            <span class="attach-list__name">{name}</span>
            {file.size.map(|size| view! {
                <span class="attach-list__size">{format::bytes(size)}</span>
            })}
            <button
                type="button"
                class="attach-list__save"
                aria-label=label
                disabled=busy
                on:click=save
            >
                {move || if busy.get() { "Saving…" } else { "Download" }}
            </button>
            {move || error.get().map(|text| view! { <span role="alert">{text}</span> })}
        </li>
    }
}
