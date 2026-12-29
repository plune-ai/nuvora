//! Keyboard shortcuts: what each key does, and the window that shows and changes it.

use crate::{
    accounts::Window,
    app::{Mail, soon},
    draft::{Draft, Reply},
    host::Scope,
    modal::Modal,
    select::{Action, Selection},
    theme,
};
use leptos::{ev, html, prelude::*};
use nuvora_core::view::FlagChanges;
use serde::Serialize;
use std::collections::BTreeMap;
use wasm_bindgen::JsCast;

/// Stored profiles have this name and the names of the commands, so neither may change.
const STORED: &str = "nuvora.keymap";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Command {
    Down,
    Up,
    Reply,
    ReplyAll,
    Forward,
    Archive,
    Delete,
    Read,
    Star,
    Compose,
    Search,
    NextAccount,
    PreviousAccount,
    Help,
}

struct Shortcut {
    command: Command,
    name: &'static str,
    label: &'static str,
    key: &'static str,
    gmail: &'static str,
}

const fn shortcut(
    command: Command,
    name: &'static str,
    label: &'static str,
    key: &'static str,
    gmail: &'static str,
) -> Shortcut {
    Shortcut {
        command,
        name,
        label,
        key,
        gmail,
    }
}

const SHORTCUTS: [Shortcut; 14] = [
    shortcut(Command::Down, "moveDown", "Next message", "ArrowDown", "j"),
    shortcut(Command::Up, "moveUp", "Previous message", "ArrowUp", "k"),
    shortcut(Command::Reply, "reply", "Reply", "r", "r"),
    shortcut(Command::ReplyAll, "replyAll", "Reply all", "a", "a"),
    shortcut(Command::Forward, "forward", "Forward", "f", "f"),
    shortcut(Command::Archive, "archive", "Archive", "e", "e"),
    shortcut(Command::Delete, "delete", "Move to Trash", "#", "#"),
    shortcut(Command::Read, "markRead", "Toggle read", "u", "I"),
    shortcut(Command::Star, "star", "Toggle star", "s", "s"),
    shortcut(Command::Compose, "compose", "New message", "c", "c"),
    shortcut(Command::Search, "search", "Search", "/", "/"),
    shortcut(
        Command::NextAccount,
        "nextAccount",
        "Next account",
        "]",
        "]",
    ),
    shortcut(
        Command::PreviousAccount,
        "prevAccount",
        "Previous account",
        "[",
        "[",
    ),
    shortcut(Command::Help, "help", "Keyboard shortcuts", "?", "?"),
];

/// The key of every command, by the name of the command. A command may have none.
pub type Keys = BTreeMap<String, String>;

fn preset(key: fn(&Shortcut) -> &'static str) -> Keys {
    let pairs = SHORTCUTS.iter();
    pairs
        .map(|shortcut| (shortcut.name.into(), key(shortcut).into()))
        .collect()
}

pub fn load() -> Keys {
    let stored = theme::storage()
        .and_then(|storage| storage.get_item(STORED).ok().flatten())
        .and_then(|text| js_sys::JSON::parse(&text).ok())
        .and_then(|keys| serde_wasm_bindgen::from_value::<Keys>(keys).ok());
    stored.unwrap_or_else(|| preset(|shortcut| shortcut.key))
}

fn save(keys: &Keys) {
    let keys = keys.serialize(&serde_wasm_bindgen::Serializer::json_compatible());
    let text = keys
        .ok()
        .and_then(|keys| js_sys::JSON::stringify(&keys).ok());
    if let Some((storage, text)) = theme::storage().zip(text) {
        let _ = storage.set_item(STORED, &String::from(text));
    }
}

/// The key as a Latin keyboard has it. On a Ukrainian or Greek one the letters differ, but the
/// place of the key is the same. Only Shift makes a capital, Caps Lock does not.
fn latin(key: String, code: &str, shift: bool) -> String {
    if key.chars().count() != 1 || key.is_ascii() {
        return match (key.len(), shift) {
            (1, true) => key.to_ascii_uppercase(),
            (1, false) => key.to_ascii_lowercase(),
            _ => key,
        };
    }
    match (code, shift) {
        ("BracketLeft", false) => "[".into(),
        ("BracketRight", false) => "]".into(),
        ("Digit3", true) => "#".into(),
        (code, shift) => match code.strip_prefix("Key") {
            Some(letter) if shift => letter.into(),
            Some(letter) => letter.to_ascii_lowercase(),
            None => key,
        },
    }
}

/// The arrows and `Delete` always work, unless a person gave them to something else.
fn command(key: &str, keys: &Keys) -> Option<Command> {
    let bound = |shortcut: &&Shortcut| keys.get(shortcut.name).is_some_and(|bound| bound == key);
    let shortcut = SHORTCUTS.iter().find(bound);
    let shortcut = shortcut.or_else(|| {
        let mut arrows = SHORTCUTS.iter().take(2);
        arrows.find(|shortcut| shortcut.key == key)
    });
    let shortcut = shortcut.map(|shortcut| shortcut.command);
    shortcut.or_else(|| (key == "Delete").then_some(Command::Delete))
}

/// Give `key` to `name`. Returns the label of the command that had it.
fn bind(keys: &mut Keys, name: &str, key: &str) -> Option<&'static str> {
    let mut others = SHORTCUTS.iter().filter(|shortcut| shortcut.name != name);
    let loser = others.find(|shortcut| keys.get(shortcut.name).is_some_and(|bound| bound == key));
    if let Some(loser) = loser {
        keys.remove(loser.name);
    }
    keys.insert(name.into(), key.into());
    loser.map(|loser| loser.label)
}

/// The next message, or `None` at the end of the list. It does not go round.
fn step(ids: &[i64], open: Option<i64>, forward: bool) -> Option<i64> {
    let Some(open) = open else {
        return if forward { ids.first() } else { ids.last() }.copied();
    };
    let Some(at) = ids.iter().position(|id| *id == open) else {
        return ids.first().copied();
    };
    let next = if forward {
        at.checked_add(1)
    } else {
        at.checked_sub(1)
    };
    next.and_then(|next| ids.get(next)).copied()
}

/// What opens when `gone` leaves the list: the next message, or the last one before it. A message
/// that waits to leave with it is passed over, because opening marks as read.
fn heir(ids: &[i64], gone: i64, leaving: impl Fn(i64) -> bool) -> Option<i64> {
    let at = ids.iter().position(|id| *id == gone)?;
    let stays = |id: &&i64| !leaving(**id);
    let next = ids[at + 1..].iter().find(stays);
    next.or_else(|| ids[..at].iter().rev().find(stays)).copied()
}

/// A field takes the letters, and a window or a menu has its own keys.
fn busy(target: Option<web_sys::EventTarget>) -> bool {
    const BUSY: &str = "input:not([type=checkbox]), textarea, select, dialog, [role=menu]";
    let element = target.and_then(|target| target.dyn_into::<web_sys::Element>().ok());
    element.is_some_and(|element| element.closest(BUSY).ok().flatten().is_some())
}

impl Mail {
    pub fn after(self, gone: i64) -> Option<i64> {
        let ids = self
            .rows
            .with_untracked(|rows| rows.iter().map(|row| row.id).collect::<Vec<_>>());
        self.selection
            .with_untracked(|chosen| heir(&ids, gone, |id| chosen.contains(id)))
    }

    /// One step back: first the selection, then what is open.
    fn escape(self) {
        if self.selection.with_untracked(|chosen| !chosen.is_empty()) {
            self.selection.set(Selection::default());
        } else if self.preview.get_untracked().is_some() {
            self.preview.set(None);
        } else if !present(".inline-reply") {
            // An answer being written would go away with the message.
            self.open.set(None);
        }
    }

    fn press(self, command: Command, field: NodeRef<html::Input>) {
        // What is selected, or else the open message.
        let targets = || {
            let open = self.open.get_untracked();
            let chosen = self.selection.with_untracked(|chosen| chosen.ids());
            match chosen.is_empty() {
                true => open.into_iter().collect(),
                false => chosen,
            }
        };
        let flags = |changes: fn(bool, bool) -> FlagChanges| {
            let targets = targets();
            let first = self.rows.with_untracked(|rows| {
                let row = rows.iter().find(|row| targets.contains(&row.id));
                row.map(|row| changes(row.seen, row.flagged))
            });
            if let Some(changes) = first {
                self.apply(Action::Flags(changes), targets);
            }
        };
        let open = self.open.get_untracked();
        match command {
            Command::Down | Command::Up => {
                // Opening a draft would start writing.
                if untrack(move || self.in_drafts()) || present(".attach-row") {
                    return walk(command == Command::Down);
                }
                let ids = self
                    .rows
                    .with_untracked(|rows| rows.iter().map(|row| row.id).collect::<Vec<_>>());
                if let Some(next) = step(&ids, open, command == Command::Down) {
                    self.open_row(next);
                    soon(focus_open);
                }
            }
            Command::Reply => self.replying.set(open.and(self.expanded.get_untracked())),
            Command::ReplyAll | Command::Forward => {
                let kind = match command {
                    Command::Forward => Reply::Forward,
                    _ => Reply::All,
                };
                if let Some(shown) = open.and(self.expanded.get_untracked()) {
                    self.answer(shown, kind, String::new(), None);
                }
            }
            Command::Archive => self.apply(Action::Move("archive"), targets()),
            Command::Delete => self.apply(Action::Move("trash"), targets()),
            Command::Read => flags(|seen, _| FlagChanges {
                seen: Some(!seen),
                flagged: None,
            }),
            Command::Star => flags(|_, flagged| FlagChanges {
                seen: None,
                flagged: Some(!flagged),
            }),
            Command::Compose => self.compose(Draft::new(self.sender())),
            Command::Search => {
                if let Some(field) = field.get_untracked() {
                    let _ = field.focus();
                }
            }
            Command::NextAccount | Command::PreviousAccount => {
                let accounts = self.accounts.get_untracked().unwrap_or_default();
                let mut scopes = vec![Scope::Inbox(None)];
                scopes.extend(accounts.iter().map(|known| Scope::Inbox(Some(known.id))));
                let now = self.scope.get_untracked();
                let at = scopes.iter().position(|scope| *scope == now).unwrap_or(0);
                let by = match command {
                    Command::NextAccount => 1,
                    _ => scopes.len() - 1,
                };
                self.show(scopes[(at + by) % scopes.len()]);
            }
            Command::Help => self.window.set(Window::Keys),
        }
    }
}

/// To the next row, or the one before, without opening it. From elsewhere, into the list.
fn walk(forward: bool) {
    let page = document();
    let find = |selector: &str| page.query_selector(selector).ok().flatten();
    let row = page
        .active_element()
        .and_then(|now| now.closest(".msg-row, .attach-row").ok().flatten());
    let next = match row {
        None => find(".msg-row[tabindex=\"0\"], .attach-row"),
        // Not every message is on the page, and those that are have no fixed order there.
        Some(row) => match row.get_attribute("aria-posinset") {
            Some(at) => {
                let at = at.parse::<i64>().unwrap_or(0) + if forward { 1 } else { -1 };
                find(&format!(".msg-row[aria-posinset=\"{at}\"]"))
            }
            None if forward => row.next_element_sibling(),
            None => row.previous_element_sibling(),
        },
    };
    if let Some(next) = next {
        let _ = next.unchecked_into::<web_sys::HtmlElement>().focus();
    }
}

/// The focus goes with the open message, so a screen reader reads its row.
fn focus_open() {
    let row = document()
        .query_selector(".msg-row--selected")
        .ok()
        .flatten();
    if let Some(row) = row {
        let _ = row.unchecked_into::<web_sys::HtmlElement>().focus();
    }
}

/// The row that had the focus is gone, and the next key would start from nowhere.
pub fn keep_focus() {
    soon(|| {
        let page = document();
        if page.active_element() == page.body().map(Into::into) {
            focus_open();
        }
    });
}

fn present(selector: &str) -> bool {
    document().query_selector(selector).ok().flatten().is_some()
}

/// Listen for as long as the mail is on screen. `field` is where a search is typed.
pub fn listen(mail: Mail, field: NodeRef<html::Input>) {
    let listener = window_event_listener(ev::keydown, move |event| {
        // `AltGr` is how some keyboards type `#` and `[`; it also reports `Ctrl` and `Alt`.
        let typed = event.get_modifier_state("AltGraph");
        let modified = event.meta_key() || (!typed && (event.ctrl_key() || event.alt_key()));
        if event.is_composing()
            || event.default_prevented()
            || busy(event.target())
            || present("dialog[open]")
        {
            return;
        }
        let key = latin(event.key(), &event.code(), event.shift_key());
        let all = (event.ctrl_key() || event.meta_key()) && !event.alt_key() && key == "a";
        if all && untrack(move || mail.sorting()) {
            event.prevent_default();
            mail.choose_all();
        }
        let back = (event.ctrl_key() || event.meta_key()) && !event.alt_key() && key == "z";
        if back && mail.undo.with_untracked(Option::is_some) {
            event.prevent_default();
            mail.take_action_back();
        }
        if modified {
            if event.ctrl_key() && matches!(key.as_str(), "ArrowDown" | "ArrowUp") {
                event.prevent_default();
                walk(key == "ArrowDown");
            }
            return;
        }
        if key == "Escape" {
            event.prevent_default();
            return mail.escape();
        }
        if let Some(command) = mail.keys.with_untracked(|keys| command(&key, keys)) {
            event.prevent_default();
            mail.press(command, field);
        }
    });
    on_cleanup(move || listener.remove());
}

fn shown(key: Option<&String>) -> String {
    match key.map(String::as_str) {
        None => "None".into(),
        Some("ArrowDown") => "↓".into(),
        Some("ArrowUp") => "↑".into(),
        Some("ArrowLeft") => "←".into(),
        Some("ArrowRight") => "→".into(),
        Some(key) => key.into(),
    }
}

/// `Enter` and the space bar press buttons, and a modifier alone is not a key.
fn usable(key: &str) -> bool {
    let named = ["Delete", "Backspace", "Home", "End", "PageUp", "PageDown"];
    key != " " && key.chars().count() == 1 || key.starts_with("Arrow") || named.contains(&key)
}

/// The list of shortcuts is also where they are changed.
#[component]
pub fn KeysWindow(mail: Mail, #[prop(into)] leave: Callback<()>) -> impl IntoView {
    let waiting = RwSignal::new(None::<&'static str>);
    let note = RwSignal::new(String::new());
    let change = move |edit: &dyn Fn(&mut Keys) -> String| {
        mail.keys.update(|keys| {
            note.set(edit(keys));
            save(keys);
        });
        waiting.set(None);
    };
    let scheme = move |title: &'static str, key: fn(&Shortcut) -> &'static str| {
        view! {
            <button
                type="button"
                class="inline-reply__template"
                on:click=move |_| change(&|keys| {
                    *keys = preset(key);
                    format!("The {title} keys are in use.")
                })
            >
                {title}
            </button>
        }
    };
    let row = move |shortcut: &'static Shortcut| {
        let name = shortcut.name;
        let armed = Memo::new(move |_| waiting.get() == Some(name));
        let key = move || match armed.get() {
            true => "Press a key…".into(),
            false => mail.keys.with(|keys| shown(keys.get(name))),
        };
        let label = move || format!("{}: {}", shortcut.label, key());
        view! {
            <li class="rules__item shortcuts__row">
                <span class="rules__item-body">
                    <span class="rules__item-name">{shortcut.label}</span>
                </span>
                <button
                    type="button"
                    class="shortcuts__key"
                    class=("shortcuts__key--capturing", armed)
                    aria-label=label
                    title="Change"
                    on:click=move |_| {
                        note.set(String::new());
                        waiting.set(Some(name));
                    }
                    on:blur=move |_| waiting.set(None)
                    on:keydown=move |event| {
                        let key = latin(event.key(), &event.code(), event.shift_key());
                        if !armed.get_untracked() || key == "Tab" {
                            return;
                        }
                        if key == "Escape" {
                            event.prevent_default();
                            waiting.set(None);
                        } else if usable(&key) {
                            event.prevent_default();
                            change(&|keys| match bind(keys, name, &key) {
                                Some(loser) => format!("“{loser}” has no key now."),
                                None => String::new(),
                            });
                        }
                    }
                >
                    {key}
                </button>
            </li>
        }
    };
    view! {
        <Modal title="Keyboard shortcuts" class="rules" leave>
            <div class="shortcuts__presets">
                <span class="rules__item-summary">"Use the keys of:"</span>
                {scheme("Nuvora", |shortcut| shortcut.key)}
                {scheme("Gmail", |shortcut| shortcut.gmail)}
            </div>
            <p class="rules__item-summary shortcuts__note" role="status">{note}</p>
            <ul class="rules__list shortcuts__list">
                {SHORTCUTS.iter().map(row).collect_view()}
            </ul>
            <footer class="compose__footer">
                <span class="rules__item-summary">
                    "Press a key in the list to change it. Shortcuts do not work while you write."
                </span>
            </footer>
        </Modal>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_works_on_a_keyboard_that_is_not_latin() {
        let keys = preset(|shortcut| shortcut.key);
        let press = |key: &str, code, shift| command(&latin(key.into(), code, shift), &keys);
        assert_eq!(press("r", "KeyR", false), Some(Command::Reply));
        assert_eq!(press("к", "KeyR", false), Some(Command::Reply));
        assert_eq!(
            press("ї", "BracketRight", false),
            Some(Command::NextAccount)
        );
        assert_eq!(press("№", "Digit3", true), Some(Command::Delete));
        // The letter counts where there is one: here `a` is not where a Latin keyboard has it.
        assert_eq!(press("q", "KeyA", false), None);
        assert_eq!(press("К", "KeyR", true), None);
        // Caps Lock turns the letters round, and only Shift counts.
        assert_eq!(press("R", "KeyR", false), Some(Command::Reply));
        assert_eq!(press("r", "KeyR", true), None);
        assert_eq!(press("#", "Digit3", true), Some(Command::Delete));
        assert_eq!(press("Delete", "Delete", false), Some(Command::Delete));
    }

    #[test]
    fn a_key_does_one_thing_and_the_arrows_never_go_away() {
        let mut keys = preset(|shortcut| shortcut.gmail);
        assert_eq!(command("j", &keys), Some(Command::Down));
        assert_eq!(command("ArrowDown", &keys), Some(Command::Down));
        assert_eq!(command("s", &keys), Some(Command::Star));
        assert_eq!(bind(&mut keys, "star", "e"), Some("Archive"));
        assert_eq!(command("e", &keys), Some(Command::Star));
        assert_eq!(command("s", &keys), None);
        assert_eq!(bind(&mut keys, "star", "e"), None);
        assert_eq!(command("Delete", &keys), Some(Command::Delete));
        assert_eq!(bind(&mut keys, "star", "Delete"), None);
        assert_eq!(command("Delete", &keys), Some(Command::Star));
        assert!(usable("ї") && usable("Delete"));
        assert!(!usable("Shift") && !usable("Enter") && !usable(" "));
    }

    #[test]
    fn the_list_has_ends() {
        let ids = [3, 2, 1];
        assert_eq!(step(&ids, None, true), Some(3));
        assert_eq!(step(&ids, None, false), Some(1));
        assert_eq!(step(&ids, Some(2), true), Some(1));
        assert_eq!(step(&ids, Some(1), true), None);
        assert_eq!(step(&ids, Some(3), false), None);
        assert_eq!(step(&ids, Some(9), true), Some(3));
        assert_eq!(step(&[], None, true), None);
    }

    #[test]
    fn the_next_message_opens_and_never_one_that_leaves_too() {
        let ids = [4, 3, 2, 1];
        assert_eq!(heir(&ids, 3, |_| false), Some(2));
        assert_eq!(heir(&ids, 1, |_| false), Some(2));
        assert_eq!(heir(&ids, 3, |id| id != 4), Some(4));
        assert_eq!(heir(&ids, 3, |_| true), None);
        assert_eq!(heir(&ids, 9, |_| false), None);
    }
}
