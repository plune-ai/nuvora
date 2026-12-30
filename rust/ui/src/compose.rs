//! Writing: the composer, the short reply under a message, the undo time after sending and the
//! list of messages that are not delivered.

use crate::{
    accounts::Window,
    app::{Mail, soon},
    contacts::Recipients,
    draft::{Draft, Reply, Signed},
    drive::DrivePicker,
    format::{self, Local},
    host,
    icons::{Glyph, Icon, IconButton},
    modal::{Modal, focused, return_focus},
    select::{Choice, ContextMenu, Menu, Reminder},
    settings,
    templates::{insert, point_at},
    writing::{Failure, Writer, joined},
};
use leptos::{ev, html, prelude::*, task::spawn_local};
use nuvora_core::{
    ComposedMessage,
    view::{AssistantTask, PickedFile, SendState, Signature, Template, Tone, UnsentSend},
};

/// How long a sent message can be taken back.
const UNDO: i64 = 10_000;
const HOUR: i64 = 3_600_000;

const TEMPLATES: [&str; 4] = [
    "Thanks!",
    "Got it — I’ll take a look.",
    "Sounds good.",
    "Can we discuss this?",
];

const WITHOUT_FILES: &str = "The files of this message could not be read, so they are not \
                             attached.";

/// A message on its way that can still be taken back.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Leaving {
    id: i64,
    until: i64,
}

/// A short reply that is not sent yet.
#[derive(Clone, Debug, Default)]
pub struct Begun {
    text: String,
    /// What was there before the assistant wrote.
    before: Option<String>,
    remind_at: Option<i64>,
}

fn now() -> i64 {
    js_sys::Date::now() as i64
}

impl Mail {
    fn finished(self, draft: &Draft) -> ComposedMessage {
        self.signatures.with_untracked(|known| draft.message(known))
    }

    fn unsigned(self, draft: Draft) -> Draft {
        self.signatures
            .with_untracked(|known| draft.unsigned(known))
    }

    /// Queue the message. It leaves when the undo time is over, and the queue survives a restart.
    /// The stored draft stays: it is the only other copy until the message is delivered.
    async fn send(self, draft: &Draft) -> host::Answer<()> {
        let account = draft.account.ok_or("Choose an account to send from.")?;
        let until = now() + UNDO;
        let id = host::schedule(account, self.finished(draft), until).await?;
        self.leaving.set(Some(Leaving { id, until }));
        Ok(())
    }

    /// Take a queued message back and open it for writing.
    pub fn take_back(self, id: i64) {
        self.run(async move {
            let send = host::take_back(id).await?;
            self.refresh();
            let send = send.ok_or("This message is already on its way.")?;
            let draft = Draft::from_queue(send);
            self.compose(self.unsigned(draft));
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

    /// The field of a reply goes away with its message. What is in it stays.
    fn keep(self, message: i64, begun: Begun) {
        self.begun
            .update_value(|all| match begun.text.trim().is_empty() {
                true => drop(all.remove(&message)),
                false => drop(all.insert(message, begun)),
            });
    }

    pub fn answer(self, message: i64, reply: Reply, text: String, remind_at: Option<i64>) {
        self.run(async move {
            // First the files: that downloads the text too.
            let files = match reply {
                Reply::Forward => host::message_files(message).await,
                _ => Ok(Vec::new()),
            };
            let mut draft = answered(message, reply).await?.with_text(&text);
            match files {
                Ok(files) => draft.attach(files),
                Err(_) => draft.note = Some(WITHOUT_FILES),
            }
            if !text.is_empty() && self.composing.with_untracked(Option::is_none) {
                self.keep(message, Begun::default());
            }
            self.compose(Draft { remind_at, ..draft });
            Ok(())
        });
    }

    pub fn resume(self, message: i64) {
        self.run(async move {
            // First the files: that downloads the text too.
            let files = host::message_files(message).await?;
            let stored = host::reply_context(message).await?;
            let stored = stored.ok_or("This draft no longer exists.")?;
            let mut draft = self.unsigned(Draft::resume(message, stored, files));
            self.templates
                .with_untracked(|known| draft.expect_fields(known));
            self.compose(draft);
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

#[component]
pub fn Composer(mail: Mail, draft: Draft) -> impl IntoView {
    let text = NodeRef::<html::Textarea>::new();
    let opened = now();
    let title = match (&draft.origin, draft.in_reply_to.is_some()) {
        (Some(_), _) => "Edit draft",
        (None, true) => "Reply",
        (None, false) => "New message",
    };
    // The writing starts where something is missing.
    let addressed = !draft.to.is_empty();
    let replying = draft.in_reply_to.is_some();
    let first = draft.clone();
    let start = StoredValue::new(draft.clone());
    let draft = RwSignal::new(draft);
    let busy = RwSignal::new(Busy::No);
    let error = RwSignal::new(None::<String>);
    let leaving = RwSignal::new(false);
    let later = RwSignal::new(false);
    let send_at = RwSignal::new(format::local_input(Local::at(opened + HOUR)));
    let still = Memo::new(move |_| busy.get() != Busy::No);

    // The answer goes above the quote.
    text.on_load(|text| {
        soon(move || {
            let _ = text.set_selection_range(0, 0);
        });
    });

    let close = move || mail.composing.set(None);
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
    let unfilled = Memo::new(move |_| draft.with(Draft::unfilled));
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
        if let (Busy::Sending, Some(blank)) = (how, written.unfilled().first()) {
            // The note already says why. Here is where.
            if let Some(text) = text.get_untracked() {
                point_at(&text, blank);
            }
            return;
        }
        busy.set(how);
        spawn_local(async move {
            let done = match (how, at) {
                (Busy::Saving, _) => host::save_draft(account, mail.finished(&written)).await,
                (_, Some(at)) => host::schedule(account, mail.finished(&written), at)
                    .await
                    .map(|_| ()),
                (_, None) => mail.send(&written).await,
            };
            busy.set(Busy::No);
            match done {
                Ok(()) => {
                    close();
                    if let (Busy::Saving, Some(old)) = (how, written.origin) {
                        mail.run(host::delete_draft(old.id));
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

    let templates = RwSignal::new(None::<Menu>);
    let footer = NodeRef::<html::Footer>::new();
    let put = move |template: &Template| {
        let Some(text) = text.get_untracked() else {
            return;
        };
        let account = draft.with_untracked(|draft| draft.account);
        let me = mail.accounts.with_untracked(|accounts| {
            let mut accounts = accounts.iter().flatten();
            let account = accounts.find(|known| Some(known.id) == account)?;
            let name = account.display_name.as_deref().map(str::trim);
            name.filter(|name| !name.is_empty()).map(str::to_owned)
        });
        draft.update(|draft| {
            let known = mail.contacts.read_untracked();
            let filled = draft.fill(template, me.as_deref(), &known);
            draft.body = insert(&text, &filled);
        });
    };
    let offer = move |_| {
        let known = mail.templates.get_untracked().into_iter();
        let mut choices: Vec<_> = known
            .map(|known| Choice::new(known.name.clone(), move || put(&known)))
            .collect();
        let edit = move || mail.window.set(Window::Templates);
        choices.push(Choice::new("Edit templates…", edit).apart());
        if let Some(footer) = footer.get_untracked() {
            templates.set(Some(Menu::above(&footer, choices)));
        }
    };

    // The list of senders does not change while a message is written.
    let accounts = mail.accounts.get_untracked().unwrap_or_default();
    // Only an account at Google has a Drive.
    let google = accounts
        .iter()
        .filter(|account| account.provider == "gmail");
    let google: Vec<_> = google.map(|account| account.id).collect();
    let drive = Memo::new(move |_| {
        let account = draft.with(|draft| draft.account);
        account.filter(|account| google.contains(account))
    });
    let picking = RwSignal::new(false);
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
    mail.load_contacts();
    let line = move |label, id, value, focus, set: fn(&mut Draft, String)| {
        view! { <Recipients mail label id value focus still draft set /> }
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
        <Modal title busy=still leave=move |()| leave()>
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
                            prop:value=move || draft.with(|draft| draft.subject.clone())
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
                    <SignaturePick mail draft still />
                    {files}
                    {move || Some(unfilled.get()).filter(|left| !left.is_empty()).map(|left| view! {
                        <p class="settings-modal__note" role="status">
                            <Glyph icon=Icon::Alert size=16 />
                            {format!("Fill in {} before sending.", left.join(", "))}
                        </p>
                    })}
                    {first.note.map(|note| view! {
                        <p class="compose__error" role="note">{note}</p>
                    })}
                    {move || error.get().map(|why| view! {
                        <p class="compose__error" role="alert">{why}</p>
                    })}
                    <Show when=move || later.get() && !leaving.get()>
                        <div class="compose__later" role="group" aria-label="Send later">
                            <div class="compose__when">
                                <span class="settings-modal__name">"Send later"</span>
                                <input
                                    type="datetime-local"
                                    aria-label="Send at"
                                    value=send_at.get_untracked()
                                    min=format::local_input(Local::at(opened))
                                    disabled=still
                                    on:input:target=move |event| {
                                        send_at.set(event.target().value());
                                    }
                                />
                                <button
                                    type="button"
                                    class="compose__save-draft compose__schedule-confirm"
                                    disabled=still
                                    on:click=schedule
                                >
                                    "Schedule"
                                </button>
                            </div>
                            <Show when=move || replying>
                                <settings::Choice
                                    name="Not if somebody replies first"
                                    text="Then the message waits in the Outbox."
                                    on=Signal::derive(move || draft.with(|draft| draft.unless_reply))
                                    disabled=still
                                    choose=move |on| draft.update(|draft| draft.unless_reply = on)
                                />
                            </Show>
                        </div>
                    </Show>
                    <Show
                        when=move || leaving.get()
                        fallback=move || view! {
                            <footer class="compose__footer" node_ref=footer>
                                <IconButton
                                    tip="Attach a file"
                                    icon=Icon::Paperclip
                                    disabled=still
                                    on:click=attach
                                />
                                <IconButton
                                    tip="Insert a template"
                                    icon=Icon::File
                                    attr:aria-haspopup="menu"
                                    disabled=still
                                    on:click=offer
                                />
                                <Show when=move || drive.get().is_some()>
                                    <IconButton
                                        tip="Attach from Drive"
                                        icon=Icon::Cloud
                                        disabled=still
                                        on:click=move |_| picking.set(true)
                                    />
                                </Show>
                                <IconButton
                                    tip="Send later"
                                    icon=Icon::Clock
                                    class="icon-btn compose__schedule-open"
                                    attr:aria-expanded=move || later.get().to_string()
                                    disabled=still
                                    on:click=move |_| later.update(|later| *later = !*later)
                                />
                                <Reminder
                                    at=Signal::derive(move || draft.with(|draft| draft.remind_at))
                                    choose=move |at| draft.update(|draft| draft.remind_at = at)
                                    disabled=still
                                />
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
                                use:focused
                                on:click=move |_| leaving.set(false)
                            >
                                "Keep writing"
                            </button>
                        </footer>
                    </Show>
                </form>
                {move || templates.get().map(|menu| view! { <ContextMenu menu open=templates /> })}
                {move || drive.get().filter(|_| picking.get()).map(|account| view! {
                    <DrivePicker account draft leave=move |()| picking.set(false) />
                })}
        </Modal>
    }
}

/// The signature under the text. It is not part of the text, so changing it moves nothing.
#[component]
fn SignaturePick(mail: Mail, draft: RwSignal<Draft>, still: Memo<bool>) -> impl IntoView {
    let account = Memo::new(move |_| draft.with(|draft| draft.account));
    let known = Memo::new(move |_| {
        let mut known = mail.signatures.get();
        known.retain(|known| Some(known.account_id) == account.get());
        known
    });
    let chosen = Memo::new(move |_| {
        let chosen = |draft: &Draft| known.with(|known| draft.signature(known).cloned());
        draft.with(chosen)
    });
    let options = move || {
        let option = |known: Signature| {
            let id = known.id;
            view! {
                <option
                    value=id
                    prop:selected=move || chosen.with(|chosen| {
                        chosen.as_ref().is_some_and(|chosen| chosen.id == id)
                    })
                >
                    {known.name}
                </option>
            }
        };
        known.get().into_iter().map(option).collect_view()
    };
    view! {
        <Show when=move || !known.with(Vec::is_empty)>
            <div class="compose__signature">
                <select
                    class="compose__signature-pick"
                    aria-label="Signature"
                    disabled=still
                    on:change:target=move |event| {
                        let id = event.target().value().parse();
                        draft.update(|draft| {
                            draft.signature = id.map_or(Signed::Without, Signed::With);
                        });
                    }
                >
                    <option value="">"No signature"</option>
                    {options}
                </select>
                {move || chosen.get().map(|chosen| view! {
                    <pre class="compose__signature-preview">{chosen.text}</pre>
                })}
            </div>
        </Show>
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
            <IconButton
                tip="Remove"
                icon=Icon::Close
                label=format!("Remove {}", file.filename)
                disabled=still
                on:click=remove
            />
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
    return_focus();
    let field = NodeRef::<html::Textarea>::new();
    let begun = mail.begun.with_value(|all| all.get(&message).cloned());
    let begun = begun.unwrap_or_default();
    let text = RwSignal::new(begun.text.clone());
    let busy = RwSignal::new(false);
    let error = RwSignal::new(None::<String>);
    let empty = move || text.with(|text| text.trim().is_empty());
    field.on_load(|field| {
        soon(move || {
            let _ = field.focus();
        });
    });
    let remind_at = RwSignal::new(begun.remind_at);
    let writer = Writer::new(mail);
    let tone = RwSignal::new(Tone::default());
    // What was in the field before the assistant wrote there, until a person changes the text.
    let before = RwSignal::new(begun.before);
    let written = move || Begun {
        text: text.get(),
        before: before.get(),
        remind_at: remind_at.get(),
    };
    Effect::new(move |_| mail.keep(message, written()));
    let failed = RwSignal::new(None::<String>);
    let still = move || busy.get() || writer.busy();
    let fill = move |value: String| {
        if let Some(field) = field.get_untracked() {
            field.set_value(&value);
        }
        text.set(value);
    };
    Effect::new(move |_| {
        let more = writer.text.get();
        if let Some(written) = before.get_untracked().filter(|_| !more.is_empty()) {
            fill(joined(&written, &more));
        }
    });
    let undo = move || {
        if let Some(written) = before.get_untracked() {
            before.set(None);
            fill(written);
        }
    };
    let write = move || {
        undo();
        failed.set(None);
        let written = text.get_untracked();
        before.set(Some(written.clone()));
        let tone = tone.get_untracked();
        let task = AssistantTask::Reply { tone, written };
        writer.ask(message, task, move |end| {
            if let Err(why) = end {
                undo();
                failed.set(Some(why));
            }
        });
    };
    let to_field = move || {
        if let Some(field) = field.get_untracked() {
            let _ = field.focus();
        }
    };
    let stop = move |_| {
        writer.stop();
        if writer.text.with_untracked(String::is_empty) {
            undo();
        }
        to_field();
    };
    let assistant = move || {
        if writer.busy() {
            return view! {
                <button type="button" class="ai-pill" disabled>
                    <Glyph icon=Icon::Sparkles size=14 />
                    "Writing…"
                </button>
                <button type="button" class="ai-button" on:click=stop>"Stop"</button>
            }
            .into_any();
        }
        let label = move || match before.with(Option::is_some) {
            true => "Rewrite",
            false if empty() => "Draft a reply",
            false => "Continue my text",
        };
        let tones = Tone::ALL.map(|tone| {
            view! { <option value=tone.name()>{format!("Tone: {}", tone.name())}</option> }
        });
        view! {
            <button
                type="button"
                class="ai-pill"
                disabled=busy
                on:click=move |_| {
                    write();
                    to_field();
                }
            >
                <Glyph icon=Icon::Sparkles size=14 />
                {label}
            </button>
            <select
                class="ai-tone"
                aria-label="Tone"
                disabled=busy
                prop:value=move || tone.get().name()
                on:change:target=move |event| {
                    let name = event.target().value();
                    let chosen = Tone::ALL.into_iter().find(|tone| tone.name() == name);
                    tone.set(chosen.unwrap_or_default());
                }
            >
                {tones}
            </select>
            <Show when=move || before.with(Option::is_some)>
                <button
                    type="button"
                    class="ai-button ai-button--bare"
                    disabled=busy
                    on:click=move |_| {
                        undo();
                        to_field();
                    }
                >
                    "Undo"
                </button>
            </Show>
        }
        .into_any()
    };
    let send = move || {
        if busy.get_untracked()
            || writer.busy()
            || text.with_untracked(|text| text.trim().is_empty())
        {
            return;
        }
        busy.set(true);
        // The field may be gone before the server answers.
        let begun = untrack(written);
        mail.keep(message, Begun::default());
        spawn_local(async move {
            let sent = async {
                let draft = answered(message, Reply::Sender).await?;
                let draft = Draft {
                    remind_at: begun.remind_at,
                    ..draft.with_text(&begun.text)
                };
                mail.send(&draft).await
            };
            match sent.await {
                Ok(()) => drop(open.try_set(false)),
                Err(why) => {
                    mail.keep(message, begun);
                    if let Some(Some(why)) = error.try_set(Some(why)) {
                        mail.refused.set(Some(why));
                    }
                    busy.try_set(false);
                }
            }
        });
    };
    let set = move |value: String| {
        before.set(None);
        fill(value);
        to_field();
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
                    disabled=still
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
                prop:value=begun.text
                disabled=busy
                readonly=move || writer.busy()
                node_ref=field
                on:input:target=move |event| {
                    before.set(None);
                    text.set(event.target().value());
                }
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
            <Show when=move || mail.assistant.get()>
                {move || failed.get().map(|why| view! {
                    <Failure why again=move |()| {
                        write();
                        to_field();
                    } />
                })}
                <div class="ai-row">{assistant}</div>
                <Show when=move || before.with(Option::is_some) && !writer.busy()>
                    <p class="ai-note" role="status">
                        "Drafted by AI. Read it before you send it."
                    </p>
                </Show>
            </Show>
            <div class="inline-reply__templates">{templates}</div>
            <div class="inline-reply__actions">
                <button
                    type="button"
                    class="compose__send"
                    disabled=move || still() || empty()
                    on:click=move |_| send()
                >
                    {move || if busy.get() { "Sending…" } else { "Send" }}
                </button>
                <IconButton
                    tip="Open composer"
                    icon=Icon::Window
                    disabled=Signal::derive(still)
                    on:click=move |_| {
                        let (text, at) = (text.get_untracked(), remind_at.get_untracked());
                        mail.answer(message, Reply::Sender, text, at);
                        open.set(false);
                    }
                />
                <button
                    type="button"
                    class="compose__cancel"
                    disabled=busy
                    on:click=move |_| {
                        mail.keep(message, Begun::default());
                        open.set(false);
                    }
                >
                    "Cancel"
                </button>
                <span class="inline-reply__hint">"Ctrl+Enter to send"</span>
                <Reminder at=remind_at choose=move |at| remind_at.set(at) disabled=busy />
            </div>
        </div>
    }
}

/// Counts the undo time down.
#[component]
pub fn UndoBar(mail: Mail, sent: Leaving) -> impl IntoView {
    let left = RwSignal::new(sent.until - now());
    let timer = set_interval(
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
                    mail.take_back(sent.id);
                }
            >
                "Undo"
            </button>
        </div>
    }
}

/// Messages that are not delivered. Those that need a person come first.
#[component]
pub fn Outbox(mail: Mail) -> impl IntoView {
    move || {
        let sends = mail.unsent.get();
        if sends.is_empty() {
            return view! {
                <div class="inbox-state"><span>"Everything is sent."</span></div>
            }
            .into_any();
        }
        let rows = sends
            .into_iter()
            .map(|send| view! { <Unsent mail send /> })
            .collect_view();
        view! { <ul class="scheduled-list">{rows}</ul> }.into_any()
    }
}

#[component]
fn Unsent(mail: Mail, send: UnsentSend) -> impl IntoView {
    let id = send.id;
    let now = Local::at(mail.now.get_untracked());
    let (icon, state) = match send.state {
        SendState::Scheduled => (
            Icon::Calendar,
            format::future_time(Local::at(send.send_at), now),
        ),
        SendState::Waiting => (Icon::Clock, "Waiting for the server".into()),
        SendState::Sending => (Icon::Send, "Sending…".into()),
        SendState::Failed | SendState::Answered => (Icon::Alert, "Not sent".into()),
        SendState::Unknown => (Icon::Alert, "May have been sent".into()),
    };
    let why = match send.state {
        SendState::Unknown => Some(
            "The connection broke while sending. Look in the Sent folder or ask the recipient \
             before you send it again: it could arrive twice."
                .into(),
        ),
        _ => send.error,
    };
    let again = match send.state {
        SendState::Failed | SendState::Unknown => Some("Send again"),
        SendState::Answered => Some("Send anyway"),
        _ => None,
    };
    let subject = format::subject(&Some(send.message.subject));
    let from = mail.accounts.with_untracked(|accounts| {
        let mut accounts = accounts.iter().flatten();
        let account = accounts.find(|account| account.id == send.account_id)?;
        Some(format!("from {}", format::account_name(account)))
    });
    let action = |name: &'static str, run: Callback<()>| {
        view! {
            <button
                type="button"
                class="inbox-bulkbar__btn"
                aria-label=format!("{name}: {subject}")
                on:click=move |_| run.run(())
            >
                {name}
            </button>
        }
    };
    let again = again.map(|name| {
        action(
            name,
            Callback::new(move |()| mail.run(host::retry_send(id))),
        )
    });
    // It opens for writing instead of vanishing: this could be its only copy.
    let back = (send.state != SendState::Sending)
        .then(|| action("Take back", Callback::new(move |()| mail.take_back(id))));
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
                        <Glyph icon size=12 />
                        {state}
                    </span>
                </span>
                <span class="scheduled-row__subject">{subject.clone()}</span>
                {from.map(|from| view! { <span class="scheduled-row__from">{from}</span> })}
                {why.map(|why| view! { <span class="scheduled-row__why">{why}</span> })}
            </span>
            <span class="scheduled-row__actions">{again} {back}</span>
        </li>
    }
}
