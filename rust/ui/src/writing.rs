//! What the assistant writes in the reading pane. Nothing is asked without a press of a button.

use crate::{
    app::{Mail, soon},
    host,
    icons::{Glyph, Icon},
    settings::focus,
};
use leptos::{html, prelude::*, task::spawn_local};
use nuvora_core::view::AssistantTask as Task;

/// One text at a time, as it comes. It stops together with the component that made it.
#[derive(Clone, Copy)]
pub struct Writer {
    mail: Mail,
    /// What has come of the text.
    pub text: RwSignal<String>,
    running: RwSignal<Option<u32>>,
}

impl Writer {
    pub fn new(mail: Mail) -> Self {
        let (text, running) = (RwSignal::new(String::new()), RwSignal::new(None));
        let writer = Self {
            mail,
            text,
            running,
        };
        on_cleanup(move || writer.stop());
        writer
    }

    pub fn busy(self) -> bool {
        self.running.get().is_some()
    }

    /// `done` runs when the text ends by itself, and not when it is stopped.
    pub fn ask(self, message: i64, task: Task, done: impl FnOnce(host::Answer<()>) + 'static) {
        // Other windows write too, and every window hears every event.
        let id = (js_sys::Math::random() * f64::from(u32::MAX)) as u32;
        self.stop();
        self.text.set(String::new());
        self.running.set(Some(id));
        self.mail.writing.update_value(|all| {
            all.insert(id, self.text);
        });
        spawn_local(async move {
            let answer = host::assistant_write(id, message, task).await;
            self.mail.writing.update_value(|all| {
                all.remove(&id);
            });
            if self.running.try_get_untracked().flatten() != Some(id) {
                return;
            }
            let end = answer.map(|whole| self.text.set(whole));
            self.running.set(None);
            done(end);
        });
    }

    pub fn stop(self) {
        let Some(id) = self.running.try_get_untracked().flatten() else {
            return;
        };
        self.running.try_set(None);
        self.mail.writing.update_value(|all| {
            all.remove(&id);
        });
        spawn_local(async move {
            let _ = host::stop_assistant(id).await;
        });
    }
}

/// Why nothing was written.
#[component]
pub fn Failure(why: String, #[prop(into)] again: Callback<()>) -> impl IntoView {
    view! {
        <div class="ai-failure" role="alert">
            <Glyph icon=Icon::Alert size=16 />
            <span>{why}</span>
            <button type="button" class="ai-button" on:click=move |_| again.run(())>
                "Try again"
            </button>
        </div>
    }
}

/// What the conversation of a message is about.
#[component]
pub fn Summary(mail: Mail, message: i64) -> impl IntoView {
    let writer = Writer::new(mail);
    let ended = RwSignal::new(None::<host::Answer<()>>);
    let area = NodeRef::<html::Div>::new();
    // The pressed button gives way to another one. The focus goes there, unless a person has
    // moved it elsewhere meanwhile.
    let keep_focus = move || {
        let Some(area) = area.get_untracked() else {
            return;
        };
        if area.contains(document().active_element().as_deref()) {
            soon(move || focus(area.query_selector("button").ok().flatten()));
        }
    };
    let start = move || {
        keep_focus();
        ended.set(None);
        writer.ask(message, Task::Summary, move |end| {
            keep_focus();
            ended.set(Some(end));
        });
    };
    let close = move |_| {
        keep_focus();
        writer.stop();
        ended.set(None);
    };
    let card = move |buttons: AnyView, note: bool| {
        view! {
            <section class="ai-card" aria-label="Summary">
                <h3 class="ai-card__title">
                    <Glyph icon=Icon::Sparkles size=14 />
                    "Summary"
                </h3>
                <p class="ai-card__text">{writer.text}</p>
                {note.then(|| view! {
                    <p class="ai-note">
                        "Written by AI. It can be wrong, so check what matters in the message."
                    </p>
                })}
                <div class="ai-row">{buttons}</div>
            </section>
        }
        .into_any()
    };
    let content = move || match ended.get() {
        _ if writer.busy() => card(
            view! { <button type="button" class="ai-button" on:click=close>"Stop"</button> }
                .into_any(),
            false,
        ),
        None => view! {
            <button type="button" class="ai-pill" on:click=move |_| start()>
                <Glyph icon=Icon::Sparkles size=14 />
                "Summarize"
            </button>
        }
        .into_any(),
        Some(Ok(())) => card(
            view! {
                <button type="button" class="ai-button" on:click=close>"Close"</button>
                <button type="button" class="ai-button ai-button--bare" on:click=move |_| start()>
                    "Summarize again"
                </button>
            }
            .into_any(),
            true,
        ),
        Some(Err(why)) => view! { <Failure why again=move |()| start() /> }.into_any(),
    };
    view! {
        <div
            class="ai-summary"
            node_ref=area
            aria-live="polite"
            aria-busy=move || writer.busy().to_string()
        >
            {content}
        </div>
    }
}

/// The text a person wrote and what the assistant adds to it.
pub fn joined(written: &str, more: &str) -> String {
    if written.trim().is_empty() {
        return more.trim_start().to_owned();
    }
    let more = match written.ends_with(char::is_whitespace) {
        true => more.trim_start(),
        false => more,
    };
    let glued = !written.ends_with(char::is_whitespace) && more.starts_with(char::is_alphanumeric);
    format!("{written}{}{more}", if glued { " " } else { "" })
}

#[cfg(test)]
mod tests {
    use super::joined;

    #[test]
    fn the_words_of_two_writers_do_not_stick_together() {
        for (written, more, whole) in [
            ("", "\nHi", "Hi"),
            (" \n", "Hi", "Hi"),
            ("Thanks, I", "will come", "Thanks, I will come"),
            ("Thanks, I ", " will come", "Thanks, I will come"),
            ("Thanks", ", I will", "Thanks, I will"),
            ("Дякую.", "\n\nБуду", "Дякую.\n\nБуду"),
            ("Thanks", "", "Thanks"),
        ] {
            assert_eq!(joined(written, more), whole);
        }
    }
}
