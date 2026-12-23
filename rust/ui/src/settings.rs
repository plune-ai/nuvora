//! What a person can choose about the app itself. A choice counts at once.

use crate::{
    host,
    icons::{Glyph, Icon},
    modal::Modal,
};
use leptos::{prelude::*, task::spawn_local};
use nuvora_core::view::Settings;

#[component]
pub fn SettingsWindow(#[prop(into)] leave: Callback<()>) -> impl IntoView {
    // With them, whether this system has a tray.
    let known = RwSignal::new(None::<(Settings, bool)>);
    let error = RwSignal::new(None::<String>);
    spawn_local(async move {
        match host::settings().await {
            Ok(settings) => known.set(Some(settings)),
            Err(why) => error.set(Some(why)),
        }
    });
    let choose = move |change: fn(&mut Settings, bool), on: bool| {
        let Some((before, tray)) = known.get_untracked() else {
            return;
        };
        let mut settings = before;
        change(&mut settings, on);
        known.set(Some((settings, tray)));
        error.set(None);
        spawn_local(async move {
            if let Err(why) = host::save_settings(settings).await {
                known.set(Some((before, tray)));
                error.set(Some(why));
            }
        });
    };
    let get = move |read: fn(&Settings) -> bool| {
        Signal::derive(move || known.get().is_some_and(|(settings, _)| read(&settings)))
    };
    let tray = Signal::derive(move || known.get().is_none_or(|(_, tray)| tray));
    let keep_running = get(|settings| settings.keep_running);
    view! {
        <Modal title="Settings" class="settings-modal" leave>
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
                {move || error.get().map(|why| view! {
                    <p class="compose__error" role="alert">{why}</p>
                })}
            </div>
        </Modal>
    }
}

#[component]
fn Choice(
    name: &'static str,
    text: &'static str,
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
