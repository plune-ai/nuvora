//! An agent wants to do something that others see. The person sees all of it, and nothing happens
//! without them.

use crate::{
    app::{Mail, after},
    assistant::Refusal,
    draft::{Draft, Signed},
    format, host,
    icons::{Glyph, Icon},
    modal::{Dialog, focused},
};
use leptos::{prelude::*, task::spawn_local};
use nuvora_core::{
    ComposedMessage,
    view::{CalendarEvent, Permission, Question, Rsvp, Wish},
};
use std::time::Duration;

/// The question comes up by itself, maybe under a click that was meant for something else.
const PAUSE: Duration = Duration::from_millis(800);

/// `a@x.test and b@x.test are not in this conversation.`
fn warning(strangers: &[String]) -> Option<String> {
    let (last, others) = strangers.split_last()?;
    Some(match others {
        [] => format!("{last} is not in this conversation."),
        _ => format!(
            "{} and {last} are not in this conversation.",
            others.join(", ")
        ),
    })
}

/// The message in the composer, as the agent has written it.
fn draft(account: i64, message: ComposedMessage) -> Draft {
    Draft {
        to: message.to.join(", "),
        cc: message.cc.join(", "),
        subject: message.subject,
        body: message.text.unwrap_or_default(),
        in_reply_to: message.in_reply_to,
        references: message.references,
        signature: Signed::Without,
        ..Draft::new(Some(account))
    }
}

/// The questions of agents, one after another.
#[component]
pub fn Questions(mail: Mail) -> impl IntoView {
    let all = RwSignal::new(Vec::<Question>::new());
    let load = move || {
        spawn_local(async move {
            if let Ok(found) = host::agent_questions().await {
                all.set(found);
            }
        });
    };
    host::on("agent:question", move |()| load());
    // One may wait since before this window was open.
    load();
    let first = Memo::new(move |_| all.with(|all| all.first().cloned()));
    move || {
        first
            .get()
            .map(|question| view! { <Asked mail question /> })
    }
}

#[component]
fn Asked(mail: Mail, question: Question) -> impl IntoView {
    let busy = RwSignal::new(true);
    let error = RwSignal::new(None::<String>);
    after(PAUSE, move || {
        busy.try_set(false);
    });
    let id = question.id;
    let say = move |permission| {
        busy.set(true);
        error.set(None);
        spawn_local(async move {
            // When it worked, this window goes away with the question.
            if let Err(why) = host::answer_agent(id, permission).await {
                error.try_set(Some(why));
                busy.try_set(false);
            }
        });
    };
    let Question {
        agent,
        account_id,
        from,
        wish,
        ..
    } = question;
    let when = |event: &CalendarEvent| format::event_when(event, mail.now.get_untracked());
    let (label, wants, no, yes) = match &wish {
        Wish::Send { .. } => (
            "An agent wants to send a message",
            "send this message",
            "Do not send",
            "Send",
        ),
        Wish::Answer { .. } => (
            "An agent wants to answer an invitation",
            "answer this invitation",
            "Do not send",
            "Send",
        ),
        Wish::Change { .. } => (
            "An agent wants to change an event",
            "change this event",
            "Do not change",
            "Change",
        ),
    };
    let mut edited = None;
    let body = match wish {
        Wish::Send { message, strangers } => {
            edited = Some(draft(account_id, message.as_ref().clone()));
            let rows = [
                ("From", from),
                ("To", message.to.join(", ")),
                ("Cc", message.cc.join(", ")),
                ("Subject", message.subject),
            ];
            view! {
                <Fields rows=rows.into() />
                {warning(&strangers).map(|text| view! {
                    <p class="settings-modal__note" role="note">
                        <Glyph icon=Icon::Alert size=16 />
                        <span>{text}</span>
                    </p>
                })}
                <div class="question__text" tabindex="0" role="group" aria-label="Text">
                    {message.text}
                </div>
                <p class="settings-modal__text">
                    "This is all of it. If you do not answer, nothing is sent."
                </p>
            }
            .into_any()
        }
        Wish::Answer {
            event,
            organizer,
            answer,
            ..
        } => {
            let rows = [
                ("Event", event.title.clone()),
                ("When", when(&event)),
                ("Repeats", event.repeats.clone().unwrap_or_default()),
                ("Organizer", organizer),
                ("From", from),
                ("Answer", answer_name(answer).into()),
            ];
            view! {
                <Fields rows=rows.into() />
                <p class="settings-modal__text">
                    "The answer goes to the organizer. If you do not answer, nothing is sent."
                </p>
            }
            .into_any()
        }
        Wish::Change { before, after } => {
            let place = match before.source {
                Some(_) => from,
                None => "On this device".into(),
            };
            let rows = [
                ("Event", before.title.clone()),
                ("Calendar", place),
                ("Before", when(&before)),
                ("After", when(&after)),
            ];
            view! {
                <Fields rows=rows.into() />
                <p class="settings-modal__text">
                    "The rest stays as it is. If you do not answer, nothing is changed."
                </p>
            }
            .into_any()
        }
    };
    let edit = edited.map(|edited| {
        let edit = move |_| {
            // What is in the composer now is not to be lost.
            if mail.composing.with_untracked(Option::is_some) {
                error.set(Some("Finish the message you are writing first.".into()));
                return;
            }
            say(Permission::Edit);
            mail.compose(edited.clone());
        };
        view! {
            <button type="button" class="cal-btn" disabled=busy on:click=edit>
                "Edit first"
            </button>
        }
    });
    view! {
        <Dialog
            label
            busy
            leave=move |()| say(Permission::Refuse)
        >
            <section class="compose question">
                <header class="compose__header">
                    <span class="question__mark"><Glyph icon=Icon::Terminal size=16 /></span>
                    <h2 class="compose__title" tabindex="-1" use:focused>
                        {agent}" wants to "{wants}
                    </h2>
                    <button
                        type="button"
                        class="compose__close"
                        aria-label=no
                        disabled=busy
                        on:click=move |_| say(Permission::Refuse)
                    >
                        <Glyph icon=Icon::Close size=16 />
                    </button>
                </header>
                <div class="compose__form question__body">
                    {body}
                    {move || error.get().map(|why| view! { <Refusal id="question-error" why /> })}
                    <div class="agents__foot">
                        <button
                            type="button"
                            class="cal-btn"
                            disabled=busy
                            on:click=move |_| say(Permission::Refuse)
                        >
                            {no}
                        </button>
                        {edit}
                        <button
                            type="button"
                            class="cal-btn cal-btn--primary"
                            disabled=busy
                            on:click=move |_| say(Permission::Send)
                        >
                            {yes}
                        </button>
                    </div>
                </div>
            </section>
        </Dialog>
    }
}

/// As the card of an invitation calls them.
fn answer_name(answer: Rsvp) -> &'static str {
    match answer {
        Rsvp::Accepted => "Accept",
        Rsvp::Tentative => "Maybe",
        Rsvp::Declined => "Decline",
    }
}

/// What is empty is left out.
#[component]
fn Fields(rows: Vec<(&'static str, String)>) -> impl IntoView {
    let rows = rows.into_iter().filter(|(_, value)| !value.is_empty());
    let rows = rows.map(|(name, value)| {
        view! {
            <dt>{name}</dt>
            <dd>{value}</dd>
        }
    });
    view! { <dl class="question__fields">{rows.collect_view()}</dl> }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strangers_are_named() {
        let warn =
            |all: &[&str]| warning(&all.iter().map(|one| one.to_string()).collect::<Vec<_>>());
        assert_eq!(warn(&[]), None);
        assert_eq!(warn(&["a@x"]).unwrap(), "a@x is not in this conversation.");
        assert_eq!(
            warn(&["a@x", "b@x", "c@x"]).unwrap(),
            "a@x, b@x and c@x are not in this conversation."
        );
    }
}
