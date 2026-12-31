//! The tab with the programs that may work with the mail. Nobody is let in before a person turns it on.

use crate::{
    app::{Mail, soon},
    assistant::{Refusal, Row},
    format::{self, Local},
    host,
    icons::{Glyph, Icon},
    modal::{Modal, focused},
    settings::{Choice, focus},
};
use leptos::{html, prelude::*, task::spawn_local};
use nuvora_core::view::{About, Agent, Change, Deed, LogEntry, MailAccount, Permission, Rights};

/// The name of a choice of rights, and what it means.
fn rights_text(rights: Rights) -> (&'static str, &'static str) {
    match rights {
        Rights::Read => (
            "Read only",
            "Read and search mail, people and events. It changes and sends nothing.",
        ),
        Rights::Organize => (
            "Organize",
            "Read and search, mark, label, move, archive, snooze, save drafts, and add events. \
             No deleting, no sending.",
        ),
        Rights::Everything => (
            "Everything",
            "Organize, move to the trash, send, answer invitations and move events. Nuvora asks you \
             before it sends, answers or moves an event.",
        ),
    }
}

/// `3 messages`
fn messages(count: usize) -> String {
    match count {
        1 => "1 message".into(),
        _ => format!("{count} messages"),
    }
}

/// A line of the log: `Moved 12 messages to Receipts`.
fn deed_text(deed: &Deed) -> String {
    let (change, count) = match deed {
        Deed::Changed { change, count } => (change, messages(*count)),
        Deed::Drafted { subject } => return format!("Saved a draft: {subject}"),
        Deed::Planned { title, .. } => return format!("Added an event: {title}"),
        Deed::Asked {
            subject,
            reply,
            about,
        } => {
            let to = match about {
                About::Message => "send",
                About::Invitation => "answer the invitation",
                About::Event => "change",
            };
            let reply = match reply {
                Permission::Send => "You allowed it.",
                Permission::Refuse => "You did not allow it.",
                Permission::Edit => "You went on with it yourself.",
            };
            return format!("Asked to {to} “{subject}”. {reply}");
        }
        Deed::Looked { query, read } => {
            let read = messages(*read as usize);
            return match query {
                Some(query) if read.starts_with("0 ") => format!("Searched for “{query}”"),
                Some(query) => format!("Searched for “{query}” and read {read}"),
                None if read.starts_with("0 ") => "Looked through lists".into(),
                None => format!("Read {read}"),
            };
        }
    };
    match change {
        Change::Read { on: true } => format!("Marked {count} as read"),
        Change::Read { on: false } => format!("Marked {count} as unread"),
        Change::Star { on: true } => format!("Put a star on {count}"),
        Change::Star { on: false } => format!("Took the star off {count}"),
        Change::Label { name, on: true } => format!("Put the label “{name}” on {count}"),
        Change::Label { name, on: false } => format!("Took the label “{name}” off {count}"),
        Change::Move { name, .. } => format!("Moved {count} to {name}"),
        Change::Snooze { until: Some(until) } => {
            let until = Local::at(*until);
            let day = until.day_month();
            format!("Snoozed {count} until {day}, {}", until.time())
        }
        Change::Snooze { until: None } => format!("Brought {count} back from snoozing"),
    }
}

/// The line under the name: `Read only · anna@work.io · not used yet`.
fn describe(agent: &Agent, accounts: &[MailAccount], now: Local) -> String {
    let of_agent = accounts
        .iter()
        .filter(|account| agent.accounts.contains(&account.id));
    let names: Vec<_> = of_agent.map(|account| account.email.as_str()).collect();
    let names = match names.is_empty() {
        true => "no accounts".to_owned(),
        false => names.join(", "),
    };
    let used = match agent.used_at {
        Some(at) => format!("last used {}", format::past_time(Local::at(at), now)),
        None => "not used yet".into(),
    };
    format!("{} · {names} · {used}", rights_text(agent.rights).0)
}

/// An agent in the editor. A new one comes with its key and what to paste.
#[derive(Clone)]
struct Edited {
    agent: Agent,
    key: Option<(String, String)>,
}

#[component]
pub fn AgentsWindow(mail: Mail, #[prop(into)] leave: Callback<()>) -> impl IntoView {
    let known = RwSignal::new(None::<(bool, Vec<Agent>, bool)>);
    let editing = RwSignal::new(None::<Edited>);
    let log = RwSignal::new(None::<Vec<LogEntry>>);
    let error = RwSignal::new(None::<String>);
    let busy = RwSignal::new(false);
    let on = Memo::new(move |_| known.with(|known| known.as_ref().is_some_and(|known| known.0)));

    // The window may be closed before an answer comes.
    let tell = move |why: Option<String>| {
        error.try_set(why);
        busy.try_set(false);
    };
    let load = move || {
        spawn_local(async move {
            match host::agents().await {
                Ok(agents) => {
                    known.try_set(Some(agents));
                }
                Err(why) => tell(Some(why)),
            }
        });
    };
    load();
    let run = move |action: host::Pending| {
        busy.set(true);
        spawn_local(async move {
            let done = action.await;
            if done.is_ok() {
                editing.try_set(None);
            }
            // Also after an error: the switch goes back to what counts.
            load();
            tell(done.err());
        });
    };
    let edit = move |edited: Option<Edited>| {
        error.set(None);
        editing.set(edited);
        soon(|| {
            let first = ".agents__name input, .agents__add";
            focus(document().query_selector(first).ok().flatten());
        });
    };
    let add = move |_| {
        busy.set(true);
        spawn_local(async move {
            let key = host::new_agent_key().await;
            if busy.try_set(false).is_some() {
                return;
            }
            // With one account there is nothing to choose.
            let accounts = mail.accounts.with_untracked(|accounts| {
                match accounts.as_deref().unwrap_or_default() {
                    [only] => vec![only.id],
                    _ => Vec::new(),
                }
            });
            match key {
                Ok(key) => edit(Some(Edited {
                    agent: Agent {
                        accounts,
                        ..Agent::default()
                    },
                    key: Some(key),
                })),
                Err(why) => error.set(Some(why)),
            }
        });
    };

    let item = move |agent: Agent| {
        let text = mail.accounts.with(|accounts| {
            let now = Local::at(js_sys::Date::now() as i64);
            describe(&agent, accounts.as_deref().unwrap_or_default(), now)
        });
        let name = agent.name.clone();
        let id = agent.id.unwrap_or_default();
        view! {
            <li class="assistant__row assistant__row--short agents__row">
                <div class="settings-modal__copy">
                    <span class="settings-modal__name">{name.clone()}</span>
                    <span class="settings-modal__text">{text}</span>
                </div>
                <button
                    type="button"
                    class="cal-btn"
                    aria-label=format!("Change {name}")
                    disabled=busy
                    on:click=move |_| edit(Some(Edited { agent: agent.clone(), key: None }))
                >
                    "Change"
                </button>
                <button
                    type="button"
                    class="cal-btn assistant__remove"
                    aria-label=format!("Remove {name}")
                    disabled=busy
                    on:click=move |_| run(Box::pin(host::remove_agent(id)))
                >
                    "Remove"
                </button>
            </li>
        }
    };
    let show_log = move |shown: Option<Vec<LogEntry>>, to: &'static str| {
        log.try_set(shown);
        soon(move || focus(document().query_selector(to).ok().flatten()));
    };
    let open_log = move |_| {
        busy.set(true);
        spawn_local(async move {
            let found = host::agent_log().await;
            tell(found.as_ref().err().cloned());
            if let Ok(found) = found {
                show_log(Some(found), ".agents__back");
            }
        });
    };
    let undo = move |id| {
        busy.set(true);
        spawn_local(async move {
            let done = host::undo_agent(id).await;
            // Also after an error: a part of it may be back.
            if let Ok(found) = host::agent_log().await {
                show_log(Some(found), ".agents__back");
            }
            tell(done.err());
        });
    };
    let close_log = move || {
        error.set(None);
        show_log(None, ".agents__log");
    };
    let entry = move |entry: LogEntry| {
        let text = deed_text(&entry.deed);
        let when = format::past_time(Local::at(entry.at), Local::at(js_sys::Date::now() as i64));
        let id = entry.id;
        let right = match entry.undone {
            None => ().into_any(),
            Some(true) => view! { <span class="agents__undone">"Undone"</span> }.into_any(),
            Some(false) => view! {
                <button
                    type="button"
                    class="cal-btn"
                    aria-label=format!("Undo: {text}")
                    disabled=busy
                    on:click=move |_| undo(id)
                >
                    "Undo"
                </button>
            }
            .into_any(),
        };
        view! {
            <li class="assistant__row assistant__row--short agents__row">
                <div class="settings-modal__copy">
                    <span class="settings-modal__name">{text}</span>
                    <span class="settings-modal__text">{entry.agent}" · "{when}</span>
                </div>
                {right}
            </li>
        }
    };
    let log_view = move |entries: Vec<LogEntry>| {
        view! {
            <div class="compose__form settings-modal__body">
                <Row
                    name="What agents did"
                    text="Kept for 30 days on this computer. The text of messages is not in it."
                        .to_owned()
                    short=true
                >
                    <button
                        type="button"
                        class="cal-btn agents__back"
                        on:click=move |_| close_log()
                    >
                        "Back"
                    </button>
                </Row>
                {move || error.get().map(|why| view! { <Refusal id="agents-error" why /> })}
                <ul class="agents__list" aria-label="What agents did">
                    {entries.into_iter().map(entry).collect_view()}
                </ul>
            </div>
        }
    };
    let logged = move || known.with(|known| known.as_ref().is_some_and(|known| known.2));
    let none = Memo::new(move |_| {
        known.with(|known| known.as_ref().is_none_or(|known| known.1.is_empty()))
    });
    let list = move || {
        view! {
            <Choice
                name="Agents"
                text="Let programs on this computer, such as Claude Code, work with your mail."
                on=on
                disabled=Signal::derive(move || busy.get() || known.with(Option::is_none))
                choose=move |on| run(Box::pin(host::allow_agents(on)))
            />
            <Show when=move || on.get()>
                <ul class="agents__list" aria-label="Agents">
                    {move || known.with(|known| {
                        let agents = known.iter().flat_map(|known| known.1.clone());
                        agents.map(item).collect_view()
                    })}
                </ul>
                <hr class="settings-modal__line" />
                <div class="assistant__row assistant__row--short">
                    <div class="settings-modal__copy">
                        <span class="settings-modal__name">
                            {move || if none.get() { "No agents yet" } else { "Another agent" }}
                        </span>
                        <span class="settings-modal__text">
                            "Each one has its own key, its own accounts and its own rights."
                        </span>
                    </div>
                    <button
                        type="button"
                        class="cal-btn agents__add"
                        disabled=busy
                        on:click=add
                    >
                        "Add agent"
                    </button>
                </div>
            </Show>
            // Also when agents are off now: there may be something to take back.
            <Show when=logged>
                <hr class="settings-modal__line" />
                <Row
                    name="What agents did"
                    text="Kept for 30 days. Here you can also undo it.".to_owned()
                    short=true
                >
                    <button
                        type="button"
                        class="cal-btn agents__log"
                        disabled=busy
                        on:click=open_log
                    >
                        "Open the log"
                    </button>
                </Row>
            </Show>
            <Show when=move || on.get()>
                <p class="settings-modal__note" role="note">
                    <Glyph icon=Icon::Alert size=16 />
                    <span>
                        "What an agent reads can go to the company that runs its model. Nuvora \
                         cannot take it back."
                    </span>
                </p>
            </Show>
        }
    };
    // From the editor and from the log the way out is the list.
    let back = move |()| {
        if editing.with_untracked(Option::is_some) {
            edit(None);
        } else if log.with_untracked(Option::is_some) {
            close_log();
        } else {
            leave.run(());
        }
    };
    view! {
        <Modal title="Agents" class="settings-modal" leave=back>
            {move || match (editing.get(), log.get()) {
                (None, Some(entries)) => log_view(entries).into_any(),
                (Some(edited), _) => view! {
                    <Editor
                        mail
                        edited
                        busy
                        error
                        save=move |(agent, key)| run(Box::pin(host::save_agent(agent, key)))
                        cancel=move |()| edit(None)
                    />
                }
                .into_any(),
                (None, None) => view! {
                    <div class="compose__form settings-modal__body">
                        {list}
                        {move || error.get().map(|why| view! {
                            <Refusal id="agents-error" why />
                        })}
                    </div>
                }
                .into_any(),
            }}
        </Modal>
    }
}

#[component]
fn Editor(
    mail: Mail,
    edited: Edited,
    busy: RwSignal<bool>,
    error: RwSignal<Option<String>>,
    #[prop(into)] save: Callback<(Agent, Option<String>)>,
    #[prop(into)] cancel: Callback<()>,
) -> impl IntoView {
    let Edited { agent, key } = edited;
    let new = key.is_some();
    let (key, connection) = key.unzip();
    let name = agent.name.clone();
    let draft = RwSignal::new(agent);
    let rights = move || draft.with(|draft| draft.rights);
    let copied = RwSignal::new("Copy");
    let settings = NodeRef::<html::Pre>::new();
    let accounts = mail.accounts.get_untracked().unwrap_or_default();
    let boxes = accounts.into_iter().map(move |account| {
        let id = account.id;
        let checked = draft.with_untracked(|draft| draft.accounts.contains(&id));
        view! {
            <label class="agents__account">
                <input
                    type="checkbox"
                    checked=checked
                    on:change:target=move |event| {
                        let on = event.target().checked();
                        draft.update(|draft| {
                            draft.accounts.retain(|known| *known != id);
                            if on {
                                draft.accounts.push(id);
                            }
                        });
                    }
                />
                {account.email}
            </label>
        }
    });
    let connection = connection.map(|text| {
        let copy = {
            let text = text.clone();
            move |_| {
                let text = text.clone();
                spawn_local(async move {
                    let done = host::copy(&text).await;
                    if !done && let Some(settings) = settings.try_get_untracked().flatten() {
                        // It is selected then, for the keys that copy.
                        let _ = window()
                            .get_selection()
                            .ok()
                            .flatten()
                            .map(|selection| selection.select_all_children(&settings));
                    }
                    copied.try_set(if done { "Copied" } else { "Not copied" });
                });
            }
        };
        view! {
            <hr class="settings-modal__line" />
            <Row
                name="Connection"
                short=true
                text="Paste this into the settings of the agent. The key is shown only now."
                    .to_owned()
            >
                <button type="button" class="cal-btn agents__copy" on:click=copy>
                    <span role="status">{copied}</span>
                </button>
            </Row>
            <pre class="agents__settings" tabindex="0" aria-label="Connection" node_ref=settings>
                {text}
            </pre>
        }
    });
    view! {
        <form
            class="compose__form settings-modal__body"
            on:submit=move |event| {
                event.prevent_default();
                save.run((draft.get_untracked(), key.clone()));
            }
        >
            <Row name="Name" text="So that you know which one it is.".to_owned()>
                <span class="assistant__control agents__name">
                    <input
                        type="text"
                        class="compose__input"
                        aria-label="Name"
                        value=name
                        use:focused
                        on:input:target=move |event| {
                            let name = event.target().value();
                            draft.update(|draft| draft.name = name);
                        }
                    />
                </span>
            </Row>
            <hr class="settings-modal__line" />
            <Row name="Accounts" text="It does not see the others.".to_owned()>
                <div class="agents__accounts" role="group" aria-label="Accounts">
                    {boxes.collect_view()}
                </div>
            </Row>
            <hr class="settings-modal__line" />
            <Row name="Rights" text=Signal::derive(move || rights_text(rights()).1.to_owned())>
                <div class="cal-seg agents__rights" role="group" aria-label="Rights">
                    {[Rights::Read, Rights::Organize, Rights::Everything].map(|choice| view! {
                        <button
                            type="button"
                            class="cal-seg__btn"
                            class=("cal-seg__btn--active", move || rights() == choice)
                            aria-pressed=move || (rights() == choice).to_string()
                            on:click=move |_| draft.update(|draft| draft.rights = choice)
                        >
                            {rights_text(choice).0}
                        </button>
                    }).collect_view()}
                </div>
            </Row>
            {connection}
            {move || error.get().map(|why| view! { <Refusal id="agent-error" why /> })}
            <div class="agents__foot">
                <button type="button" class="cal-btn" on:click=move |_| cancel.run(())>
                    "Cancel"
                </button>
                <button type="submit" class="cal-btn cal-btn--primary" disabled=busy>
                    {if new { "Add agent" } else { "Save" }}
                </button>
            </div>
        </form>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_agent_is_described_by_what_it_sees() {
        let now = Local {
            year: 2026,
            month: 11,
            day: 30,
            weekday: 3,
            hour: 9,
            minute: 5,
            day_number: 1,
        };
        let account = |id, email: &str| MailAccount {
            id,
            email: email.into(),
            ..MailAccount::default()
        };
        let accounts = [account(1, "a@x.test"), account(2, "b@x.test")];
        let tell = |of_agent: &[i64]| {
            let agent = Agent {
                accounts: of_agent.to_vec(),
                ..Agent::default()
            };
            describe(&agent, &accounts, now)
        };
        assert_eq!(tell(&[2]), "Read only · b@x.test · not used yet");
        assert_eq!(
            tell(&[2, 1]),
            "Read only · a@x.test, b@x.test · not used yet"
        );
        assert_eq!(tell(&[]), "Read only · no accounts · not used yet");
    }

    #[test]
    fn the_log_says_what_was_done() {
        let looked = |query: Option<&str>, read| {
            deed_text(&Deed::Looked {
                query: query.map(str::to_owned),
                read,
            })
        };
        assert_eq!(looked(Some("invoice"), 0), "Searched for “invoice”");
        assert_eq!(
            looked(Some("invoice"), 8),
            "Searched for “invoice” and read 8 messages"
        );
        assert_eq!(looked(None, 0), "Looked through lists");
        assert_eq!(looked(None, 1), "Read 1 message");
        let asked = Deed::Asked {
            subject: "Re: Studio visit".into(),
            reply: Permission::Refuse,
            about: About::Message,
        };
        assert_eq!(
            deed_text(&asked),
            "Asked to send “Re: Studio visit”. You did not allow it."
        );
        let asked = Deed::Asked {
            subject: "Studio visit".into(),
            reply: Permission::Send,
            about: About::Event,
        };
        assert_eq!(
            deed_text(&asked),
            "Asked to change “Studio visit”. You allowed it."
        );
        let planned = Deed::Planned {
            title: "Studio visit".into(),
            start: 0,
        };
        assert_eq!(deed_text(&planned), "Added an event: Studio visit");
        let changed = |change, count| deed_text(&Deed::Changed { change, count });
        assert_eq!(
            changed(Change::Read { on: true }, 3),
            "Marked 3 messages as read"
        );
        let there = Change::Move {
            folder: 7,
            name: "Receipts".into(),
        };
        assert_eq!(changed(there, 12), "Moved 12 messages to Receipts");
        let label = Change::Label {
            name: "Work".into(),
            on: false,
        };
        assert_eq!(changed(label, 1), "Took the label “Work” off 1 message");
    }
}
