//! Speed reading: the words of a message, one at a time in one place.

use crate::{
    app::soon,
    icons::{Glyph, Icon},
};
use leptos::{html, prelude::*};
use std::time::Duration;
use wasm_bindgen::JsCast;

/// A pause between paragraphs.
const BREAK: &str = "¶";

#[derive(Clone, Debug, PartialEq)]
pub struct Word {
    text: String,
    /// How long it stays, in ordinary words.
    weight: f64,
}

/// What a person came to read: no quotes, no signature.
pub fn words(text: &str) -> Vec<Word> {
    let mut words = Vec::new();
    let mut pause = false;
    // "On … wrote:" before a quote may be broken over two lines.
    let mut begun = false;
    let mut lines = text.lines().map(str::trim).peekable();
    while let Some(line) = lines.next() {
        let lower = line.to_lowercase();
        let wrote = |line: &str| line.to_lowercase().ends_with("wrote:");
        let rest = std::mem::take(&mut begun);
        begun = lower.starts_with("on ")
            && !wrote(line)
            && lines.peek().is_some_and(|next| wrote(next));
        if line == "--" {
            break; // The signature.
        }
        let headers = ["from: ", "to: ", "subject: ", "sent from my"];
        if line.starts_with('>')
            || lower == "-----original message-----"
            || (lower.starts_with("on ") && wrote(line))
            || begun
            || rest
            || headers.iter().any(|header| lower.starts_with(header))
        {
            continue;
        }
        if line.is_empty() {
            pause = !words.is_empty();
            continue;
        }
        if std::mem::take(&mut pause) {
            words.push(Word {
                text: BREAK.into(),
                weight: 4.0,
            });
        }
        words.extend(line.split_whitespace().map(|word| {
            let long = match word.chars().count() {
                0..=9 => 0.0,
                10..=14 => 1.0,
                _ => 2.0,
            };
            let end = if word.ends_with(['.', '!', '?', ';', ':']) {
                1.5
            } else {
                0.0
            };
            Word {
                text: word.into(),
                weight: 1.0 + long + end,
            }
        }));
    }
    words
}

fn stay(word: &Word, per_minute: u32) -> Duration {
    Duration::from_secs_f64(60.0 / f64::from(per_minute) * word.weight)
}

#[component]
pub fn SpeedReader(words: Vec<Word>, #[prop(into)] leave: Callback<()>) -> impl IntoView {
    let dialog = NodeRef::<html::Dialog>::new();
    dialog.on_load(|dialog| {
        soon(move || {
            let _ = dialog.show_modal();
        });
    });
    // The browser gives the focus back when a dialog closes, not when it is taken away.
    on_cleanup(move || {
        if let Some(dialog) = dialog.get_untracked() {
            dialog.close();
        }
    });
    let total = words.len();
    let words = StoredValue::new(words);
    let (at, playing, speed) = (
        RwSignal::new(0_usize),
        RwSignal::new(true),
        RwSignal::new(400_u32),
    );
    let done = Memo::new(move |_| at.get() >= total);
    Effect::new(move |_| {
        let (now, speed) = (at.get(), speed.get());
        if !playing.get() {
            return;
        }
        let stay = words.with_value(|words| words.get(now).map(|word| stay(word, speed)));
        let next = move || at.set(now + 1);
        if let Some(Ok(timer)) = stay.map(|stay| set_timeout(next, stay)) {
            on_cleanup(move || timer.clear());
        }
    });
    let toggle = move || {
        if done.get_untracked() {
            at.set(0);
            playing.set(true);
        } else {
            playing.update(|playing| *playing = !*playing);
        }
    };
    let word = move || words.with_value(|words| words.get(at.get()).map(|word| word.text.clone()));
    let button = Memo::new(move |_| match (done.get(), playing.get()) {
        (true, _) => ("Start again", Icon::Refresh),
        (_, true) => ("Pause", Icon::Pause),
        _ => ("Play", Icon::Play),
    });
    view! {
        <dialog
            class="speed-reader"
            aria-label="Speed reader"
            node_ref=dialog
            on:cancel=move |event: web_sys::Event| {
                event.prevent_default();
                leave.run(());
            }
            on:keydown=move |event| {
                // On a button the space bar presses that button.
                let target = event.target();
                let target = target.and_then(|target| target.dyn_into::<web_sys::Element>().ok());
                if event.key() == " " && target.is_none_or(|target| target.tag_name() != "BUTTON") {
                    event.prevent_default();
                    toggle();
                }
            }
        >
            <header class="speed-reader__head">
                <button
                    type="button"
                    class="thread-view__back"
                    aria-label="Close speed reader"
                    on:click=move |_| leave.run(())
                >
                    <Glyph icon=Icon::Close size=15 />
                </button>
                <span class="speed-reader__wpm">{speed} " words a minute"</span>
                <span class="speed-reader__progress-label">
                    {move || (at.get() + 1).min(total)} " / " {total}
                </span>
            </header>
            <div class="speed-reader__stage" on:click=move |_| toggle()>
                {move || match word() {
                    Some(text) => {
                        let pause = text == BREAK;
                        view! {
                            <span
                                class="speed-reader__word"
                                class=("speed-reader__word--beat", pause)
                            >
                                {text}
                            </span>
                        }
                        .into_any()
                    }
                    None => view! { <p class="speed-reader__done">"The end."</p> }.into_any(),
                }}
            </div>
            <footer class="speed-reader__controls">
                <button
                    type="button"
                    class="speed-reader__play"
                    autofocus
                    aria-label=move || button.get().0
                    on:click=move |_| toggle()
                >
                    <Glyph icon=Signal::derive(move || button.get().1) size=18 />
                </button>
                <input
                    type="range"
                    class="speed-reader__slider"
                    min="200"
                    max="800"
                    step="25"
                    value="400"
                    aria-label="Words a minute"
                    on:input:target=move |event| {
                        if let Ok(value) = event.target().value().parse() {
                            speed.set(value);
                        }
                    }
                />
                <div class="speed-reader__bar" aria-hidden="true">
                    <div
                        class="speed-reader__bar-fill"
                        style=move || format!("width: {}%", at.get() * 100 / total.max(1))
                    ></div>
                </div>
            </footer>
        </dialog>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(text: &str) -> Vec<String> {
        words(text).into_iter().map(|word| word.text).collect()
    }

    #[test]
    fn quotes_headers_and_the_signature_are_not_read() {
        let text = "Real answer here.\n\nOn Mon, Sep 10, 2026 Alice wrote:\n> one\n> two\n\n\
                    -----Original Message-----\nFrom: x\nTo: y\n\n\nSecond.\n-- \nBob\nSent";
        assert_eq!(texts(text), ["Real", "answer", "here.", "¶", "Second."]);
        assert_eq!(texts("> only a quote\n> nothing else"), [""; 0]);
        let broken = "Yes.\n\nOn Mon, Sep 10, 2026 Alice <a@example.test>\nwrote:\n\n> one";
        assert_eq!(texts(broken), ["Yes."]);
        assert_eq!(
            texts("On Monday\nwe meet."),
            ["On", "Monday", "we", "meet."]
        );
    }

    #[test]
    fn long_words_and_ends_of_sentences_stay_longer() {
        let words = words("Short considerably end.");
        let stays: Vec<_> = words.iter().map(|word| stay(word, 400)).collect();
        assert_eq!(stays, [150, 300, 375].map(Duration::from_millis));
    }
}
