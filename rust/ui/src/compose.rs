//! Writing: the composer, the short reply under a message, the undo time after sending and the
//! list of messages that wait for their hour.

use crate::{
    app::Mail,
    draft::{Draft, Reply},
    format::{self, Local},
    host,
    icons::{Glyph, Icon},
};
use leptos::{ev, html, prelude::*, task::spawn_local};
use nuvora_core::view::{PickedFile, ScheduledSend};

/// How long a sent message can be taken back.
const UNDO: i64 = 10_000;
const HOUR: i64 = 3_600_000;

const TEMPLATES: [&str; 4] = [
    "Thanks!",
    "Got it — I’ll take a look.",
    "Sounds good.",
    "Can we discuss this?",
];

/// A message on its way that can still be taken back.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Leaving {
    id: i64,
    until: i64,
    origin: Option<i64>,
}

fn now() -> i64 {
    js_sys::Date::now() as i64
}

impl Mail {
    /// Queue the message. It leaves when the undo time is over, and the queue survives a restart.
    /// The stored draft stays: it is the only other copy until the message is delivered.
    async fn send(self, draft: &Draft) -> host::Answer<()> {
        let account = draft.account.ok_or("Choose an account to send from.")?;
        let until = now() + UNDO;
        let id = host::schedule(account, draft.message(), until).await?;
        self.leaving.set(Some(Leaving {
            id,
            until,
            origin: draft.origin,
        }));
        Ok(())
    }

    /// Take a queued message back and open it for writing.
    fn take_back(self, id: i64, origin: Option<i64>) {
        self.run(async move {
            let send = host::cancel_scheduled(id).await?;
            self.refresh();
            let send = send.ok_or("This message is already on its way.")?;
            self.compose(Draft::from_scheduled(send, origin));
            Ok(())
        });
    }

    /// Open the composer. A message that is being written stays; it is never thrown away here.
    pub fn compose(self, draft: Draft) {
        if self.composing.with_untracked(Option::is_none) {
            self.composing.set(Some(draft));
        } else {
            let why = "Finish the message you are writing first.";
            self.error.set(Some(why.into()));
        }
    }

    pub fn answer(self, message: i64, reply: Reply, text: String) {
        self.run(async move {
            let draft = answered(message, reply).await?;
            self.compose(draft.with_text(&text));
            Ok(())
        });
    }

    pub fn resume(self, message: i64) {
        self.run(async move {
            // First the files: that downloads the text too.
            let files = host::draft_files(message).await?;
            let stored = host::reply_context(message).await?;
            let stored = stored.ok_or("This draft no longer exists.")?;
            self.compose(Draft::resume(message, stored, files));
            Ok(())
        });
    }
}

async fn answered(message: i64, reply: Reply) -> host::Answer<Draft> {
    let original = host::reply_context(message).await?;
    let original = original.ok_or("This message no longer exists.")?;
    let date = original.date.map(format::full_date);
    Ok(Draft::answer(original, reply, date))
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Busy {
    No,
    Saving,
    Sending,
}

/// The browser's own modal dialog: it keeps the focus inside and the mail behind out of reach.
#[component]
pub fn Composer(mail: Mail, draft: Draft) -> impl IntoView {
    let dialog = NodeRef::<html::Dialog>::new();
    let text = NodeRef::<html::Textarea>::new();
    let opened = now();
    let title = match (draft.origin, draft.in_reply_to.is_some()) {
        (Some(_), _) => "Edit draft",
        (None, true) => "Reply",
        (None, false) => "New message",
    };
    // The writing starts where something is missing.
    let addressed = !draft.to.is_empty();
    let first = draft.clone();
    let start = StoredValue::new(draft.clone());
    let draft = RwSignal::new(draft);
    let busy = RwSignal::new(Busy::No);
    let error = RwSignal::new(None::<String>);
    let leaving = RwSignal::new(false);
    let later = RwSignal::new(false);
    let send_at = RwSignal::new(format::local_input(Local::at(opened + HOUR)));
    let still = Memo::new(move |_| busy.get() != Busy::No);

    dialog.on_load(move |dialog| {
        request_animation_frame(move || {
            let _ = dialog.show_modal();
            // The answer goes above the quote.
            if let Some(text) = text.get_untracked() {
                let _ = text.set_selection_range(0, 0);
            }
        });
    });

    let close = move || {
        // Closing gives the focus back to where it was.
        if let Some(dialog) = dialog.get_untracked() {
            dialog.close();
        }
        mail.composing.set(None);
    };
    let leave = move || {
        if busy.get_untracked() != Busy::No {
            return;
        }
        let same = start.with_value(|start| draft.with_untracked(|draft| draft == start));
        if same {
            close();
        } else {
            leaving.set(true);
        }
    };
    // What a person can do with the finished message.
    let finish = move |how: Busy, at: Option<i64>| {
        if busy.get_untracked() != Busy::No {
            return;
        }
        let written = draft.get_untracked();
        let problem = match how {
            Busy::Saving if written.account.is_some() => None,
            Busy::Saving => Some("Choose an account to save the draft in."),
            _ => written.problem(),
        };
        error.set(problem.map(str::to_owned));
        let (None, Some(account)) = (problem, written.account) else {
            return;
        };
        busy.set(how);
        spawn_local(async move {
            let done = match (how, at) {
                (Busy::Saving, _) => host::save_draft(account, written.message()).await,
                (_, Some(at)) => host::schedule(account, written.message(), at)
                    .await
                    .map(|_| ()),
                (_, None) => mail.send(&written).await,
            };
            busy.set(Busy::No);
            match done {
                Ok(()) => {
                    close();
                    if let (Busy::Saving, Some(old)) = (how, written.origin) {
                        mail.run(host::delete_draft(old));
                    }
                    if let Some(at) = at {
                        let when = format::future_time(Local::at(at), Local::at(now()));
                        mail.notice
                            .set(Some(format!("The message will be sent: {when}.")));
                    }
                    mail.refresh();
                }
                Err(why) => error.set(Some(why)),
            }
        });
    };
    let schedule = move |_| match format::from_local_input(&send_at.get_untracked()) {
        Some(at) if at > now() => finish(Busy::Sending, Some(at)),
        _ => error.set(Some("Pick a time in the future.".into())),
    };
    let attach = move |_| {
        spawn_local(async move {
            match host::pick_attachments().await {
                Ok(files) => draft.update(|draft| draft.attach(files)),
                Err(why) => error.set(Some(why)),
            }
        });
    };

    // The list of senders does not change while a message is written.
    let accounts = mail.accounts.get_untracked().unwrap_or_default();
    let senders = accounts
        .into_iter()
        .map(|account| {
            view! {
                <option value=account.id selected=first.account == Some(account.id)>
                    {format::account_name(&account)}
                </option>
            }
        })
        .collect_view();
    let line = move |name, id, value, focus, set: fn(&mut Draft, String)| {
        view! {
            <label class="compose__field">
                <span class="compose__label">{name}</span>
                <input
                    id=id
                    class="compose__input"
                    // The field keeps its own text, so an input method can finish a word.
                    value=value
                    autocomplete="off"
                    autofocus=focus
                    disabled=still
                    on:input:target=move |event| {
                        let value = event.target().value();
                        draft.update(|draft| set(draft, value));
                    }
                />
            </label>
        }
    };
    let files = move || {
        let files = draft.with(|draft| draft.files.clone());
        (!files.is_empty()).then(|| {
            view! {
                <ul class="attach-list compose__attachments">
                    {files
                        .into_iter()
                        .map(|file| view! { <Attached draft file still /> })
                        .collect_view()}
                </ul>
            }
        })
    };
    view! {
        <dialog
            class="compose-overlay"
            aria-label=title
            node_ref=dialog
            on:cancel=move |event: web_sys::Event| {
                event.prevent_default();
                leave();
            }
        >
            <section class="compose">
                <header class="compose__header">
                    <span class="compose__title">{title}</span>
                    <button
                        type="button"
                        class="compose__close"
                        aria-label="Close composer"
                        disabled=still
                        on:click=move |_| leave()
                    >
                        <Glyph icon=Icon::Close size=15 />
                    </button>
                </header>
                <form
                    class="compose__form"
                    on:submit=move |event| {
                        event.prevent_default();
                        finish(Busy::Sending, None);
                    }
                    on:keydown=move |event| {
                        if event.key() == "Enter" && (event.ctrl_key() || event.meta_key()) {
                            event.prevent_default();
                            finish(Busy::Sending, None);
                        }
                    }
                >
                    <label class="compose__field">
                        <span class="compose__label">"From"</span>
                        <select
                            class="compose__input"
                            disabled=still
                            on:change:target=move |event| {
                                let account = event.target().value().parse().ok();
                                draft.update(|draft| draft.account = account);
                            }
                        >
                            {senders}
                        </select>
                    </label>
                    {line("To", "compose-to", first.to, !addressed, |draft, to| draft.to = to)}
                    {line("Cc", "compose-cc", first.cc, false, |draft, cc| draft.cc = cc)}
                    {line("Bcc", "compose-bcc", first.bcc, false, |draft, bcc| draft.bcc = bcc)}
                    <label class="compose__field">
                        <span class="compose__label">"Subject"</span>
                        <input
                            type="text"
                            class="compose__input"
                            value=first.subject
                            disabled=still
                            on:input:target=move |event| {
                                let subject = event.target().value();
                                draft.update(|draft| draft.subject = subject);
                            }
                        />
                    </label>
                    <textarea
                        class="compose__body"
                        aria-label="Message"
                        placeholder="Write your message…"
                        prop:value=first.body
                        autofocus=addressed
                        disabled=still
                        node_ref=text
                        on:input:target=move |event| {
                            let body = event.target().value();
                            draft.update(|draft| draft.body = body);
                        }
                    ></textarea>
                    {files}
                    {first.note.map(|note| view! {
                        <p class="compose__error" role="note">{note}</p>
                    })}
                    {move || error.get().map(|why| view! {
                        <p class="compose__error" role="alert">{why}</p>
                    })}
                    <Show
                        when=move || leaving.get()
                        fallback=move || view! {
                            <footer class="compose__footer">
                                <button
                                    type="button"
                                    class="compose__attach"
                                    disabled=still
                                    on:click=attach
                                >
                                    "Attach…"
                                </button>
                                <Show
                                    when=move || later.get()
                                    fallback=move || view! {
                                        <button
                                            type="button"
                                            class="compose__attach compose__schedule-open"
                                            disabled=still
                                            on:click=move |_| later.set(true)
                                        >
                                            "Send later…"
                                        </button>
                                    }
                                >
                                    <span class="compose__schedule">
                                        <input
                                            type="datetime-local"
                                            aria-label="Send at"
                                            value=send_at.get_untracked()
                                            min=format::local_input(Local::at(opened))
                                            on:input:target=move |event| {
                                                send_at.set(event.target().value());
                                            }
                                        />
                                        <button
                                            type="button"
                                            class="compose__attach compose__schedule-confirm"
                                            disabled=still
                                            on:click=schedule
                                        >
                                            "Schedule"
                                        </button>
                                    </span>
                                </Show>
                                <span class="compose__spacer"></span>
                                <button
                                    type="button"
                                    class="compose__cancel"
                                    disabled=still
                                    on:click=move |_| leave()
                                >
                                    "Cancel"
                                </button>
                                <button
                                    type="button"
                                    class="compose__save-draft"
                                    disabled=still
                                    on:click=move |_| finish(Busy::Saving, None)
                                >
                                    {move || match busy.get() {
                                        Busy::Saving => "Saving…",
                                        _ => "Save draft",
                                    }}
                                </button>
                                <button type="submit" class="compose__send" disabled=still>
                                    {move || match busy.get() {
                                        Busy::Sending => "Sending…",
                                        _ => "Send",
                                    }}
                                </button>
                            </footer>
                        }
                    >
                        <footer class="compose__footer" role="alert">
                            <span>"This message is not saved."</span>
                            <span class="compose__spacer"></span>
                            <button
                                type="button"
                                class="compose__cancel"
                                on:click=move |_| close()
                            >
                                "Discard"
                            </button>
                            <button
                                type="button"
                                class="compose__send"
                                autofocus
                                on:click=move |_| leaving.set(false)
                            >
                                "Keep writing"
                            </button>
                        </footer>
                    </Show>
                </form>
            </section>
        </dialog>
    }
}

#[component]
fn Attached(draft: RwSignal<Draft>, file: PickedFile, still: Memo<bool>) -> impl IntoView {
    let remove = move |_| {
        draft.update(|draft| draft.files.retain(|other| other.path != file.path));
    };
    view! {
        <li class="attach-list__item">
            <span class="attach-list__icon" aria-hidden="true">
                <Glyph icon=Icon::Paperclip size=14 />
            </span>
            <span class="attach-list__name">{file.filename.clone()}</span>
            {file.size.map(|size| view! {
                <span class="attach-list__size">{format::bytes(size)}</span>
            })}
            <button
                type="button"
                class="attach-list__save"
                aria-label=format!("Remove {}", file.filename)
                disabled=still
                on:click=remove
            >
                "Remove"
            </button>
        </li>
    }
}

/// A short answer without leaving the conversation.
#[component]
pub fn QuickReply(
    mail: Mail,
    message: i64,
    /// Whether the box is shown.
    open: RwSignal<bool>,
) -> impl IntoView {
    let field = NodeRef::<html::Textarea>::new();
    let text = RwSignal::new(String::new());
    let busy = RwSignal::new(false);
    let error = RwSignal::new(None::<String>);
    let empty = move || text.with(|text| text.trim().is_empty());
    field.on_load(|field| {
        request_animation_frame(move || {
            let _ = field.focus();
        });
    });
    let send = move || {
        if busy.get_untracked() || text.with_untracked(|text| text.trim().is_empty()) {
            return;
        }
        busy.set(true);
        spawn_local(async move {
            let sent = async {
                let draft = answered(message, Reply::Sender).await?;
                let draft = draft.with_text(&text.get_untracked());
                mail.send(&draft).await
            };
            match sent.await {
                Ok(()) => open.set(false),
                Err(why) => {
                    error.set(Some(why));
                    busy.set(false);
                }
            }
        });
    };
    let set = move |value: String| {
        if let Some(field) = field.get_untracked() {
            field.set_value(&value);
            let _ = field.focus();
        }
        text.set(value);
    };
    let templates = TEMPLATES
        .map(|template| {
            let add = move |_| {
                let written = text.get_untracked();
                set(format!("{} {template}", written.trim_end())
                    .trim_start()
                    .into());
            };
            view! {
                <button
                    type="button"
                    class="inline-reply__template"
                    disabled=busy
                    on:click=add
                >
                    {template}
                </button>
            }
        })
        .collect_view();
    view! {
        <div class="inline-reply">
            <textarea
                class="inline-reply__text"
                rows="3"
                placeholder="Write a quick reply…"
                aria-label="Quick reply"
                disabled=busy
                node_ref=field
                on:input:target=move |event| text.set(event.target().value())
                on:keydown=move |event: ev::KeyboardEvent| {
                    if event.key() == "Enter" && (event.ctrl_key() || event.meta_key()) {
                        event.prevent_default();
                        send();
                    } else if event.key() == "Escape" && empty() {
                        event.stop_propagation();
                        open.set(false);
                    }
                }
            ></textarea>
            {move || error.get().map(|why| view! {
                <p class="compose__error" role="alert">{why}</p>
            })}
            <div class="inline-reply__templates">{templates}</div>
            <div class="inline-reply__actions">
                <button
                    type="button"
                    class="compose__send"
                    disabled=move || busy.get() || empty()
                    on:click=move |_| send()
                >
                    {move || if busy.get() { "Sending…" } else { "Send" }}
                </button>
                <button
                    type="button"
                    class="compose__cancel"
                    disabled=busy
                    on:click=move |_| {
                        mail.answer(message, Reply::Sender, text.get_untracked());
                        open.set(false);
                    }
                >
                    "Open composer"
                </button>
                <button
                    type="button"
                    class="compose__cancel"
                    disabled=busy
                    on:click=move |_| open.set(false)
                >
                    "Cancel"
                </button>
                <span class="inline-reply__hint">"Ctrl+Enter to send"</span>
            </div>
        </div>
    }
}

/// Counts the undo time down.
#[component]
pub fn UndoBar(mail: Mail, sent: Leaving) -> impl IntoView {
    let left = RwSignal::new(sent.until - now());
    let timer = set_interval_with_handle(
        move || {
            left.set(sent.until - now());
            if left.get_untracked() <= 0 {
                mail.leaving.set(None);
            }
        },
        std::time::Duration::from_millis(250),
    );
    on_cleanup(move || {
        if let Ok(timer) = timer {
            timer.clear();
        }
    });
    view! {
        <div class="undo-bar">
            // A timer is not read out at every second.
            <span class="undo-bar__label" role="timer">
                {move || match left.get() {
                    1001.. => format!("Sending in {}s…", (left.get() + 999) / 1000),
                    _ => "Sending…".into(),
                }}
            </span>
            <button
                type="button"
                class="undo-bar__btn"
                on:click=move |_| {
                    mail.leaving.set(None);
                    mail.take_back(sent.id, sent.origin);
                }
            >
                "Undo"
            </button>
        </div>
    }
}

/// Messages that wait for their hour, the soonest first.
#[component]
pub fn ScheduledList(mail: Mail) -> impl IntoView {
    move || {
        let sends = mail.scheduled.get();
        if sends.is_empty() {
            return view! {
                <div class="inbox-state"><span>"Nothing is scheduled."</span></div>
            }
            .into_any();
        }
        let rows = sends
            .into_iter()
            .map(|send| view! { <Waiting mail send /> })
            .collect_view();
        view! { <ul class="scheduled-list">{rows}</ul> }.into_any()
    }
}

#[component]
fn Waiting(mail: Mail, send: ScheduledSend) -> impl IntoView {
    let id = send.id;
    let when = format::future_time(Local::at(send.send_at), Local::at(mail.now.get_untracked()));
    let subject = format::subject(&Some(send.message.subject));
    let from = mail.accounts.with_untracked(|accounts| {
        let mut accounts = accounts.iter().flatten();
        let account = accounts.find(|account| account.id == send.account_id)?;
        Some(format!("from {}", format::account_name(account)))
    });
    let label = format!("Take back “{subject}”");
    view! {
        <li class="scheduled-row">
            <span
                class="msg-row__stripe"
                style=format::account_colour(send.account_id)
                aria-hidden="true"
            ></span>
            <span class="scheduled-row__body">
                <span class="scheduled-row__top">
                    <span class="scheduled-row__to">
                        {format!("To: {}", send.message.to.join(", "))}
                    </span>
                    <span class="scheduled-row__when">
                        <Glyph icon=Icon::Calendar size=12 />
                        {when}
                    </span>
                </span>
                <span class="scheduled-row__subject">{subject}</span>
                {from.map(|from| view! { <span class="scheduled-row__from">{from}</span> })}
            </span>
            <span class="scheduled-row__actions">
                // It opens for writing instead of vanishing: this could be its only copy.
                <button
                    type="button"
                    class="inbox-bulkbar__btn"
                    aria-label=label
                    on:click=move |_| mail.take_back(id, None)
                >
                    "Take back"
                </button>
            </span>
        </li>
    }
}
