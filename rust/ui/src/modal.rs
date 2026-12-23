//! A window over the mail: the browser's own modal dialog. It keeps the focus inside, puts the
//! mail behind out of reach, and gives the focus back when it goes away.

use crate::icons::{Glyph, Icon};
use leptos::{html, prelude::*, wasm_bindgen::JsCast};

/// `use:focused`: the element takes the focus when it comes into a dialog that is already open.
/// The browser looks at `autofocus` only when the dialog opens.
pub fn focused(element: web_sys::Element) {
    crate::app::soon(move || {
        let _ = element.unchecked_into::<web_sys::HtmlElement>().focus();
    });
}

/// The dialog itself, without a look of its own.
#[component]
pub fn Dialog(
    /// What a screen reader calls it.
    #[prop(into)]
    label: Signal<&'static str>,
    #[prop(default = "compose-overlay")] class: &'static str,
    /// Nothing can be closed now.
    #[prop(into, default = Signal::stored(false))]
    busy: Signal<bool>,
    /// The person wants to leave with `Escape`.
    #[prop(into)]
    leave: Callback<()>,
    children: Children,
) -> impl IntoView {
    let dialog = NodeRef::<html::Dialog>::new();
    dialog.on_load(|dialog| {
        crate::app::soon(move || {
            let _ = dialog.show_modal();
        });
    });
    on_cleanup(move || {
        if let Some(dialog) = dialog.get_untracked() {
            dialog.close();
        }
    });
    view! {
        <dialog
            class=class
            aria-label=label
            node_ref=dialog
            on:cancel=move |event: web_sys::Event| {
                event.prevent_default();
                if !busy.get_untracked() {
                    leave.run(());
                }
            }
        >
            {children()}
        </dialog>
    }
}

#[component]
pub fn Modal(
    #[prop(into)] title: Signal<&'static str>,
    /// Classes of the box besides `compose`.
    #[prop(default = "")]
    class: &'static str,
    /// Nothing can be closed now.
    #[prop(into, default = Signal::stored(false))]
    busy: Signal<bool>,
    /// The person wants to leave: the close button or `Escape`.
    #[prop(into)]
    leave: Callback<()>,
    children: Children,
) -> impl IntoView {
    view! {
        <Dialog label=title busy leave>
            <section class=format!("compose {class}")>
                <header class="compose__header">
                    <span class="compose__title">{title}</span>
                    <button
                        type="button"
                        class="compose__close"
                        aria-label="Close"
                        disabled=busy
                        on:click=move |_| leave.run(())
                    >
                        <Glyph icon=Icon::Close size=15 />
                    </button>
                </header>
                {children()}
            </section>
        </Dialog>
    }
}
