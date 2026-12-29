//! Four tips after the first account. They stand beside the thing they are about, and the app
//! works under them.

use crate::{
    app::{Mail, soon},
    host::Scope,
    keys, theme,
};
use leptos::{ev, html, prelude::*};

/// There while the tips are not over, so that a restart does not lose them.
const DUE: &str = "nuvora.tour";
const WIDTH: i32 = 340;
const GAP: i32 = 12;

struct Tip {
    /// What it is about. The first one that is on the page.
    about: &'static str,
    title: &'static str,
    text: &'static str,
    keys: &'static [&'static str],
}

const TIPS: [Tip; 4] = [
    Tip {
        about: ".msg-row",
        title: "Your mail, in one list",
        text: "Point at a message to star, archive or delete it. A right click offers more: \
               snooze, move, block the sender.",
        keys: &[],
    },
    Tip {
        about: ".sidebar__lane",
        title: "Lanes sort the mail for you",
        text: "Newsletters, bills and trips have their own places. The sorting is done on this \
               computer, nothing is sent away.",
        keys: &[],
    },
    Tip {
        about: ".msg-row--selected, .msg-row",
        title: "Faster with the keyboard",
        text: "↑ and ↓ go through the mail, E archives, Ctrl+Z takes the last step back. Every \
               key can be changed.",
        keys: &["↑", "↓", "E", "Ctrl+Z"],
    },
    Tip {
        about: ".sidebar__footer .sidebar__item",
        title: "The rest is in Settings",
        text: "More accounts, rules, signatures, templates and the assistant, which is off until \
               you turn it on.",
        keys: &[],
    },
];

/// Where the tip is, and where its pointer is on the side it has.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Place {
    /// To the right of the thing, the pointer so far from the top.
    Beside {
        x: i32,
        y: i32,
        pointer: i32,
    },
    Under {
        x: i32,
        y: i32,
    },
    /// The thing is not on screen: in the middle at the bottom.
    Alone,
}

/// `thing` is its left, top, right and bottom; `window` and `height` are sizes.
fn place(thing: Option<[i32; 4]>, window: (i32, i32), height: i32) -> Place {
    let Some([left, top, right, bottom]) = thing else {
        return Place::Alone;
    };
    let lowest = (window.1 - height - GAP).max(GAP);
    if right + GAP + WIDTH + GAP <= window.0 {
        let y = top.clamp(GAP, lowest);
        let pointer = ((top + bottom) / 2 - y).clamp(20, (height - 20).max(20));
        let x = right + GAP;
        return Place::Beside { x, y, pointer };
    }
    let x = (left + 48).min(window.0 - WIDTH - GAP).max(GAP);
    let y = (bottom + GAP).min(lowest);
    Place::Under { x, y }
}

fn due(on: bool) {
    if let Some(storage) = theme::storage() {
        let _ = match on {
            true => storage.set_item(DUE, "1"),
            false => storage.remove_item(DUE),
        };
    }
}

impl Mail {
    /// The first account has come: the tips are for a person who sees the app for the first time.
    pub fn watch_first_account(self) {
        let stored = theme::storage().and_then(|storage| storage.get_item(DUE).ok().flatten());
        if stored.is_some() {
            self.tour.set(Some(0));
        }
        Effect::watch(
            move || {
                let empty = |accounts: &Option<Vec<_>>| accounts.as_ref().map(Vec::is_empty);
                self.accounts.with(empty)
            },
            move |empty, before, _| {
                if before == Some(&Some(true)) && *empty == Some(false) {
                    due(true);
                    self.tour.set(Some(0));
                }
            },
            false,
        );
    }

    pub fn tour_again(self) {
        self.show(Scope::Inbox(None));
        self.tour.set(Some(0));
    }

    fn end_tour(self) {
        due(false);
        self.tour.set(None);
        keys::keep_focus();
    }
}

#[component]
pub fn Tour(mail: Mail) -> impl IntoView {
    let card = NodeRef::<html::Section>::new();
    let next = NodeRef::<html::Button>::new();
    let at = RwSignal::new(Place::Alone);
    let step = move || mail.tour.get().unwrap_or(0).min(TIPS.len() - 1);
    let measure = move || {
        let Some(card) = card.get_untracked() else {
            return;
        };
        let thing = document()
            .query_selector(TIPS[untrack(step)].about)
            .ok()
            .flatten()
            .map(|thing| thing.get_bounding_client_rect())
            .filter(|thing| thing.width() > 0.0)
            .map(|thing| {
                [thing.left(), thing.top(), thing.right(), thing.bottom()].map(|edge| edge as i32)
            });
        let size = |size: Result<wasm_bindgen::JsValue, _>| {
            size.ok().and_then(|size| size.as_f64()).unwrap_or(0.0) as i32
        };
        let window = (size(window().inner_width()), size(window().inner_height()));
        at.set(place(thing, window, card.offset_height()));
    };
    // What it points at moves when mail comes, and when a message opens beside the list.
    Effect::new(move |_| {
        step();
        mail.rows.track();
        mail.open.track();
        mail.slim.track();
        soon(measure);
    });
    let resized = window_event_listener(ev::resize, move |_| measure());
    on_cleanup(move || resized.remove());
    next.on_load(|next| {
        soon(move || {
            let _ = next.focus();
        });
    });
    let last = move || step() + 1 == TIPS.len();
    let style = move || match at.get() {
        Place::Beside { x, y, pointer } => {
            format!("left: {x}px; top: {y}px; --pointer: {pointer}px")
        }
        Place::Under { x, y } => format!("left: {x}px; top: {y}px"),
        Place::Alone => String::new(),
    };
    view! {
        <section
            class="tour"
            class=("tour--beside", move || matches!(at.get(), Place::Beside { .. }))
            class=("tour--under", move || matches!(at.get(), Place::Under { .. }))
            role="dialog"
            aria-labelledby="tour-title"
            aria-describedby="tour-text"
            style=style
            node_ref=card
            on:keydown=move |event| {
                if event.key() == "Escape" {
                    event.prevent_default();
                    mail.end_tour();
                }
            }
        >
            <div aria-live="polite">
                <h2 class="tour__title" id="tour-title">{move || TIPS[step()].title}</h2>
                <p class="tour__text" id="tour-text">{move || TIPS[step()].text}</p>
            </div>
            <Show when=move || !TIPS[step()].keys.is_empty()>
                <div class="tour__keys" aria-hidden="true">
                    {move || TIPS[step()].keys.iter().map(|key| view! { <kbd>{*key}</kbd> }).collect_view()}
                </div>
            </Show>
            <div class="tour__foot">
                <span class="tour__count">{move || format!("{} of {}", step() + 1, TIPS.len())}</span>
                <Show when=move || !last()>
                    <button type="button" class="tour__skip" on:click=move |_| mail.end_tour()>
                        "Skip"
                    </button>
                </Show>
                <button
                    type="button"
                    class="tour__next"
                    node_ref=next
                    on:click=move |_| match last() {
                        true => mail.end_tour(),
                        false => mail.tour.set(Some(untrack(step) + 1)),
                    }
                >
                    {move || if last() { "Done" } else { "Next" }}
                </button>
            </div>
        </section>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tip_stays_in_the_window_and_points_at_its_thing() {
        let window = (1280, 800);
        let beside = |thing| place(Some(thing), window, 150);
        // A lane in the sidebar, and the settings at its bottom.
        let (x, y) = (252, 300);
        assert_eq!(
            beside([10, y, 240, 330]),
            Place::Beside { x, y, pointer: 20 }
        );
        let (y, pointer) = (638, 117);
        assert_eq!(beside([10, 740, 240, 770]), Place::Beside { x, y, pointer });
        // A row as wide as the window has no room beside it.
        assert_eq!(
            beside([240, 70, 1280, 142]),
            Place::Under { x: 288, y: 154 }
        );
        assert_eq!(place(None, window, 150), Place::Alone);
    }
}
