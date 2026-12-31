//! The window with the signatures of every account.

use crate::{
    app::{Mail, soon},
    format, host,
    icons::{Icon, IconButton},
    modal::{Modal, focused},
};
use leptos::{ev, html, prelude::*, task::spawn_local};
use nuvora_core::view::Signature;
use wasm_bindgen::JsCast;

impl Mail {
    pub fn load_signatures(self) {
        self.run(async move {
            self.signatures.set(host::signatures().await?);
            Ok(())
        });
    }
}

#[component]
pub fn SignaturesWindow(mail: Mail, #[prop(into)] leave: Callback<()>) -> impl IntoView {
    let editing = RwSignal::new(None::<Signature>);
    let error = RwSignal::new(None::<String>);
    let run = move |action: host::Pending| {
        spawn_local(async move {
            let done = action.await;
            if done.is_ok() {
                editing.set(None);
            }
            error.set(done.err());
            mail.load_signatures();
        });
    };
    let save = move |signature: Signature| {
        run(Box::pin(
            async move { host::save_signature(signature).await },
        ));
    };
    let add = move |_| {
        let accounts = mail.accounts.get_untracked().unwrap_or_default();
        error.set(None);
        editing.set(accounts.first().map(|account| Signature {
            account_id: account.id,
            ..Signature::default()
        }));
    };
    let email = move |id: i64| {
        mail.accounts.with(|accounts| {
            let account = accounts.iter().flatten().find(|account| account.id == id);
            account.map(format::account_name).unwrap_or_default()
        })
    };
    let item = move |signature: Signature| {
        let first = signature.text.lines().next().unwrap_or_default();
        let summary = format!("{} — {first}", email(signature.account_id));
        let name = match signature.is_default {
            true => format!("{} · default", signature.name),
            false => signature.name.clone(),
        };
        let id = signature.id;
        let edited = signature.clone();
        let called = signature.name.clone();
        view! {
            <li class="rules__item">
                <span class="rules__item-body">
                    <span class="rules__item-name">{name}</span>
                    <span class="rules__item-summary">{summary}</span>
                </span>
                <span class="rules__item-actions">
                    {(!signature.is_default).then(|| view! {
                        <IconButton
                            tip="Make default"
                            label=format!("Make {called} default")
                            icon=Icon::Star
                            on:click=move |_| save(Signature {
                                is_default: true,
                                ..signature.clone()
                            })
                        />
                    })}
                    <IconButton
                        tip="Edit"
                        label=format!("Edit {called}")
                        icon=Icon::Pen
                        on:click=move |_| {
                            error.set(None);
                            editing.set(Some(edited.clone()));
                        }
                    />
                    <IconButton
                        tip="Delete"
                        icon=Icon::Trash
                        class="icon-btn icon-btn--danger"
                        label=format!("Delete {called}")
                        on:click=move |_| if let Some(id) = id {
                            run(Box::pin(host::delete_signature(id)));
                        }
                    />
                </span>
            </li>
        }
    };
    view! {
        <Modal title="Signatures" class="rules" leave>
            {move || error.get().map(|why| view! {
                <p class="compose__error" role="alert">{why}</p>
            })}
            {move || match editing.get() {
                Some(signature) => view! {
                    <Editor
                        mail
                        signature
                        save=Callback::new(save)
                        cancel=move |()| editing.set(None)
                    />
                }
                .into_any(),
                None => view! {
                    <div class="rules__list-wrap">
                        <ul class="rules__list">
                            {move || {
                                let list = mail.signatures.get();
                                match list.is_empty() {
                                    true => view! {
                                        <li class="msg-list__empty">"No signatures yet."</li>
                                    }
                                    .into_any(),
                                    false => {
                                        list.into_iter().map(item).collect_view().into_any()
                                    }
                                }
                            }}
                        </ul>
                        <footer class="compose__footer">
                            <button type="button" class="compose__attach" on:click=add>
                                "+ New signature"
                            </button>
                        </footer>
                    </div>
                }
                .into_any(),
            }}
        </Modal>
    }
}

/// The browser's own editing of formatted text. The host cleans what comes out of it.
#[component]
fn Editor(
    mail: Mail,
    signature: Signature,
    save: Callback<Signature>,
    #[prop(into)] cancel: Callback<()>,
) -> impl IntoView {
    let surface = NodeRef::<html::Div>::new();
    let first = StoredValue::new(signature.clone());
    let draft = RwSignal::new(signature);
    // Which address is asked for: a link or an image; and where it goes.
    let asked = RwSignal::new(None::<&'static str>);
    let place = StoredValue::new_local(None::<web_sys::Range>);

    surface.on_load(move |surface| {
        surface.set_inner_html(&first.with_value(|first| first.html.clone()));
    });
    let read = move || {
        if let Some(surface) = surface.get_untracked() {
            draft.update(|draft| {
                draft.html = surface.inner_html();
                // With line breaks, but WebKit gives nothing while the window has no size.
                draft.text = Some(surface.inner_text())
                    .filter(|text| !text.trim().is_empty())
                    .or_else(|| surface.text_content())
                    .unwrap_or_default();
            });
        }
    };
    let format = move |command: &str, value: &str| {
        if let Some(surface) = surface.get_untracked() {
            let _ = surface.focus();
        }
        // Deprecated, but nothing replaces it, and every engine here has it.
        let page = document().unchecked_into::<web_sys::HtmlDocument>();
        let _ = page.exec_command_with_show_ui_and_value(command, false, value);
        read();
    };
    let selection = || window().get_selection().ok().flatten();
    let ask = move |command: &'static str| {
        // The field for the address takes the selection away.
        place.set_value(selection().and_then(|selection| selection.get_range_at(0).ok()));
        asked.set(Some(command));
    };
    let answer = move |address: String| {
        let Some(command) = asked.get_untracked() else {
            return;
        };
        asked.set(None);
        if let Some(surface) = surface.get_untracked() {
            let _ = surface.focus();
        }
        if let Some((selection, place)) = selection().zip(place.get_value()) {
            let _ = selection.remove_all_ranges();
            let _ = selection.add_range(&place);
        }
        if is_address(command, address.trim()) {
            format(command, address.trim());
        }
    };
    let tool = move |label: &'static str, command: &'static str| {
        view! {
            <button
                type="button"
                // The text keeps its selection.
                on:mousedown=move |event| event.prevent_default()
                on:click=move |_| match command {
                    "createLink" | "insertImage" => ask(command),
                    _ => format(command, ""),
                }
            >
                {label}
            </button>
        }
    };
    let account = first.with_value(|first| first.account_id);
    let accounts = mail.accounts.get_untracked().unwrap_or_default();
    let accounts = accounts
        .into_iter()
        .map(|known| {
            view! {
                <option value=known.id selected=known.id == account>
                    {format::account_name(&known)}
                </option>
            }
        })
        .collect_view();
    view! {
        <div class="rules__editor">
            <label class="compose__field">
                <span class="compose__label">"Name"</span>
                <input
                    class="compose__input"
                    placeholder="Untitled signature"
                    value=first.with_value(|first| first.name.clone())
                    use:focused
                    on:input:target=move |event| {
                        let name = event.target().value();
                        draft.update(|draft| draft.name = name);
                    }
                />
            </label>
            <label class="compose__field">
                <span class="compose__label">"Account"</span>
                <select
                    class="compose__input"
                    on:change:target=move |event| {
                        if let Ok(id) = event.target().value().parse() {
                            draft.update(|draft| draft.account_id = id);
                        }
                    }
                >
                    {accounts}
                </select>
            </label>
            <div class="sig-editor">
                <div class="sig-editor__toolbar" role="toolbar" aria-label="Signature formatting">
                    {tool("Bold", "bold")}
                    {tool("Italic", "italic")}
                    {tool("Underline", "underline")}
                    {tool("Link", "createLink")}
                    {tool("Image", "insertImage")}
                    {tool("Clear", "removeFormat")}
                    {move || asked.get().map(|command| {
                        let (label, hint) = match command {
                            "createLink" => ("Link address", "https:// or mailto:"),
                            _ => ("Image address", "https://"),
                        };
                        let field = NodeRef::<html::Input>::new();
                        field.on_load(|field| soon(move || {
                            let _ = field.focus();
                        }));
                        view! {
                            <input
                                class="sig-editor__url"
                                aria-label=label
                                placeholder=hint
                                node_ref=field
                                on:keydown:target=move |event| match event.key().as_str() {
                                    "Enter" => {
                                        event.prevent_default();
                                        answer(event.target().value());
                                    }
                                    "Escape" => {
                                        event.prevent_default();
                                        asked.set(None);
                                    }
                                    _ => {}
                                }
                            />
                        }
                    })}
                </div>
                <div
                    class="sig-editor__surface compose__body"
                    contenteditable="true"
                    role="textbox"
                    aria-multiline="true"
                    aria-label="Signature content"
                    node_ref=surface
                    on:input=move |_| read()
                    // Only text: a signature must not bring a picture or a link by accident.
                    on:paste=move |event: ev::ClipboardEvent| {
                        event.prevent_default();
                        let text = event.clipboard_data();
                        let text = text.and_then(|data| data.get_data("text/plain").ok());
                        format("insertText", &text.unwrap_or_default());
                    }
                ></div>
            </div>
            <label class="rules__toggle">
                <input
                    type="checkbox"
                    checked=first.with_value(|first| first.is_default)
                    on:change:target=move |event| {
                        let on = event.target().checked();
                        draft.update(|draft| draft.is_default = on);
                    }
                />
                <span>"Start new messages of this account with it"</span>
            </label>
            <footer class="compose__footer">
                <span class="compose__spacer"></span>
                <button type="button" class="compose__cancel" on:click=move |_| cancel.run(())>
                    "Cancel"
                </button>
                <button
                    type="button"
                    class="compose__send"
                    on:click=move |_| save.run(draft.get_untracked())
                >
                    "Save signature"
                </button>
            </footer>
        </div>
    }
}

/// Mail goes to other people: a link may lead to a page or a mailbox, an image only to a page.
fn is_address(command: &str, address: &str) -> bool {
    let address = address.to_ascii_lowercase();
    let page = address.starts_with("https://") || address.starts_with("http://");
    page || (command == "createLink" && address.starts_with("mailto:"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_signature_leads_only_to_pages_and_mailboxes() {
        assert!(is_address("createLink", "HTTPS://example.test"));
        assert!(is_address("createLink", "mailto:a@example.test"));
        assert!(!is_address("insertImage", "mailto:a@example.test"));
        assert!(!is_address("createLink", "javascript:steal()"));
        assert!(!is_address("createLink", ""));
    }
}
