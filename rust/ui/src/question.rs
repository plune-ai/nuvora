//! An agent wants to send a message. The person sees all of it, and nothing goes out without them.

use crate::{
    app::{Mail, after},
    assistant::Refusal,
    draft::{Draft, Signed},
    host,
    icons::{Glyph, Icon},
    modal::{Dialog, focused},
};
use leptos::{prelude::*, task::spawn_local};
use nuvora_core::view::{Permission, Question};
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
fn draft(question: &Question) -> Draft {
    let message = question.message.clone();
    Draft {
        to: message.to.join(", "),
        cc: message.cc.join(", "),
        subject: message.subject,
        body: message.text.unwrap_or_default(),
        in_reply_to: message.in_reply_to,
        references: message.references,
        signature: Signed::Without,
        ..Draft::new(Some(question.account_id))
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
    let edited = draft(&question);
    let edit = move |_| {
        // What is in the composer now is not to be lost.
        if mail.composing.with_untracked(Option::is_some) {
            error.set(Some("Finish the message you are writing first.".into()));
            return;
        }
        say(Permission::Edit);
        mail.compose(edited.clone());
    };
    let Question {
        agent,
        from,
        message,
        strangers,
        ..
    } = question;
    let row = |name: &'static str, value: String| {
        (!value.is_empty()).then(|| {
            view! {
                <dt>{name}</dt>
                <dd>{value}</dd>
            }
        })
    };
    view! {
        <Dialog
            label="An agent wants to send a message"
            busy
            leave=move |()| say(Permission::Refuse)
        >
            <section class="compose question">
                <header class="compose__header">
                    <span class="question__mark"><Glyph icon=Icon::Terminal size=16 /></span>
                    <h2 class="compose__title" tabindex="-1" use:focused>
                        {agent}" wants to send this message"
                    </h2>
                    <button
                        type="button"
                        class="compose__close"
                        aria-label="Do not send"
                        disabled=busy
                        on:click=move |_| say(Permission::Refuse)
                    >
                        <Glyph icon=Icon::Close size=16 />
                    </button>
                </header>
                <div class="compose__form question__body">
                    <dl class="question__fields">
                        {row("From", from)}
                        {row("To", message.to.join(", "))}
                        {row("Cc", message.cc.join(", "))}
                        {row("Subject", message.subject)}
                    </dl>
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
                    {move || error.get().map(|why| view! { <Refusal id="question-error" why /> })}
                    <div class="agents__foot">
                        <button
                            type="button"
                            class="cal-btn"
                            disabled=busy
                            on:click=move |_| say(Permission::Refuse)
                        >
                            "Do not send"
                        </button>
                        <button type="button" class="cal-btn" disabled=busy on:click=edit>
                            "Edit first"
                        </button>
                        <button
                            type="button"
                            class="cal-btn cal-btn--primary"
                            disabled=busy
                            on:click=move |_| say(Permission::Send)
                        >
                            "Send"
                        </button>
                    </div>
                </div>
            </section>
        </Dialog>
    }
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
