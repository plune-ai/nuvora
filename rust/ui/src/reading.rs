//! A conversation, newest message first. One message is open at a time, at first the chosen one.

use crate::{
    app::{Mail, soon},
    compose::QuickReply,
    draft::Reply,
    format::{self, Local},
    host,
    icons::{Glyph, Icon, IconButton},
    invite::{InviteCard, calendar_file},
    list::Chips,
    privacy,
    select::{Action, Choice, Menu, Reminder, SnoozeBar},
    speed::{self, SpeedReader, Word},
    theme::Dark,
    writing::Summary,
};
use leptos::{html, prelude::*, task::spawn_local};
use nuvora_core::{
    Address,
    view::{AttachmentMeta, InboxRow, MessageBody, SendState, UnsentSend},
};

#[component]
pub fn Conversation(mail: Mail, message: i64) -> impl IntoView {
    mail.expanded.set(Some(message));
    let thread = LocalResource::new(move || host::thread(message));
    let close = move |_| mail.open.set(None);
    let picking = RwSignal::new(false);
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
            let account = messages.first().map(|first| first.account_id);
            let newest = messages.first().map(|first| first.id);
            let messages = messages
                .into_iter()
                .map(|row| view! { <Entry mail newest=newest == Some(row.id) chosen=message == row.id row /> })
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
                        {account.map(|account| view! {
                            <Filing mail message account picking />
                        })}
                    </header>
                    <Show when=move || picking.get()>
                        <SnoozeBar
                            mail
                            ids=vec![message]
                            leave=move |()| picking.set(false)
                        />
                    </Show>
                    <div class="thread-view__messages">{messages}</div>
                </section>
            }
            .into_any()
        }
    }
}

/// Where the open message goes, whatever is selected in the list.
#[component]
fn Filing(mail: Mail, message: i64, account: i64, picking: RwSignal<bool>) -> impl IntoView {
    view! {
        <div class="thread-view__filing">
            <IconButton
                tip="Archive"
                icon=Icon::Inbox
                class="icon-btn icon-btn--outline"
                on:click=move |_| mail.apply(Action::Move("archive"), vec![message])
            />
            <IconButton
                tip="Move to folder"
                icon=Icon::Folder
                class="icon-btn icon-btn--outline"
                attr:aria-haspopup="menu"
                on:click=move |event| {
                    mail.menu.set(Menu::below(&event, mail.move_choices(account, vec![message])));
                }
            />
            <IconButton
                tip="Snooze"
                icon=Icon::Clock
                class="icon-btn icon-btn--outline"
                attr:aria-haspopup="menu"
                on:click=move |event| {
                    let choices =
                        mail.snooze_choices("", vec![message], move || picking.set(true));
                    mail.menu.set(Menu::below(&event, choices));
                }
            />
            <IconButton
                tip="Delete"
                icon=Icon::Trash
                class="icon-btn icon-btn--outline icon-btn--danger"
                on:click=move |_| mail.apply(Action::Move("trash"), vec![message])
            />
        </div>
    }
}

#[component]
fn Entry(
    mail: Mail,
    row: InboxRow,
    /// Nobody has replied to it.
    newest: bool,
    /// The list has it, and the conversation was opened for it.
    chosen: bool,
) -> impl IntoView {
    let id = row.id;
    let open = mail.expanded;
    let remind_at = RwSignal::new(row.remind_at);
    // Only for a message of one's own that is the last word, or was when the reminder was set.
    let follow = (row.to.is_some() && (newest || row.remind_at.is_some())).then_some(FollowUp {
        at: remind_at,
        sent: row.date,
    });
    let answered = row.thread_id.filter(|_| newest);
    let expanded = Memo::new(move |_| open.get() == Some(id));
    let date = row.date.map(Local::at);
    let time = move || {
        let now = Local::at(mail.now.get());
        date.map(|date| match expanded.get() {
            true => format::day_and_time(date, now),
            false => format::message_time(date, now),
        })
    };
    // They come with the text.
    let to = RwSignal::new(Vec::<Address>::new());
    // The newer messages stand above it and may fill the window.
    let article = NodeRef::<html::Article>::new();
    Effect::new(move |_| {
        to.track();
        if chosen && !newest {
            soon(move || {
                if let Some(article) = article.try_get_untracked().flatten()
                    && let Some(list) = article.parent_element()
                {
                    let top = |element: &web_sys::Element| element.get_bounding_client_rect().top();
                    let below = top(&article) - top(&list);
                    list.set_scroll_top(list.scroll_top() + below as i32);
                }
            });
        }
    });
    let address = row.from_address.clone().unwrap_or_default();
    let people = move || {
        let parts = [address.clone(), to.with(|to| format::recipients(to))];
        let parts = parts.into_iter().filter(|part| !part.is_empty());
        parts.collect::<Vec<_>>().join(" · ")
    };
    let sender = format::sender(&row);
    let face = (
        format::account_colour(row.account_id),
        format::initial(&sender),
    );
    let snippet = row.snippet.clone();
    let collapsed = move || {
        let snippet = snippet.clone().filter(|_| !expanded.get());
        snippet.map(|text| view! { <span class="thread-msg__snippet">{text}</span> })
    };
    let (account, labels) = (row.account_id, RwSignal::new(row.labels.clone()));
    let from = StoredValue::new(row.from_address.clone());
    // The conversation is read once; a change of labels comes by itself.
    Effect::new(move |_| {
        mail.labelled.with(|changed| {
            if let Some(changed) = changed.as_ref().filter(|changed| changed.message_id == id) {
                labels.set(changed.labels.clone());
            }
        });
    });
    let chips = move || {
        // The editor under the head of an open message shows them too.
        let labels = labels.get();
        (!expanded.get() && !labels.is_empty())
            .then(|| view! { <span class="thread-msg__labels"><Chips labels /></span> })
    };
    view! {
        <article class="thread-msg" class=("thread-msg--open", expanded) node_ref=article>
            <button
                type="button"
                class="thread-msg__header"
                aria-expanded=move || expanded.get().to_string()
                on:click=move |_| open.update(|open| *open = (*open != Some(id)).then_some(id))
            >
                <Show when=move || expanded.get()>
                    <span class="msg-row__avatar" style=face.0.clone() aria-hidden="true">
                        {face.1.clone()}
                    </span>
                </Show>
                <span class="thread-msg__who">
                    <span class="thread-msg__sender">{sender}</span>
                    <Show when=move || expanded.get()>
                        <span
                            class="thread-msg__people"
                            title=move || {
                                let to = to.get().into_iter().map(|to| to.address);
                                to.collect::<Vec<_>>().join(", ")
                            }
                        >
                            {people.clone()}
                        </span>
                    </Show>
                </span>
                <span class="thread-msg__time">{time}</span>
                {collapsed}
                {chips}
            </button>
            <Show when=move || expanded.get()>
                <Content mail id date=row.date from=from.get_value() to account labels follow answered />
            </Show>
        </article>
    }
}

/// The labels of a message, for an account that has labels.
#[component]
fn LabelEditor(mail: Mail, id: i64, account: i64, labels: RwSignal<Vec<String>>) -> impl IntoView {
    let known = Memo::new(move |_| {
        mail.accounts.with(|accounts| {
            let account = accounts.iter().flatten().find(|known| known.id == account);
            let labels = account.map(|account| account.labels.iter());
            let names = labels.into_iter().flatten().map(|label| label.name.clone());
            names.collect::<Vec<_>>()
        })
    });
    let set = move |name: String, on| mail.run(host::set_label(id, name, on));
    let chip = move |name: String| {
        let (label, colour, shown) = (
            format!("Remove label {name}"),
            format::label_colour(&name),
            name.clone(),
        );
        view! {
            <span class="label-chip label-chip--editable" style=colour>
                {shown}
                <button
                    type="button"
                    class="label-chip__x"
                    aria-label=label
                    on:click=move |_| set(name.clone(), false)
                >
                    <Glyph icon=Icon::Close size=11 />
                </button>
            </span>
        }
    };
    let choices = move || {
        let names = known.get_untracked().into_iter();
        names
            .map(|name| {
                // The menu can outlive the message.
                let has = move |name: &String| {
                    labels
                        .try_with(|labels| labels.contains(name))
                        .unwrap_or(false)
                };
                let (dot, own) = (format::label_colour(&name), name.clone());
                let on = Signal::derive(move || has(&own));
                Choice::new(name.clone(), move || {
                    set(name.clone(), !on.get_untracked());
                })
                .marked(dot, on)
            })
            .collect::<Vec<_>>()
    };
    let any = Memo::new(move |_| !known.with(Vec::is_empty) || !labels.with(Vec::is_empty));
    view! {
        <Show when=move || any.get()>
            <div class="label-editor">
                <For each=move || labels.get() key=String::clone let:name>
                    {chip(name)}
                </For>
                <Show when=move || !known.with(Vec::is_empty)>
                    <button
                        type="button"
                        class="label-editor__add"
                        aria-haspopup="menu"
                        on:click=move |event| mail.menu.set(Menu::below(&event, choices()))
                    >
                        <Glyph icon=Icon::Tag size=13 />
                        "Label"
                    </button>
                </Show>
            </div>
        </Show>
    }
}

/// The reminder of a message of one's own.
#[derive(Clone, Copy)]
struct FollowUp {
    at: RwSignal<Option<i64>>,
    sent: Option<i64>,
}

impl FollowUp {
    /// The time came, and nobody has replied.
    fn late(self, mail: Mail) -> bool {
        self.at.get().is_some_and(|at| at <= mail.now.get())
    }

    fn set(self, mail: Mail, id: i64, at: Option<i64>) {
        mail.run(async move {
            host::remind_about(id, at).await?;
            // The message may be closed by now.
            self.at.try_set(at);
            Ok(())
        });
    }
}

/// Says that nobody has replied, and what can be done about it.
#[component]
fn Silence(mail: Mail, id: i64, follow: FollowUp) -> impl IntoView {
    let text = move || {
        let now = Local::at(mail.now.get());
        format::silence(follow.sent.map_or(now, Local::at), now)
    };
    view! {
        <Show when=move || follow.late(mail)>
            <div class="silence" role="status">
                <Glyph icon=Icon::Bell size=16 class="silence__mark" />
                <span class="silence__text">{text}</span>
                <button
                    type="button"
                    class="compose__send"
                    on:click=move |_| mail.answer(id, Reply::All, String::new(), None)
                >
                    "Write again"
                </button>
                <Reminder
                    at=Signal::stored(None)
                    choose=move |at| follow.set(mail, id, at)
                    name="Remind me later"
                />
                <button
                    type="button"
                    class="remind"
                    on:click=move |_| follow.set(mail, id, None)
                >
                    "No longer waiting"
                </button>
            </div>
        </Show>
    }
}

/// Says that a scheduled reply stayed, because somebody replied first.
#[component]
fn Held(mail: Mail, account: i64, thread: i64) -> impl IntoView {
    let held = Memo::new(move |_| {
        let here = |send: &&UnsentSend| {
            (send.state, send.account_id, send.thread_id)
                == (SendState::Answered, account, Some(thread))
        };
        mail.unsent.with(|unsent| {
            let held = unsent.iter().filter(here);
            held.map(|send| (send.id, send.error.clone()))
                .collect::<Vec<_>>()
        })
    });
    let bar = move |(id, why): (i64, Option<String>)| {
        let why = why.map_or_else(String::new, |why| format!(": {why}"));
        view! {
            <div class="silence" role="status">
                <Glyph icon=Icon::Bell size=16 class="silence__mark" />
                <span class="silence__text">
                    {format!("Your scheduled reply was not sent{why}")}
                </span>
                <button type="button" class="compose__send" on:click=move |_| mail.take_back(id)>
                    "Edit"
                </button>
                <button
                    type="button"
                    class="remind"
                    on:click=move |_| mail.run(host::retry_send(id))
                >
                    "Send anyway"
                </button>
            </div>
        }
    };
    view! { <For each=move || held.get() key=Clone::clone let:held>{bar(held)}</For> }
}

#[component]
fn Content(
    mail: Mail,
    id: i64,
    date: Option<i64>,
    from: Option<String>,
    to: RwSignal<Vec<Address>>,
    account: i64,
    labels: RwSignal<Vec<String>>,
    follow: Option<FollowUp>,
    /// The conversation, if this message is its newest.
    answered: Option<i64>,
) -> impl IntoView {
    let body = LocalResource::new(move || host::body(id));
    Effect::new(move |_| {
        if let Some(Ok(body)) = body.get() {
            to.set(body.to);
        }
    });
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
            // Printing shows the images that are on screen, and no others.
            let trusted = from.as_deref().is_some_and(privacy::is_trusted);
            let images = RwSignal::new(trusted || privacy::is_shown(id, date));
            let words = speed::words(body.body_text.as_deref().unwrap_or_default());
            let invitation = calendar_file(&body.attachments);
            let files = body.attachments.clone();
            let files = (!files.is_empty()).then(|| {
                let files = files
                    .into_iter()
                    .map(|file| view! { <Attachment file /> })
                    .collect_view();
                view! { <ul class="attach-list attach-list--row">{files}</ul> }
            });
            view! {
                <div class="thread-msg__content">
                    {answered.map(|thread| view! { <Held mail account thread /> })}
                    {follow.map(|follow| view! { <Silence mail id follow /> })}
                    <Actions mail id words images account labels follow />
                    <Frame body date from=from.clone() images />
                    {invitation.map(|file| view! { <InviteCard mail file /> })}
                    {files}
                    {notice.map(|text| view! { <p class="thread-msg__notice">{text}</p> })}
                </div>
            }
            .into_any()
        }
    }
}

#[component]
fn Actions(
    mail: Mail,
    id: i64,
    words: Vec<Word>,
    images: RwSignal<bool>,
    account: i64,
    labels: RwSignal<Vec<String>>,
    follow: Option<FollowUp>,
) -> impl IntoView {
    let (words, speeding) = (StoredValue::new(words), RwSignal::new(false));
    let replying = RwSignal::new(false);
    Effect::new(move |_| {
        if mail.replying.get() == Some(id) {
            mail.replying.set(None);
            replying.set(true);
        }
    });
    view! {
        <div class="thread-msg__actions">
            <IconButton
                tip="Reply"
                icon=Icon::Reply
                attr:aria-expanded=move || replying.get().to_string()
                on:click=move |_| replying.set(true)
            />
            <IconButton
                tip="Reply all"
                icon=Icon::ReplyAll
                on:click=move |_| {
                    mail.answer(id, Reply::All, String::new(), None);
                }
            />
            <IconButton
                tip="Forward"
                icon=Icon::Forward
                on:click=move |_| {
                    mail.answer(id, Reply::Forward, String::new(), None);
                }
            />
            <span class="thread-msg__gap"></span>
            <IconButton
                tip="Export"
                icon=Icon::Export
                on:click=move |_| {
                    mail.run(async move { host::export(id).await.map(|_| ()) });
                }
            />
            <IconButton
                tip="Print"
                icon=Icon::Printer
                on:click=move |_| {
                    mail.run(host::print(id, images.get_untracked()));
                }
            />
            <Show when=|| host::lone_message().is_none()>
                <IconButton
                    tip="Open in window"
                    icon=Icon::Window
                    on:click=move |_| {
                        mail.run(host::open_message(id));
                    }
                />
            </Show>
            <Show when=move || !words.with_value(Vec::is_empty)>
                <IconButton
                    tip="Speed read"
                    icon=Icon::Gauge
                    on:click=move |_| speeding.set(true)
                />
            </Show>
            <span class="thread-msg__chips">
                {follow.map(|follow| view! {
                    <Show when=move || !follow.late(mail)>
                        <Reminder at=follow.at choose=move |at| follow.set(mail, id, at) />
                    </Show>
                })}
                <LabelEditor mail id account labels />
            </span>
        </div>
        <Show when=move || speeding.get()>
            <SpeedReader words=words.get_value() leave=move |()| speeding.set(false) />
        </Show>
        <Show when=move || mail.assistant.get()>
            <Summary mail message=id />
        </Show>
        <Show when=move || replying.get()>
            <QuickReply mail message=id open=replying />
        </Show>
    }
}

/// The message itself, in a frame that can run nothing and reach nothing. A link asks for a new
/// window, and the host opens it in the browser instead.
#[component]
fn Frame(
    body: MessageBody,
    date: Option<i64>,
    from: Option<String>,
    images: RwSignal<bool>,
) -> impl IntoView {
    let id = body.id;
    // A comma would add a second address to the stored list.
    let from = from.filter(|from| !from.trim().is_empty() && !from.contains(','));
    let trusted = RwSignal::new(from.as_deref().is_some_and(privacy::is_trusted));
    let blocked = privacy::blocked(&body.trackers);
    let remote = body
        .body_html
        .as_deref()
        .is_some_and(format::has_remote_images);
    let sender = StoredValue::new(from);
    let designed = format::is_designed(body.body_html.as_deref());
    let dark = use_context::<Dark>();
    let dark = move || !designed && dark.is_some_and(|dark| dark.0.get());
    let document = move || {
        let (html, text) = (body.body_html.as_deref(), body.body_text.as_deref());
        format::message_document(html, text, images.get(), dark())
    };
    view! {
        <div class="msg-body" class=("msg-body--designed", designed)>
            <Show when=move || remote && !images.get()>
                <div class="msg-body__banner">
                    <span>{blocked.clone()}</span>
                    <div class="msg-body__choices">
                        <button
                            type="button"
                            class="msg-body__show"
                            on:click=move |_| {
                                privacy::show(id, date);
                                images.set(true);
                            }
                        >
                            "Show images"
                        </button>
                        {sender.get_value().map(|from| view! {
                            <button
                                type="button"
                                class="msg-body__show msg-body__show--trust"
                                on:click={
                                    let from = from.clone();
                                    move |_| {
                                        privacy::trust(&from, true);
                                        trusted.set(true);
                                        images.set(true);
                                    }
                                }
                            >
                                "Always for " {from.clone()}
                            </button>
                        })}
                    </div>
                </div>
            </Show>
            <Show when=move || remote && trusted.get()>
                <div class="msg-body__banner">
                    <span>"Images from this sender are always shown."</span>
                    <button
                        type="button"
                        class="msg-body__show"
                        on:click=move |_| {
                            if let Some(from) = sender.get_value() {
                                privacy::trust(&from, false);
                            }
                            trusted.set(false);
                            images.set(false);
                        }
                    >
                        "Stop"
                    </button>
                </div>
            </Show>
            <iframe
                class="msg-body__frame"
                title="Message content"
                sandbox="allow-popups"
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
            <Show when=move || busy.get()>
                <span class="attach-list__size" role="status">"Saving…"</span>
            </Show>
            <IconButton tip="Download" icon=Icon::Download label disabled=busy on:click=save />
            {move || error.get().map(|text| view! { <span role="alert">{text}</span> })}
        </li>
    }
}
