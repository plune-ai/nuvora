//! The window with everything that is set up once, a tab for each, and the first of the tabs:
//! what a person can choose about the app itself. A choice counts at once.

use crate::{
    accounts::Window,
    app::{Mail, soon},
    host,
    icons::{Glyph, Icon},
    modal::{Dialog, Frame, Modal},
    theme::{ACCENTS, Accent, Theme},
    updates::Version,
};
use leptos::{
    context::Provider, ev::KeyboardEvent, html, prelude::*, task::spawn_local, wasm_bindgen::JsCast,
};
use nuvora_core::view::Settings;
use std::cell::Cell;

const TABS: [(Window, Icon, &str); 12] = [
    (Window::Settings, Icon::Settings, "General"),
    (Window::List, Icon::User, "Accounts"),
    (Window::Assistant, Icon::Sparkles, "Assistant"),
    (Window::Agents, Icon::Terminal, "Agents"),
    (Window::Contacts, Icon::People, "Contacts"),
    (Window::Rules, Icon::Filter, "Rules"),
    (Window::Signatures, Icon::Pen, "Signatures"),
    (Window::Templates, Icon::File, "Templates"),
    (Window::Apps, Icon::Monitor, "Apps"),
    (Window::Backup, Icon::Box, "Backup"),
    (Window::Keys, Icon::Keyboard, "Shortcuts"),
    (Window::Help, Icon::Info, "Help"),
];

/// Where a key goes from the tab `at`. The row is a ring.
fn step(key: &str, at: usize) -> Option<usize> {
    let count = TABS.len();
    match key {
        "ArrowRight" => Some((at + 1) % count),
        "ArrowLeft" => Some((at + count - 1) % count),
        "Home" => Some(0),
        "End" => Some(count - 1),
        _ => None,
    }
}

fn tab_id(name: &str) -> String {
    format!("settings-{}", name.to_lowercase())
}

/// The frame with the tabs. `children` is what the chosen one shows.
#[component]
pub fn Tabs(mail: Mail, #[prop(into)] leave: Callback<()>, children: Children) -> impl IntoView {
    let frame = Frame::new(leave);
    let busy = Signal::derive(move || frame.busy());
    let at = Memo::new(move |_| {
        let window = match mail.window.get() {
            Window::Add => Window::List,
            window => window,
        };
        TABS.iter().position(|tab| tab.0 == window).unwrap_or(0)
    });
    let go = move |to: usize| {
        if !busy.get_untracked() {
            mail.window.set(TABS[to].0);
        }
    };
    let press = move |event: KeyboardEvent| {
        let Some(to) = step(&event.key(), at.get_untracked()) else {
            return;
        };
        event.prevent_default();
        go(to);
        focus(document().get_element_by_id(&tab_id(TABS[at.get_untracked()].2)));
    };
    // A button that opens something else goes away with the focus. Without this the next key would
    // start from nowhere.
    let panel = NodeRef::<html::Div>::new();
    Effect::watch(
        move || mail.window.get(),
        move |_, _, _| {
            soon(move || {
                let lost = document()
                    .active_element()
                    .is_none_or(|element| element.tag_name() == "BODY");
                if let Some(panel) = panel.get_untracked().filter(|_| lost) {
                    let _ = panel.focus();
                }
            });
        },
        false,
    );
    let tabs = TABS
        .into_iter()
        .enumerate()
        .map(move |(index, (_, icon, name))| {
            let chosen = Memo::new(move |_| at.get() == index);
            view! {
                <button
                    type="button"
                    role="tab"
                    id=tab_id(name)
                    class="settings__tab"
                    aria-selected=move || chosen.get().to_string()
                    aria-controls="settings-panel"
                    tabindex=move || if chosen.get() { "0" } else { "-1" }
                    autofocus=chosen.get_untracked()
                    on:click=move |_| go(index)
                >
                    <Glyph icon size=20 />
                    {name}
                </button>
            }
        });
    view! {
        <Dialog label="Settings" busy leave=move |()| frame.leave()>
            <section class="compose settings">
                <header class="compose__header">
                    <Glyph icon=Icon::Settings size=18 class="settings__mark" />
                    <span class="compose__title">"Settings"</span>
                    <button
                        type="button"
                        class="compose__close"
                        aria-label="Close"
                        disabled=busy
                        on:click=move |_| frame.leave()
                    >
                        <Glyph icon=Icon::Close size=15 />
                    </button>
                </header>
                <div class="settings__tabs" role="tablist" aria-label="Settings" on:keydown=press>
                    {tabs.collect_view()}
                </div>
                <div
                    id="settings-panel"
                    class="settings__panel"
                    role="tabpanel"
                    aria-labelledby=move || tab_id(TABS[at.get()].2)
                    tabindex="-1"
                    node_ref=panel
                >
                    <Provider value=frame>{children()}</Provider>
                </div>
            </section>
        </Dialog>
    }
}

pub fn focus(element: Option<web_sys::Element>) {
    if let Some(element) = element {
        let _ = element.unchecked_into::<web_sys::HtmlElement>().focus();
    }
}

// One save at a time, and the next one has the newest choices: the core runs commands side by
// side, so an older one could land last. This outlives the window, which may close at once.
thread_local! {
    static NEXT: Cell<Option<Settings>> = const { Cell::new(None) };
    static SAVING: Cell<bool> = const { Cell::new(false) };
}

#[component]
pub fn General(
    mail: Mail,
    theme: RwSignal<Theme>,
    #[prop(into)] leave: Callback<()>,
) -> impl IntoView {
    // With them, whether this system has a tray.
    let known = RwSignal::new(None::<(Settings, bool)>);
    let error = RwSignal::new(None::<String>);
    spawn_local(async move {
        match host::settings().await {
            Ok(settings) => known.set(Some(settings)),
            Err(why) => error.set(Some(why)),
        }
    });
    let change = move |change: &dyn Fn(&mut Settings)| {
        let Some((before, tray)) = known.get_untracked() else {
            return;
        };
        let mut settings = before.clone();
        change(&mut settings);
        known.set(Some((settings.clone(), tray)));
        error.set(None);
        NEXT.set(Some(settings));
        if SAVING.replace(true) {
            return;
        }
        spawn_local(async move {
            let mut kept = before;
            while let Some(settings) = NEXT.take() {
                match host::save_settings(settings.clone()).await {
                    Ok(()) => kept = settings,
                    // The window may be gone by now.
                    Err(why) => {
                        NEXT.set(None);
                        known.try_set(Some((kept.clone(), tray)));
                        error.try_set(Some(why));
                    }
                }
            }
            SAVING.set(false);
        });
    };
    let choose =
        move |set: fn(&mut Settings, bool), on: bool| change(&|settings| set(settings, on));
    let get = move |read: fn(&Settings) -> bool| {
        Signal::derive(move || known.get().is_some_and(|(settings, _)| read(&settings)))
    };
    let tray = Signal::derive(move || known.get().is_none_or(|(_, tray)| tray));
    let summary = get(|settings| settings.summary);
    let keep_running = get(|settings| settings.keep_running);
    let accent = expect_context::<RwSignal<Accent>>();
    view! {
        <Modal title="General" class="settings-modal" leave>
            <div class="compose__form settings-modal__body">
                <Choice
                    name="Keep running when the window is closed"
                    text="Nuvora stays in the tray and goes on receiving mail. To quit, use the menu \
                          of the tray icon."
                    // Without a tray the window closes for good, whatever was chosen before.
                    on=Signal::derive(move || tray.get() && keep_running.get())
                    disabled=Signal::derive(move || known.get().is_none() || !tray.get())
                    faint=Signal::derive(move || !tray.get())
                    choose=move |on| choose(|settings, on| settings.keep_running = on, on)
                />
                {move || (!tray.get()).then(|| view! {
                    <p class="settings-modal__note" role="note">
                        <Glyph icon=Icon::Alert size=16 />
                        "The tray is not available on this system, so closing the window quits \
                         Nuvora."
                    </p>
                })}
                <hr class="settings-modal__line" />
                <Choice
                    name="Notify about new mail"
                    text="Only while you are not looking at the Nuvora window."
                    on=get(|settings| settings.notify)
                    disabled=Signal::derive(move || known.get().is_none())
                    choose=move |on| choose(|settings, on| settings.notify = on, on)
                />
                <hr class="settings-modal__line" />
                <div class="settings-modal__pair">
                    <Choice
                        name="A summary once a day"
                        text="For example: “8 unread, 2 without a reply, 1 event today”. It is \
                              made on this computer."
                        on=summary
                        disabled=Signal::derive(move || known.get().is_none())
                        choose=move |on| choose(|settings, on| settings.summary = on, on)
                    />
                    <Show when=move || summary.get()>
                        <input
                            type="time"
                            class="settings-modal__time"
                            aria-label="Time of the summary"
                            required
                            prop:value=move || known.with(|known| {
                                let at = known.as_ref().map_or(0, |known| known.0.summary_at);
                                format!("{:02}:{:02}", at / 60, at % 60)
                            })
                            on:change:target=move |event| {
                                if let Some(at) = minutes(&event.target().value()) {
                                    change(&|settings| settings.summary_at = at);
                                }
                            }
                        />
                    </Show>
                </div>
                <hr class="settings-modal__line" />
                <div class="settings-modal__choice settings-modal__choice--theme">
                    <span class="settings-modal__copy">
                        <span class="settings-modal__name">"Theme"</span>
                        <span class="settings-modal__text">
                            "The system theme follows your computer."
                        </span>
                    </span>
                    <div class="cal-seg" role="group" aria-label="Theme">
                        {[Theme::System, Theme::Light, Theme::Dark].map(|choice| view! {
                            <button
                                type="button"
                                class="cal-seg__btn"
                                class=("cal-seg__btn--active", move || theme.get() == choice)
                                aria-pressed=move || (theme.get() == choice).to_string()
                                on:click=move |_| theme.set(choice)
                            >
                                {choice.name()}
                            </button>
                        }).collect_view()}
                    </div>
                </div>
                <hr class="settings-modal__line" />
                <div class="settings-modal__choice settings-modal__choice--theme">
                    <span class="settings-modal__copy">
                        <span class="settings-modal__name">"Accent colour"</span>
                        <span class="settings-modal__text">
                            "For buttons, links and what is selected."
                        </span>
                    </span>
                    <div class="swatches" role="group" aria-label="Accent colour">
                        {ACCENTS.map(|choice| view! {
                            <button
                                type="button"
                                class="swatch"
                                data-accent=choice.0
                                title=choice.0
                                aria-label=choice.0
                                aria-pressed=move || (accent.get() == choice).to_string()
                                on:click=move |_| accent.set(choice)
                            ></button>
                        }).collect_view()}
                    </div>
                </div>
                <hr class="settings-modal__line" />
                <Choice
                    name="Look for updates"
                    text="Once a day Nuvora asks GitHub for the newest version. Nothing from your \
                          mail is sent."
                    on=get(|settings| settings.updates)
                    disabled=Signal::derive(move || known.get().is_none())
                    choose=move |on| choose(|settings, on| settings.updates = on, on)
                />
                <hr class="settings-modal__line" />
                <Version mail />
                {move || error.get().map(|why| view! {
                    <p class="compose__error" role="alert">{why}</p>
                })}
            </div>
        </Modal>
    }
}

/// The value of an `<input type="time">`, in minutes after midnight.
fn minutes(value: &str) -> Option<u32> {
    let mut parts = value.split(':').map(|part| part.parse::<u32>().ok());
    Some(parts.next()?? * 60 + parts.next()??)
}

#[component]
pub fn Choice(
    name: &'static str,
    #[prop(into)] text: Signal<&'static str>,
    #[prop(into)] on: Signal<bool>,
    #[prop(into)] disabled: Signal<bool>,
    #[prop(into, default = Signal::stored(false))] faint: Signal<bool>,
    #[prop(into)] choose: Callback<bool>,
) -> impl IntoView {
    view! {
        <label class="settings-modal__choice" class=("settings-modal__choice--faint", faint)>
            <span class="settings-modal__copy">
                <span class="settings-modal__name">{name}</span>
                <span class="settings-modal__text">{text}</span>
            </span>
            <input
                type="checkbox"
                role="switch"
                class="switch"
                prop:checked=on
                disabled=disabled
                on:change:target=move |event| choose.run(event.target().checked())
            />
        </label>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_time_is_read_with_and_without_seconds() {
        assert_eq!(minutes("08:30"), Some(510));
        assert_eq!(minutes("23:59:00"), Some(1439));
        assert_eq!(minutes(""), None);
    }

    #[test]
    fn the_keys_go_round_the_tabs() {
        assert_eq!(step("ArrowRight", 0), Some(1));
        assert_eq!(step("ArrowRight", TABS.len() - 1), Some(0));
        assert_eq!(step("ArrowLeft", 0), Some(TABS.len() - 1));
        assert_eq!(step("End", 3), Some(TABS.len() - 1));
        assert_eq!(step("Home", 3), Some(0));
        assert_eq!(step("Enter", 3), None);
    }
}
