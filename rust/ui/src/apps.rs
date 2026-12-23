//! Web apps: their places in the sidebar and the window that manages them.

use crate::{
    app::Mail,
    host,
    icons::{Glyph, Icon, IconButton},
    modal::{Modal, focused},
    sidebar,
};
use leptos::{prelude::*, task::spawn_local};
use nuvora_core::view::WebApp;

impl Mail {
    pub fn load_apps(self) {
        self.run(async move {
            self.apps.set(host::apps().await?);
            Ok(())
        });
    }
}

/// The known apps have line icons. A person's own app has what they typed, or its first letter.
fn picture(app: &WebApp) -> AnyView {
    let icon = match app.icon.as_str() {
        "hash" => Icon::Hash,
        "send" => Icon::Send,
        "messageCircle" => Icon::Bubble,
        "triangle" => Icon::Triangle,
        "squareCheck" => Icon::Done,
        "trello" => Icon::Board,
        text => {
            let text = match text.is_empty() {
                true => app.name.chars().take(1).collect(),
                false => text.to_owned(),
            };
            return view! {
                <span class="sidebar__square sidebar__square--app" aria-hidden="true">{text}</span>
            }
            .into_any();
        }
    };
    view! { <Glyph icon class="sidebar__icon" /> }.into_any()
}

/// The apps that are switched on.
#[component]
pub fn Apps(mail: Mail) -> impl IntoView {
    let shown = Memo::new(move |_| {
        let mut apps = mail.apps.get();
        apps.retain(|app| app.enabled);
        apps
    });
    let item = move |app: WebApp| {
        let id = StoredValue::new(app.id.clone().unwrap_or_default());
        let unread = Memo::new(move |_| {
            mail.app_unread
                .with(|unread| id.with_value(|id| unread.get(id).copied().unwrap_or(0)))
        });
        let name = app.name.clone();
        let tip = StoredValue::new(app.name.clone());
        let open = move |_| {
            mail.run(async move { host::open_app(id.get_value()).await });
        };
        view! {
            <button
                type="button"
                class="sidebar__item"
                aria-label=move || {
                    (unread.get() > 0).then(|| format!("{name}, {} unread", unread.get()))
                }
                title=move || sidebar::tip(mail, || tip.get_value())
                on:click=open
            >
                {picture(&app)}
                <span class="sidebar__label">{app.name.clone()}</span>
                {move || (unread.get() > 0).then(|| view! {
                    <span class="sidebar__badge">{unread.get()}</span>
                })}
            </button>
        }
    };
    move || {
        let apps = shown.get();
        (!apps.is_empty()).then(|| {
            view! {
                <div class="sidebar__title sidebar__title--section">"Apps"</div>
                {apps.into_iter().map(item).collect_view()}
            }
        })
    }
}

#[component]
pub fn AppsWindow(mail: Mail, #[prop(into)] leave: Callback<()>) -> impl IntoView {
    let editing = RwSignal::new(None::<WebApp>);
    let error = RwSignal::new(None::<String>);
    let run = move |action: host::Pending| {
        spawn_local(async move {
            let done = action.await;
            if done.is_ok() {
                editing.set(None);
            }
            error.set(done.err());
            mail.load_apps();
        });
    };
    let save = move |app: WebApp| run(Box::pin(host::save_app(app)));
    let edit = move |app: WebApp| {
        error.set(None);
        editing.set(Some(app));
    };
    let item = move |app: WebApp| {
        let (switched, edited) = (app.clone(), app.clone());
        let id = app.id.clone().unwrap_or_default();
        view! {
            <li class="rules__item">
                <label class="rules__toggle">
                    <input
                        type="checkbox"
                        aria-label=format!("Show {}", app.name)
                        prop:checked=app.enabled
                        on:change:target=move |event| save(WebApp {
                            enabled: event.target().checked(),
                            ..switched.clone()
                        })
                    />
                </label>
                {picture(&app)}
                <span class="rules__item-body">
                    <span class="rules__item-name">{app.name.clone()}</span>
                    <span class="rules__item-summary">{app.url.clone()}</span>
                </span>
                {(!app.built_in).then(|| view! {
                    <span class="rules__item-actions">
                        <IconButton
                            tip="Edit"
                            icon=Icon::Pen
                            on:click=move |_| edit(edited.clone())
                        />
                        <IconButton
                            tip="Delete"
                            icon=Icon::Trash
                            class="icon-btn icon-btn--danger"
                            on:click=move |_| run(Box::pin(host::delete_app(id.clone())))
                        />
                    </span>
                })}
            </li>
        }
    };
    view! {
        <Modal title="Apps" class="rules" leave>
            {move || error.get().map(|why| view! {
                <p class="compose__error" role="alert">{why}</p>
            })}
            {move || match editing.get() {
                Some(app) => view! {
                    <Editor app save=Callback::new(save) cancel=move |()| {
                        error.set(None);
                        editing.set(None);
                    } />
                }
                .into_any(),
                None => view! {
                    <div class="rules__list-wrap">
                        <p class="rules__status">
                            "An app opens in its own window and signs in on its own. It sees neither your mail nor the other apps, and cannot use the camera or the microphone."
                        </p>
                        <ul class="rules__list">
                            {move || mail.apps.get().into_iter().map(item).collect_view()}
                        </ul>
                        <footer class="compose__footer">
                            <button
                                type="button"
                                class="compose__attach"
                                on:click=move |_| edit(WebApp {
                                    enabled: true,
                                    ..WebApp::default()
                                })
                            >
                                "+ Add app"
                            </button>
                        </footer>
                    </div>
                }
                .into_any(),
            }}
        </Modal>
    }
}

#[component]
fn Editor(
    app: WebApp,
    save: Callback<WebApp>,
    #[prop(into)] cancel: Callback<()>,
) -> impl IntoView {
    let first = app.clone();
    let draft = StoredValue::new(app);
    view! {
        <form
            class="rules__editor"
            on:submit=move |event| {
                event.prevent_default();
                save.run(draft.get_value());
            }
        >
            <label class="compose__field">
                <span class="compose__label">"Name"</span>
                <input
                    class="compose__input"
                    value=first.name
                    use:focused
                    on:input:target=move |event| {
                        draft.update_value(|draft| draft.name = event.target().value());
                    }
                />
            </label>
            <label class="compose__field">
                <span class="compose__label">"Address"</span>
                <input
                    class="compose__input"
                    placeholder="https://app.example.com"
                    value=first.url
                    on:input:target=move |event| {
                        draft.update_value(|draft| draft.url = event.target().value());
                    }
                />
            </label>
            <label class="compose__field">
                <span class="compose__label">"Icon"</span>
                <input
                    class="compose__input"
                    placeholder="A letter or an emoji"
                    maxlength="8"
                    value=first.icon
                    on:input:target=move |event| {
                        draft.update_value(|draft| draft.icon = event.target().value());
                    }
                />
            </label>
            <footer class="compose__footer">
                <span class="compose__spacer"></span>
                <button type="button" class="compose__cancel" on:click=move |_| cancel.run(())>
                    "Cancel"
                </button>
                <button type="submit" class="compose__send">"Save app"</button>
            </footer>
        </form>
    }
}
