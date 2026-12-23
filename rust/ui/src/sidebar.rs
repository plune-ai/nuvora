//! Accounts with their folders and labels, the smart lanes and the theme.

use crate::{
    accounts::Window,
    app::{Mail, soon},
    apps::Apps,
    format,
    host::{self, Scope},
    icons::{Glyph, Icon},
    select::{Action, Choice, DRAGGED, Menu},
    theme::{self, Theme},
};
use leptos::{html, prelude::*};
use nuvora_core::view::{Lane, MailAccount, MailFolder, SendState, UnsentSend};

const LANES_KEY: &str = "nv-lanes";
const SLIM_KEY: &str = "nv-sidebar-slim";
const DEFAULT_LANES: [Lane; 7] = [
    Lane::Inbox,
    Lane::Today,
    Lane::Waiting,
    Lane::Drafts,
    Lane::Snoozed,
    Lane::Attachments,
    Lane::Newsletters,
];

pub fn lane_name(lane: Lane) -> (&'static str, Icon) {
    match lane {
        Lane::Inbox => ("Inbox", Icon::Inbox),
        Lane::Today => ("Today", Icon::Calendar),
        Lane::Waiting => ("Waiting", Icon::Clock),
        Lane::Sent => ("Sent", Icon::Send),
        Lane::Drafts => ("Drafts", Icon::File),
        Lane::Snoozed => ("Snoozed", Icon::AlarmClock),
        Lane::Mentions => ("Mentions", Icon::AtSign),
        Lane::Attachments => ("Attachments", Icon::Paperclip),
        Lane::Newsletters => ("Newsletters", Icon::Mail),
        Lane::Purchases => ("Purchases", Icon::ShoppingBag),
        Lane::Travel => ("Travel", Icon::Plane),
    }
}

/// The lanes a person keeps in the sidebar: a JSON list of names. An empty list is a choice too.
fn load_lanes() -> Vec<Lane> {
    let stored = theme::storage()
        .and_then(|storage| storage.get_item(LANES_KEY).ok().flatten())
        .and_then(|text| js_sys::JSON::parse(&text).ok())
        .and_then(|list| serde_wasm_bindgen::from_value::<Vec<String>>(list).ok());
    match stored {
        Some(names) => Lane::ALL
            .into_iter()
            .filter(|lane| names.contains(&key(*lane)))
            .collect(),
        None => DEFAULT_LANES.to_vec(),
    }
}

fn save_lanes(lanes: &[Lane]) {
    let names: Vec<_> = lanes
        .iter()
        .map(|lane| format!("\"{}\"", key(*lane)))
        .collect();
    if let Some(storage) = theme::storage() {
        let _ = storage.set_item(LANES_KEY, &format!("[{}]", names.join(",")));
    }
}

fn key(lane: Lane) -> String {
    lane_name(lane).0.to_lowercase()
}

pub fn load_slim() -> bool {
    theme::storage().is_some_and(|storage| storage.get_item(SLIM_KEY).ok().flatten().is_some())
}

fn save_slim(slim: bool) {
    let _ = theme::storage().map(|storage| match slim {
        true => storage.set_item(SLIM_KEY, "1"),
        false => storage.remove_item(SLIM_KEY),
    });
}

/// The name of a place, shown on hover only while the sidebar has no room for it.
pub fn tip(mail: Mail, name: impl Fn() -> String) -> Option<String> {
    mail.slim.get().then(name)
}

#[component]
pub fn Sidebar(mail: Mail, theme: RwSignal<Theme>) -> impl IntoView {
    let accounts = move || mail.accounts.get().unwrap_or_default();
    let unread = Signal::derive(move || accounts().iter().map(|account| account.unread).sum());
    // The badge counts only what waits for a person.
    let stuck = Signal::derive(move || {
        mail.unsent.with(|unsent| {
            let stuck =
                |send: &&UnsentSend| matches!(send.state, SendState::Failed | SendState::Unknown);
            i64::try_from(unsent.iter().filter(stuck).count()).unwrap_or(0)
        })
    });
    let pinned = RwSignal::new(load_lanes());
    let more = RwSignal::new(false);
    let lanes = move || match more.get() {
        true => Lane::ALL.to_vec(),
        false => pinned.get(),
    };
    let slim_name = move || match mail.slim.get() {
        true => "Show the names",
        false => "Only icons",
    };
    view! {
        <nav
            class="inbox-sidebar"
            class=("inbox-sidebar--open", mail.places)
            class=("inbox-sidebar--slim", mail.slim)
            aria-label="Accounts"
        >
            <div class="sidebar__top">
                <div class="sidebar__title">"Mailboxes"</div>
                <button
                    type="button"
                    class="sidebar__slim"
                    aria-label=slim_name
                    title=slim_name
                    on:click=move |_| {
                        mail.slim.update(|slim| *slim = !*slim);
                        save_slim(mail.slim.get_untracked());
                    }
                >
                    <Glyph icon=Icon::Panel size=17 />
                </button>
            </div>
            <Item mail scope=Scope::Inbox(None) label="All accounts" count=unread>
                <Glyph icon=Icon::Inbox class="sidebar__icon" />
            </Item>
            <For each=accounts key=|account| account.id let:account>
                <Account mail id=account.id />
            </For>

            <Item mail scope=Scope::Outbox label="Outbox" count=stuck counts="not sent">
                <Glyph icon=Icon::Send class="sidebar__icon" />
            </Item>
            <Item mail scope=Scope::Calendar label="Calendar" count=Signal::stored(0)>
                <Glyph icon=Icon::Calendar class="sidebar__icon" />
            </Item>
            <div class="sidebar__title sidebar__title--section">"Smart lanes"</div>
            <For each=lanes key=|lane| *lane let:lane>
                <div class="sidebar__lane">
                    <Item
                        mail
                        scope=Scope::Lane(lane)
                        label=lane_name(lane).0
                        count=Signal::derive(move || {
                            mail.counts.with(|counts| counts.get(&lane).copied().unwrap_or(0))
                        })
                    >
                        <Glyph icon=lane_name(lane).1 class="sidebar__icon" />
                    </Item>
                    <Show when=move || more.get()>
                        <Pin lane pinned />
                    </Show>
                </div>
            </For>
            <button
                type="button"
                class="sidebar__item sidebar__lane-more"
                aria-expanded=move || more.get().to_string()
                on:click=move |_| more.update(|open| *open = !*open)
            >
                <Glyph
                    icon=Signal::derive(move || match more.get() {
                        true => Icon::ChevronDown,
                        false => Icon::ChevronRight,
                    })
                    class="sidebar__icon"
                />
                <span class="sidebar__label">"More lanes"</span>
            </button>

            <Apps mail />

            <div class="sidebar__footer">
                {WINDOWS.map(|(window, icon, label)| view! {
                    <button
                        type="button"
                        class="sidebar__item"
                        title=move || tip(mail, || label.into())
                        on:click=move |_| mail.window.set(window)
                    >
                        <Glyph icon=icon class="sidebar__icon" />
                        <span class="sidebar__label">{label}</span>
                    </button>
                }).collect_view()}
                <button
                    type="button"
                    class="sidebar__item"
                    title=move || tip(mail, || theme.get().label().into())
                    on:click=move |_| theme.update(|theme| *theme = theme.next())
                >
                    <Glyph
                        icon=Signal::derive(move || theme.get().icon())
                        class="sidebar__icon"
                    />
                    <span class="sidebar__label">{move || theme.get().label()}</span>
                </button>
            </div>
        </nav>
    }
}

const WINDOWS: [(Window, Icon, &str); 12] = [
    (Window::List, Icon::User, "Accounts"),
    (Window::Add, Icon::Plus, "Add account…"),
    (Window::Contacts, Icon::People, "Contacts"),
    (Window::Rules, Icon::Filter, "Rules"),
    (Window::Signatures, Icon::Pen, "Signatures"),
    (Window::Templates, Icon::File, "Templates"),
    (Window::Apps, Icon::Monitor, "Apps…"),
    (Window::Import, Icon::Download, "Import…"),
    (Window::Backup, Icon::Box, "Backup…"),
    (Window::Keys, Icon::Keyboard, "Shortcuts"),
    (Window::Settings, Icon::Settings, "Settings"),
    (Window::Help, Icon::Info, "Help"),
];

/// One place to go to. The badge is a bare number, so a screen reader hears what it counts.
#[component]
fn Item(
    mail: Mail,
    scope: Scope,
    #[prop(into)] label: Signal<String>,
    #[prop(into)] count: Signal<i64>,
    #[prop(default = "unread")] counts: &'static str,
    children: Children,
) -> impl IntoView {
    let active = Memo::new(move |_| mail.scope.get() == scope);
    view! {
        <button
            type="button"
            class="sidebar__item"
            class=("sidebar__item--active", active)
            aria-current=move || active.get().then_some("true")
            title=move || tip(mail, || label.get())
            on:click=move |_| mail.show(scope)
        >
            {children()}
            <span class="sidebar__label">{label}</span>
            {move || {
                (count.get() > 0).then(|| view! {
                    <span
                        class="sidebar__badge"
                        role="img"
                        aria-label=format!("{} {counts}", count.get())
                    >
                        {count.get()}
                    </span>
                })
            }}
        </button>
    }
}

#[component]
fn Pin(lane: Lane, pinned: RwSignal<Vec<Lane>>) -> impl IntoView {
    let on = Memo::new(move |_| pinned.with(|lanes| lanes.contains(&lane)));
    let toggle = move |_| {
        pinned.update(|lanes| {
            *lanes = Lane::ALL
                .into_iter()
                .filter(|other| lanes.contains(other) != (*other == lane))
                .collect();
            save_lanes(lanes);
        });
    };
    view! {
        <button
            type="button"
            class="sidebar__lane-pin"
            aria-pressed=move || on.get().to_string()
            aria-label=move || match on.get() {
                true => format!("Unpin {} from the sidebar", lane_name(lane).0),
                false => format!("Pin {} to the sidebar", lane_name(lane).0),
            }
            on:click=toggle
        >
            <Glyph
                icon=Signal::derive(move || if on.get() { Icon::Check } else { Icon::Plus })
                size=14
            />
        </button>
    }
}

#[component]
fn Account(mail: Mail, id: i64) -> impl IntoView {
    let account = Memo::new(move |_| {
        mail.accounts.with(|accounts| {
            let mut accounts = accounts.iter().flatten();
            accounts.find(|account| account.id == id).cloned()
        })
    });
    let name = Signal::derive(move || {
        account.with(|account| {
            account
                .as_ref()
                .map(format::account_name)
                .unwrap_or_default()
        })
    });
    let count = Signal::derive(move || {
        account.with(|account| account.as_ref().map_or(0, |account| account.unread))
    });
    let owns = move |account: &MailAccount| match mail.scope.get() {
        Scope::Inbox(shown) => shown == Some(id),
        Scope::Folder(folder) => account.folders.iter().any(|own| own.id == folder),
        Scope::Label(label) => account.labels.iter().any(|own| own.id == label),
        Scope::Lane(_) | Scope::Outbox | Scope::Calendar => false,
    };
    let expanded = Memo::new(move |_| account.with(|account| account.as_ref().is_some_and(owns)));
    let folders = Signal::derive(move || {
        account
            .get()
            .map(|account| account.folders)
            .unwrap_or_default()
    });
    let labels = move || {
        account
            .get()
            .map(|account| account.labels)
            .unwrap_or_default()
    };
    view! {
        <div>
            <Item mail scope=Scope::Inbox(Some(id)) label=name count>
                <span class="sidebar__avatar" style=format::account_colour(id) aria-hidden="true">
                    {move || format::initial(&name.get())}
                </span>
            </Item>
            <Show when=move || expanded.get()>
                <div class="sidebar__folders">
                    <For each=move || folders.get() key=|folder| folder.id let:folder>
                        <Folder mail account=id id=folder.id folders />
                    </For>
                    <NewFolder mail account=id />
                    <Show when=move || !labels().is_empty()>
                        <div class="sidebar__labels">
                            <div class="sidebar__labels-title">"Labels"</div>
                            <For
                                each=labels
                                key=|label| (label.id, label.name.clone())
                                let:label
                            >
                                <button
                                    type="button"
                                    class="sidebar__labelrow"
                                    class=(
                                        "sidebar__labelrow--active",
                                        move || mail.scope.get() == Scope::Label(label.id),
                                    )
                                    aria-current=move || {
                                        (mail.scope.get() == Scope::Label(label.id))
                                            .then_some("true")
                                    }
                                    on:click=move |_| mail.show(Scope::Label(label.id))
                                >
                                    <span
                                        class="sidebar__label-dot"
                                        style=format::label_colour(&label.name)
                                        aria-hidden="true"
                                    ></span>
                                    <span class="sidebar__label-name">{label.name.clone()}</span>
                                </button>
                            </For>
                        </div>
                    </Show>
                </div>
            </Show>
        </div>
    }
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Edit {
    None,
    Rename,
    Delete,
}

/// A folder: a place to go to and a place to drop mail on. Its menu renames and deletes it.
#[component]
fn Folder(mail: Mail, account: i64, id: i64, folders: Signal<Vec<MailFolder>>) -> impl IntoView {
    let folder = Memo::new(move |_| {
        folders.with(|folders| folders.iter().find(|folder| folder.id == id).cloned())
    });
    let name = Memo::new(move |_| folder.get().map(|folder| folder.name).unwrap_or_default());
    let unread = Memo::new(move |_| folder.get().map_or(0, |folder| folder.unread));
    let active = Memo::new(move |_| mail.scope.get() == Scope::Folder(id));
    let (edit, over) = (RwSignal::new(Edit::None), RwSignal::new(false));
    let ours = |event: &web_sys::DragEvent| {
        let data = event.data_transfer()?;
        data.types().includes(&DRAGGED.into(), 0).then_some(data)
    };
    let delete = move |_| {
        edit.set(Edit::None);
        mail.run(async move {
            host::delete_folder(id).await?;
            if mail.scope.get_untracked() == Scope::Folder(id) {
                mail.show(Scope::Inbox(Some(account)));
            }
            mail.refresh();
            Ok(())
        });
    };
    let row = move || {
        view! {
            <button
                type="button"
                class="sidebar__folder"
                class=("sidebar__folder--active", active)
                class=("sidebar__folder--drag-over", over)
                aria-current=move || active.get().then_some("true")
                on:click=move |_| mail.show(Scope::Folder(id))
                on:contextmenu=move |event| {
                    let choices = vec![
                        Choice::new("Rename…", move || edit.set(Edit::Rename)),
                        Choice::new("Delete…", move || edit.set(Edit::Delete)).danger(),
                    ];
                    mail.menu.set(Some(Menu::at(&event, choices)));
                }
                on:dragover=move |event| {
                    if let Some(data) = ours(&event) {
                        event.prevent_default();
                        data.set_drop_effect("move");
                        over.set(true);
                    }
                }
                on:dragleave=move |_| over.set(false)
                on:drop=move |event| {
                    over.set(false);
                    if let Some(data) = ours(&event) {
                        event.prevent_default();
                        let message = data.get_data(DRAGGED).ok().and_then(|id| id.parse().ok());
                        if let Some(message) = message {
                            mail.apply(Action::Folder(id), mail.targets(message));
                        }
                    }
                }
            >
                <Glyph icon=Icon::Folder size=14 class="sidebar__icon" />
                <span class="sidebar__folder-name">{name}</span>
                {move || (unread.get() > 0).then(|| view! {
                    <span class="sidebar__folder-count">{unread}</span>
                })}
            </button>
        }
    };
    move || match edit.get() {
        Edit::None => row().into_any(),
        Edit::Rename => {
            let done = move |name: Option<String>| {
                edit.set(Edit::None);
                if let Some(name) = name {
                    mail.run(async move {
                        host::rename_folder(id, name).await?;
                        mail.refresh();
                        Ok(())
                    });
                }
            };
            view! { <FolderName name=name.get_untracked() done /> }.into_any()
        }
        Edit::Delete => view! {
            <div class="sidebar__folder-confirm" role="alert">
                <span class="sidebar__folder-confirm-text">
                    {format!("Delete “{}” and its mail?", name.get_untracked())}
                </span>
                <button
                    type="button"
                    class="sidebar__folder-confirm-btn sidebar__folder-confirm-btn--danger"
                    on:click=delete
                >
                    "Delete"
                </button>
                <button
                    type="button"
                    class="sidebar__folder-confirm-btn"
                    on:click=move |_| edit.set(Edit::None)
                >
                    "Cancel"
                </button>
            </div>
        }
        .into_any(),
    }
}

#[component]
fn NewFolder(mail: Mail, account: i64) -> impl IntoView {
    let naming = RwSignal::new(false);
    let done = move |name: Option<String>| {
        naming.set(false);
        if let Some(name) = name {
            mail.run(async move {
                host::create_folder(account, name).await?;
                mail.refresh();
                Ok(())
            });
        }
    };
    move || match naming.get() {
        true => view! { <FolderName name=String::new() done /> }.into_any(),
        false => view! {
            <button type="button" class="sidebar__folder-new" on:click=move |_| naming.set(true)>
                <Glyph icon=Icon::Plus size=14 class="sidebar__icon" />
                "New folder"
            </button>
        }
        .into_any(),
    }
}

/// The name of a folder being written. `Enter` keeps it; `Escape` or leaving the field does not.
#[component]
fn FolderName(name: String, #[prop(into)] done: Callback<Option<String>>) -> impl IntoView {
    let field = NodeRef::<html::Input>::new();
    field.on_load(|field| {
        soon(move || {
            let _ = field.focus();
            field.select();
        });
    });
    let before = name.clone();
    view! {
        <div class="sidebar__folder">
            <input
                class="sidebar__folder-input"
                aria-label="Folder name"
                value=name
                node_ref=field
                on:keydown:target=move |event| match event.key().as_str() {
                    // `Enter` may also end a word of an input method.
                    "Enter" if !event.is_composing() => {
                        let name = event.target().value().trim().to_owned();
                        if !name.is_empty() {
                            done.run((name != before).then_some(name));
                        }
                    }
                    "Escape" => done.run(None),
                    _ => {}
                }
                on:blur=move |_| {
                    // The field also loses the focus by going away.
                    let _ = done.try_run(None);
                }
            />
        </div>
    }
}
