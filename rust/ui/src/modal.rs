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

/// For a box that is no dialog: when the calling component goes away together with the focus, the
/// element that had it before gets it back.
pub fn return_focus() {
    let before = StoredValue::new_local(document().active_element());
    on_cleanup(move || {
        let before = before.try_get_value().flatten();
        crate::app::soon(move || {
            // Somebody may have gone on elsewhere meanwhile.
            let now = document().active_element();
            let lost = now.is_none_or(|now| now.tag_name() == "BODY");
            if let Some(before) = before.filter(|_| lost) {
                let _ = before.unchecked_into::<web_sys::HtmlElement>().focus();
            }
        });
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

/// The window with the tabs around a `Modal`. It has the frame, the way out and one title for all,
/// so the `Modal` inside is only its content and says here what the window may do.
#[derive(Clone, Copy)]
pub struct Frame {
    busy: RwSignal<Signal<bool>>,
    leave: RwSignal<Callback<()>>,
}

impl Frame {
    pub fn new(leave: Callback<()>) -> Self {
        Self {
            busy: RwSignal::new(Signal::stored(false)),
            leave: RwSignal::new(leave),
        }
    }

    pub fn busy(self) -> bool {
        // The content of the tab before may be gone already.
        self.busy.get().try_get().unwrap_or(false)
    }

    pub fn leave(self) {
        self.leave.get_untracked().run(());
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
    if let Some(frame) = use_context::<Frame>() {
        frame.busy.set(busy);
        frame.leave.set(leave);
        return view! { <div class=format!("compose {class}")>{children()}</div> }.into_any();
    }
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
    .into_any()
}
