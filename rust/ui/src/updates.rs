//! A newer version of the app: the notice over the mail, and the same thing in the settings.

use crate::{
    app::{Mail, after, soon},
    format::{self, Local},
    host,
};
use leptos::{html, prelude::*, task::spawn_local, wasm_bindgen::JsCast};
use nuvora_core::view::{AppUpdate, UpdateStep};
use std::time::Duration;

/// How often to see whether a person is done with what a restart would lose.
const WAIT: Duration = Duration::from_secs(1);
/// What is being written or done somewhere in the window. A search is no loss, and the button that
/// closes a window is off only while its work goes on.
const UNFINISHED: &str = "textarea, [contenteditable=true], .compose__close:disabled, \
                          input:not([type=search], [type=checkbox], [type=radio])";

/// What there is to say and to do.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Kind {
    Latest,
    Checking,
    Unchecked,
    Newer,
    /// Newer too, but this copy cannot replace itself.
    Package,
    Downloading,
    Ready,
    Failed,
}

impl Kind {
    fn of(update: &AppUpdate) -> Self {
        match update.step {
            UpdateStep::Checking => Self::Checking,
            UpdateStep::Unchecked => Self::Unchecked,
            UpdateStep::Downloading { .. } => Self::Downloading,
            UpdateStep::Ready => Self::Ready,
            UpdateStep::Failed => Self::Failed,
            UpdateStep::Idle if update.newer.is_none() => Self::Latest,
            UpdateStep::Idle if update.own => Self::Newer,
            UpdateStep::Idle => Self::Package,
        }
    }

    /// Whether the notice over the mail says it.
    fn told(self, later: bool) -> bool {
        match self {
            Self::Newer | Self::Package | Self::Failed => !later,
            Self::Downloading | Self::Ready => true,
            Self::Latest | Self::Checking | Self::Unchecked => false,
        }
    }
}

/// The title and the text. `checked` is when GitHub answered last.
fn words(update: &AppUpdate, checked: Option<String>) -> (String, String) {
    let now = &update.version;
    let newer = update.newer.as_deref().unwrap_or_default();
    match Kind::of(update) {
        Kind::Latest => (
            format!("Nuvora {now}"),
            checked.map_or("Not checked yet.".into(), |checked| {
                format!("This is the latest version. Checked {checked}.")
            }),
        ),
        Kind::Checking => (format!("Nuvora {now}"), "Checking for updates…".into()),
        Kind::Unchecked => (
            format!("Nuvora {now}"),
            "Could not check for updates. Check the connection and try again.".into(),
        ),
        Kind::Newer => (
            format!("Nuvora {newer} is available"),
            format!("You have {now}. Your mail and settings stay."),
        ),
        Kind::Package => (
            format!("Nuvora {newer} is available"),
            "This copy came as a system package, so it cannot replace itself. Download the new \
             package and install it."
                .into(),
        ),
        Kind::Downloading => (
            format!("Downloading Nuvora {newer}"),
            format!("{}You can go on working.", megabytes(&update.step)),
        ),
        Kind::Ready => (
            format!("Nuvora {newer} is downloaded"),
            "It restarts when nothing is being written and no message has its own window.".into(),
        ),
        Kind::Failed => (
            "The update did not install".into(),
            format!(
                "You still have Nuvora {now}, and nothing in it changed. Check the connection and \
                 try again."
            ),
        ),
    }
}

fn megabytes(step: &UpdateStep) -> String {
    let megabytes = |bytes: u64| (bytes + 500_000) / 1_000_000;
    match step {
        UpdateStep::Downloading {
            done,
            total: Some(total),
        } => format!("{} of {} MB. ", megabytes(*done), megabytes(*total)),
        _ => String::new(),
    }
}

/// Hear about updates, and finish one when a restart loses nothing. Only the window of the mail
/// does it.
pub fn follow(mail: Mail) {
    host::on("app:update", move |update| mail.update.set(update));
    spawn_local(async move {
        if let Ok(update) = host::known_update().await {
            mail.update.set(update);
        }
    });
    let ready = Memo::new(move |_| mail.update.with(|update| update.step == UpdateStep::Ready));
    Effect::new(move |_| {
        if ready.get() {
            finish(mail, ready);
        }
    });
}

fn finish(mail: Mail, ready: Memo<bool>) {
    let again = move || after(WAIT, move || finish(mail, ready));
    if !ready.get_untracked() {
        return;
    }
    let unfinished = document().query_selector(UNFINISHED);
    // A reply under a message waits also while another message is on screen.
    let begun = mail.begun.with_value(|begun| !begun.is_empty());
    if begun || unfinished.is_ok_and(|unfinished| unfinished.is_some()) {
        return again();
    }
    spawn_local(async move {
        match host::install_update().await {
            Ok(true) => {}
            Ok(false) => again(),
            Err(error) => mail.refused.set(Some(error)),
        }
    });
}

/// The notice over the mail.
#[component]
pub fn UpdateBar(mail: Mail) -> impl IntoView {
    let told = Memo::new(move |_| {
        let update = mail.update;
        update.with(|update| Kind::of(update).told(update.later))
    });
    view! {
        <Show when=move || told.get()>
            <section class="update-bar" aria-label="Update">
                <Version mail bar=true />
            </section>
        </Show>
    }
}

/// The version that runs, or the newer one with what can be done about it.
#[component]
pub fn Version(mail: Mail, #[prop(optional)] bar: bool) -> impl IntoView {
    let kind = Memo::new(move |_| mail.update.with(Kind::of));
    let words = Memo::new(move |_| {
        mail.update.with(|update| {
            let now = Local::at(js_sys::Date::now() as i64);
            let checked = update.checked.map(Local::at);
            words(
                update,
                checked.map(|checked| format::past_time(checked, now)),
            )
        })
    });
    let actions = NodeRef::<html::Div>::new();
    // The button that was pressed goes away with the focus. The next one takes it over.
    let pressed = StoredValue::new(false);
    Effect::watch(
        move || kind.get(),
        move |_, _, _| {
            if !pressed.get_value() {
                return;
            }
            soon(move || {
                let button = actions
                    .get_untracked()
                    .and_then(|actions| actions.query_selector("button:enabled").ok().flatten());
                if let Some(button) = button {
                    pressed.set_value(false);
                    let _ = button.unchecked_into::<web_sys::HtmlElement>().focus();
                }
            });
        },
        false,
    );
    let button = move |name: &'static str, look: &'static str, action: fn() -> host::Pending| {
        view! {
            <button
                type="button"
                class=format!("cal-btn update__btn {look}")
                on:click=move |_| {
                    pressed.set_value(true);
                    mail.run(action());
                }
            >
                {name}
            </button>
        }
        .into_any()
    };
    let news = move || {
        button("What is new", "update__btn--ghost", || {
            Box::pin(host::open_release())
        })
    };
    let later = move || {
        bar.then(|| {
            button("Later", "update__btn--ghost", || {
                Box::pin(host::stop_update(true))
            })
        })
    };
    let check = move |name| button(name, "", || Box::pin(host::check_update()));
    let buttons = move || match kind.get() {
        Kind::Latest => check("Check now"),
        Kind::Unchecked => check("Try again"),
        Kind::Checking | Kind::Ready => ().into_any(),
        Kind::Newer => view! {
            {news()}
            {later()}
            {button("Update and restart", "cal-btn--primary", || {
                Box::pin(host::download_update())
            })}
        }
        .into_any(),
        Kind::Package => view! {
            {news()}
            {later()}
            {button("Download", "cal-btn--primary", || Box::pin(host::open_release()))}
        }
        .into_any(),
        Kind::Downloading => button("Cancel", "", || Box::pin(host::stop_update(false))),
        Kind::Failed => view! {
            {later()}
            {button("Try again", "", || Box::pin(host::download_update()))}
        }
        .into_any(),
    };
    // Without a total the bar only moves.
    let progress = move || {
        mail.update.with(|update| match update.step {
            UpdateStep::Downloading { done, total } => {
                let part = total.map(|total| (done as f64 / total.max(1) as f64).to_string());
                Some(view! {
                    <progress class="update__progress" aria-label="Download" value=part></progress>
                })
            }
            _ => None,
        })
    };
    view! {
        <div class="update">
            <div class="settings-modal__copy">
                <span
                    class="settings-modal__name"
                    class=("update__name--failed", move || kind.get() == Kind::Failed)
                    role="status"
                >
                    {move || words.with(|words| words.0.clone())}
                </span>
                <span class="settings-modal__text">{move || words.with(|words| words.1.clone())}</span>
                {progress}
            </div>
            <div class="update__actions" node_ref=actions>
                {buttons}
            </div>
        </div>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn known(newer: Option<&str>, own: bool, step: UpdateStep) -> AppUpdate {
        AppUpdate {
            version: "0.1.1".into(),
            checked: None,
            newer: newer.map(Into::into),
            later: false,
            own,
            step,
        }
    }

    #[test]
    fn a_package_is_not_offered_to_replace_itself() {
        let kind = |newer, own| Kind::of(&known(newer, own, UpdateStep::Idle));
        assert_eq!(kind(None, true), Kind::Latest);
        assert_eq!(kind(Some("0.1.2"), true), Kind::Newer);
        assert_eq!(kind(Some("0.1.2"), false), Kind::Package);
    }

    #[test]
    fn later_hides_the_notice_but_not_a_download() {
        assert!(Kind::Newer.told(false) && !Kind::Newer.told(true));
        assert!(Kind::Downloading.told(true) && Kind::Ready.told(true));
        assert!(!Kind::Latest.told(false) && !Kind::Unchecked.told(false));
    }

    #[test]
    fn the_words_name_the_right_version() {
        let latest = known(None, true, UpdateStep::Idle);
        assert_eq!(
            words(&latest, Some("today at 10:24".into())).1,
            "This is the latest version. Checked today at 10:24."
        );
        assert_eq!(words(&latest, None).1, "Not checked yet.");
        let step = UpdateStep::Downloading {
            done: 18_000_000,
            total: Some(42_400_000),
        };
        let (title, text) = words(&known(Some("0.1.2"), true, step), None);
        assert_eq!(title, "Downloading Nuvora 0.1.2");
        assert_eq!(text, "18 of 42 MB. You can go on working.");
    }
}
