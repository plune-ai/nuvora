//! Accounts with their folders and labels, the smart lanes and the theme.

use crate::{
    accounts::Window,
    app::Mail,
    format,
    host::Scope,
    icons::{Glyph, Icon},
    theme::{self, Theme},
};
use leptos::prelude::*;
use nuvora_core::view::{Lane, MailAccount, SendState, UnsentSend};

const LANES_KEY: &str = "nv-lanes";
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

/// The lanes a person keeps in the sidebar: a JSON list of names, as the React interface
/// stores it. An empty list is a choice too.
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
    view! {
        <nav class="inbox-sidebar" aria-label="Accounts">
            <div class="sidebar__title">"Mailboxes"</div>
            <Item mail scope=Scope::Inbox(None) label="All accounts" count=unread>
                <Glyph icon=Icon::Inbox class="sidebar__icon" />
            </Item>
            <For each=accounts key=|account| account.id let:account>
                <Account mail id=account.id />
            </For>

            <Item mail scope=Scope::Outbox label="Outbox" count=stuck counts="not sent">
                <Glyph icon=Icon::Send class="sidebar__icon" />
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

            <div class="sidebar__footer">
                <button
                    type="button"
                    class="sidebar__item"
                    on:click=move |_| mail.window.set(Window::List)
                >
                    <Glyph icon=Icon::User class="sidebar__icon" />
                    <span class="sidebar__label">"Accounts"</span>
                </button>
                <button
                    type="button"
                    class="sidebar__item"
                    on:click=move |_| mail.window.set(Window::Add)
                >
                    <Glyph icon=Icon::Plus class="sidebar__icon" />
                    <span class="sidebar__label">"Add account…"</span>
                </button>
                <button
                    type="button"
                    class="sidebar__item"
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
            aria-label=move || {
                (count.get() > 0).then(|| format!("{}, {} {counts}", label.get(), count.get()))
            }
            on:click=move |_| mail.show(scope)
        >
            {children()}
            <span class="sidebar__label">{label}</span>
            {move || {
                (count.get() > 0).then(|| view! { <span class="sidebar__badge">{count.get()}</span> })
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
        Scope::Lane(_) | Scope::Outbox => false,
    };
    let expanded = Memo::new(move |_| account.with(|account| account.as_ref().is_some_and(owns)));
    let folders = move || {
        account
            .get()
            .map(|account| account.folders)
            .unwrap_or_default()
    };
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
                    <For
                        each=folders
                        key=|folder| (folder.id, folder.name.clone(), folder.unread)
                        let:folder
                    >
                        <button
                            type="button"
                            class="sidebar__folder"
                            class=(
                                "sidebar__folder--active",
                                move || mail.scope.get() == Scope::Folder(folder.id),
                            )
                            aria-current=move || {
                                (mail.scope.get() == Scope::Folder(folder.id)).then_some("true")
                            }
                            on:click=move |_| mail.show(Scope::Folder(folder.id))
                        >
                            <Glyph icon=Icon::Folder size=14 class="sidebar__icon" />
                            <span class="sidebar__folder-name">{folder.name.clone()}</span>
                            {(folder.unread > 0).then(|| view! {
                                <span class="sidebar__folder-count">{folder.unread}</span>
                            })}
                        </button>
                    </For>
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
