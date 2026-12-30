//! Contacts: the window that lists them, and the field for recipients that knows them.

use crate::{
    app::Mail,
    draft::{self, Draft},
    format::{self, Local},
    host,
    icons::{Glyph, Icon, IconButton},
    modal::{Modal, focused},
};
use leptos::{html, prelude::*, task::spawn_local};
use nuvora_core::{
    Address,
    view::{Contact, MailAccount, OnlineCalendar},
};
use std::collections::BTreeMap;

/// The window shows this many at once. The filter finds the others.
const SHOWN: usize = 200;
const SUGGESTIONS: usize = 8;

impl Mail {
    pub fn load_contacts(self) {
        self.run(async move {
            self.contacts.set(host::contacts().await?);
            Ok(())
        });
    }
}

fn name(contact: &Contact) -> &str {
    let name = contact.name.as_deref().map(str::trim);
    name.filter(|name| !name.is_empty())
        .unwrap_or(&contact.email)
}

fn matches(contact: &Contact, typed: &str) -> bool {
    let mut texts = contact.groups.iter().map(String::as_str);
    contact.email.contains(typed)
        || name(contact).to_lowercase().contains(typed)
        || texts.any(|group| group.to_lowercase().contains(typed))
}

/// What a person may mean, and what goes into the field for it.
#[derive(Clone, Debug, Eq, PartialEq)]
struct Suggestion {
    name: String,
    detail: String,
    entries: Vec<String>,
}

/// The part of the field that is being typed: the text after the last separator.
fn typing(field: &str) -> (&str, &str) {
    let mut ends = draft::separator();
    let last = field.char_indices().filter(|(_, c)| ends(*c)).last();
    let at = last.map_or(0, |(at, c)| at + c.len_utf8());
    field.split_at(at)
}

/// The field after a choice: `entries` in the place of what was typed. Somebody of a group may be
/// there already.
fn completed(field: &str, mut entries: Vec<String>) -> String {
    let before = typing(field).0.trim_end();
    let there = draft::recipients(before);
    entries.retain(|entry| !there.contains(entry));
    let gap = if before.is_empty() { "" } else { " " };
    let entries = entries.iter().map(|entry| format!("{entry}, "));
    format!("{before}{gap}{}", entries.collect::<String>())
}

/// Groups first, then people: those whose name or address starts with the text, and among them
/// those who write most.
fn suggest(contacts: &[Contact], field: &str) -> Vec<Suggestion> {
    // A quote is no part of the name.
    let typed = typing(field).1.trim().trim_matches('"').to_lowercase();
    if typed.is_empty() {
        return Vec::new();
    }
    let entry = |contact: &Contact| {
        draft::addresses(&[Address {
            name: contact.name.clone(),
            address: contact.email.clone(),
        }])
    };
    // An address is meant from its start: `ann@x.test` is not `joann@x.test`.
    let address = typed.find('@').is_some_and(|at| at > 0);
    let mut groups = BTreeMap::<&str, Vec<&Contact>>::new();
    let mut people = Vec::<&Contact>::new();
    for contact in contacts {
        for group in &contact.groups {
            if group.to_lowercase().starts_with(&typed) {
                groups.entry(group).or_default().push(contact);
            }
        }
        let known = |known: &&Contact| known.email == contact.email;
        let meant = match address {
            true => contact.email.starts_with(&typed),
            false => {
                contact.email.contains(&typed) || name(contact).to_lowercase().contains(&typed)
            }
        };
        if meant && !people.iter().any(known) {
            people.push(contact);
        }
    }
    people.sort_by_key(|contact| {
        let name = name(contact).to_lowercase();
        let start = contact.email.starts_with(&typed)
            || name.split_whitespace().any(|word| word.starts_with(&typed))
            || name.starts_with(&typed);
        (!start, -contact.messages)
    });
    let groups = groups.into_iter().map(|(name, members)| Suggestion {
        name: name.into(),
        detail: match members.len() {
            1 => "Group, 1 person".into(),
            count => format!("Group, {count} people"),
        },
        entries: members.into_iter().map(entry).collect(),
    });
    let people = people.into_iter().map(|contact| Suggestion {
        name: name(contact).into(),
        detail: contact.email.clone(),
        entries: vec![entry(contact)],
    });
    groups.chain(people).take(SUGGESTIONS).collect()
}

/// A line of addresses that offers the known ones.
#[component]
pub fn Recipients(
    mail: Mail,
    label: &'static str,
    id: &'static str,
    value: String,
    focus: bool,
    still: Memo<bool>,
    draft: RwSignal<Draft>,
    set: fn(&mut Draft, String),
) -> impl IntoView {
    let field = NodeRef::<html::Input>::new();
    let list_id = format!("{id}-list");
    let option_id = move |at: usize| format!("{id}-{at}");
    let suggestions = RwSignal::new(Vec::<Suggestion>::new());
    let at = RwSignal::new(None::<usize>);
    let close = move || {
        suggestions.set(Vec::new());
        at.set(None);
    };
    let open = Memo::new(move |_| !suggestions.with(Vec::is_empty));
    let choose = move |entries: Vec<String>| {
        if let Some(field) = field.get_untracked() {
            let value = completed(&field.value(), entries);
            field.set_value(&value);
            draft.update(|draft| set(draft, value));
        }
        close();
    };
    let step = move |forward: bool| {
        let count = suggestions.with_untracked(Vec::len);
        at.update(|at| {
            *at = Some(match (*at, forward) {
                (None, true) => 0,
                (None, false) => count - 1,
                (Some(at), true) => (at + 1) % count,
                (Some(at), false) => (at + count - 1) % count,
            });
        });
    };
    let controls = list_id.clone();
    view! {
        <div class="compose__field">
            <label class="compose__label" for=id>{label}</label>
            <div class="recipients">
                <input
                    id=id
                    class="compose__input"
                    // The field keeps its own text, so an input method can finish a word.
                    value=value
                    autocomplete="off"
                    autofocus=focus
                    disabled=still
                    role="combobox"
                    aria-autocomplete="list"
                    aria-expanded=move || open.get().to_string()
                    aria-controls=controls
                    aria-activedescendant=move || at.get().map(option_id)
                    node_ref=field
                    on:input:target=move |event| {
                        let value = event.target().value();
                        let found = mail.contacts.with_untracked(|known| suggest(known, &value));
                        suggestions.set(found);
                        at.set(None);
                        draft.update(|draft| set(draft, value));
                    }
                    on:blur=move |_| close()
                    on:keydown=move |event| {
                        let key = event.key();
                        let modified = event.ctrl_key() || event.meta_key();
                        if event.is_composing() || modified {
                            return;
                        }
                        match key.as_str() {
                            // `Enter` in a field would send the message.
                            "Enter" | "Tab" if open.get_untracked() => {
                                let at = at.get_untracked().unwrap_or(0);
                                let entries = suggestions.with_untracked(|list| list[at].entries.clone());
                                choose(entries);
                            }
                            "Enter" => {}
                            "ArrowDown" if open.get_untracked() => step(true),
                            "ArrowUp" if open.get_untracked() => step(false),
                            "Escape" if open.get_untracked() => close(),
                            _ => return,
                        }
                        event.prevent_default();
                    }
                />
                <Show when=move || open.get()>
                    <ul class="recipients__list" id=list_id.clone() role="listbox" aria-label="Contacts">
                        {move || {
                            let option = |(index, found): (usize, Suggestion)| view! {
                                <li
                                    class="recipients__option"
                                    class=("recipients__option--on", move || at.get() == Some(index))
                                    role="option"
                                    id=option_id(index)
                                    aria-selected=move || (at.get() == Some(index)).to_string()
                                    // Before the field loses the focus and closes the list.
                                    on:mousedown=move |event| {
                                        event.prevent_default();
                                        choose(found.entries.clone());
                                    }
                                >
                                    <span class="recipients__name">{found.name}</span>
                                    <span class="recipients__email">{found.detail}</span>
                                </li>
                            };
                            suggestions.get().into_iter().enumerate().map(option).collect_view()
                        }}
                    </ul>
                </Show>
            </div>
        </div>
    }
}

#[component]
pub fn ContactsWindow(mail: Mail, #[prop(into)] leave: Callback<()>) -> impl IntoView {
    mail.load_contacts();
    let editing = RwSignal::new(None::<Contact>);
    let filter = RwSignal::new(String::new());
    let error = RwSignal::new(None::<String>);
    let run = move |action: host::Pending| {
        spawn_local(async move {
            let done = action.await;
            if done.is_ok() {
                editing.set(None);
            }
            error.set(done.err());
            mail.load_contacts();
        });
    };
    let edit = move |contact: Option<Contact>| {
        error.set(None);
        editing.set(contact);
    };
    let add = move |_| {
        let accounts = mail.accounts.get_untracked().unwrap_or_default();
        edit(accounts.first().map(|account| Contact {
            account_id: account.id,
            ..Contact::default()
        }));
    };
    let item = move |contact: Contact| {
        let mut summary = vec![contact.email.clone()];
        summary.extend(match contact.messages {
            0 => None,
            1 => Some("1 message".into()),
            count => Some(format!("{count} messages")),
        });
        summary.extend(contact.last_seen.map(|at| {
            let now = Local::at(mail.now.get_untracked());
            format!("last {}", format::message_time(Local::at(at), now))
        }));
        // The same person writes to several accounts.
        summary.extend(mail.accounts.with(|accounts| {
            let accounts = accounts.as_deref().filter(|list| list.len() > 1)?;
            let mut accounts = accounts.iter();
            let account = accounts.find(|account| account.id == contact.account_id)?;
            Some(format::account_name(account))
        }));
        let groups = contact.groups.clone().into_iter();
        let groups = groups.map(|group| view! { <span class="contacts__group">{group}</span> });
        let groups = groups.collect_view();
        let shown = name(&contact).to_owned();
        let whose = shown.clone();
        let label = move |action: &str| format!("{action} {whose}");
        let id = contact.id;
        let badge = contact.online.then(|| {
            mail.accounts.with(|accounts| {
                let mut accounts = accounts.iter().flatten();
                let account = accounts.find(|account| account.id == contact.account_id);
                account.and_then(|account| OnlineCalendar::of(&account.provider))
            })
        });
        let badge = badge.flatten().map(OnlineCalendar::name);
        view! {
            <li class="rules__item">
                <span
                    class="contacts__avatar"
                    style=format::account_colour(id.unwrap_or(0))
                    aria-hidden="true"
                >
                    {format::initial(&shown)}
                </span>
                <span class="rules__item-body">
                    <span class="rules__item-name">{shown}</span>
                    <span class="rules__item-summary">{summary.join(" · ")}</span>
                    <span class="contacts__groups">{groups}</span>
                </span>
                {badge.map(|badge| view! { <span class="contacts__badge">{badge}</span> })}
                <span class="rules__item-actions">
                    <IconButton
                        tip="Edit"
                        icon=Icon::Pen
                        label=label("Edit")
                        on:click=move |_| edit(Some(contact.clone()))
                    />
                    // One from an address book would only come back from there.
                    {badge.is_none().then(|| view! {
                        <IconButton
                            tip="Delete"
                            icon=Icon::Trash
                            class="icon-btn icon-btn--danger"
                            label=label("Delete")
                            on:click=move |_| if let Some(id) = id {
                                run(Box::pin(host::delete_contact(id)));
                            }
                        />
                    })}
                </span>
            </li>
        }
    };
    let list = move || {
        let typed = filter.with(|filter| filter.trim().to_lowercase());
        let found = mail.contacts.with(|contacts| {
            let found = contacts.iter().filter(|contact| matches(contact, &typed));
            found.take(SHOWN + 1).cloned().collect::<Vec<_>>()
        });
        let note = match found.len() {
            0 if typed.is_empty() => Some("People you write with appear here."),
            0 => Some("Nobody matches."),
            count if count > SHOWN => Some("There are more. Type a name to find them."),
            _ => None,
        };
        view! {
            {found.into_iter().take(SHOWN).map(item).collect_view()}
            {note.map(|note| view! { <li class="msg-list__empty">{note}</li> })}
        }
    };
    let seen = StoredValue::new(false);
    // Here and not in the list, so that a filter or an editor does not ask the servers again.
    let books = mail.accounts.get_untracked().unwrap_or_default();
    let books: Vec<_> = books
        .into_iter()
        .filter_map(|account| Book::open(mail, &account))
        .collect();
    view! {
        <Modal title="Contacts" class="rules" leave>
            {move || error.get().map(|why| view! {
                <p class="compose__error" role="alert">{why}</p>
            })}
            {move || match editing.get() {
                Some(contact) => view! {
                    <Editor
                        mail
                        contact
                        save=move |contact| {
                            run(Box::pin(async move { host::save_contact(contact).await }));
                        }
                        cancel=move |()| edit(None)
                    />
                }
                .into_any(),
                None => {
                    // Back from the editor. When the tab opens, the focus stays on the tab.
                    let field = NodeRef::<html::Input>::new();
                    if seen.get_value() {
                        field.on_load(|field| focused(field.into()));
                    }
                    seen.set_value(true);
                    view! {
                    <div class="rules__list-wrap">
                        <div class="contacts__filter">
                            <input
                                type="search"
                                class="compose__input"
                                placeholder="Name, address or group"
                                aria-label="Filter contacts"
                                value=filter.get_untracked()
                                node_ref=field
                                on:input:target=move |event| filter.set(event.target().value())
                            />
                        </div>
                        <ul class="rules__list">{list}</ul>
                        {books.iter().map(|book| view! { <BookNote book=*book /> }).collect_view()}
                        <footer class="compose__footer">
                            <button type="button" class="compose__attach" on:click=add>
                                "+ New contact"
                            </button>
                            <button
                                type="button"
                                class="compose__attach"
                                on:click=move |_| run(Box::pin(async {
                                    host::export_contacts().await.map(drop)
                                }))
                            >
                                "Export…"
                            </button>
                        </footer>
                    </div>
                    }
                    .into_any()
                }
            }}
        </Modal>
    }
}

/// The address book that an account has at its provider.
#[derive(Clone, Copy)]
struct Book {
    mail: Mail,
    account: i64,
    email: StoredValue<String>,
    provider: &'static str,
    /// Whether its people are here, or why that is not known. Nothing before the first answer.
    here: RwSignal<Option<host::Answer<bool>>>,
    /// Something is on its way to the provider.
    busy: RwSignal<bool>,
    /// Its page is open in the browser.
    connecting: RwSignal<bool>,
}

impl Book {
    fn open(mail: Mail, account: &MailAccount) -> Option<Self> {
        let book = Self {
            mail,
            account: account.id,
            email: StoredValue::new(account.email.clone()),
            provider: OnlineCalendar::of(&account.provider)?.name(),
            here: RwSignal::new(None),
            busy: RwSignal::new(false),
            connecting: RwSignal::new(false),
        };
        book.refresh();
        Some(book)
    }

    /// The person may close the window before the answer comes, so nothing here must need it.
    fn answer(self, answer: host::Answer<bool>) {
        self.busy.try_set(false);
        self.here.try_set(Some(answer));
        self.mail.load_contacts();
    }

    fn refresh(self) {
        self.busy.set(true);
        spawn_local(async move { self.answer(host::refresh_contacts(self.account).await) });
    }

    fn disconnect(self) {
        self.busy.set(true);
        spawn_local(async move {
            let done = host::disconnect_contacts(self.account).await;
            self.answer(done.map(|()| false));
        });
    }

    fn connect(self) {
        self.connecting.set(true);
        spawn_local(async move {
            let mut answer = host::connect_contacts(self.account).await;
            self.connecting.try_set(false);
            if answer == Ok(true) {
                answer = host::refresh_contacts(self.account).await;
            }
            self.answer(answer);
        });
    }
}

#[component]
fn BookNote(book: Book) -> impl IntoView {
    let button = move |label: &'static str, run: fn(Book)| {
        view! {
            <button type="button" disabled=book.busy on:click=move |_| run(book)>{label}</button>
        }
    };
    let email = move || book.email.get_value();
    move || {
        let note = match book.here.get()? {
            _ if book.connecting.get() => view! {
                <span>"Waiting for " {book.provider} "…"</span>
                <button type="button" on:click=move |_| book.connecting.set(false)>"Cancel"</button>
            }
            .into_any(),
            Ok(true) => view! {
                <span>"Contacts of " {email()} " are up to date."</span>
                {button("Refresh", Book::refresh)}
                {button("Disconnect", Book::disconnect)}
            }
            .into_any(),
            Ok(false) => view! {
                <span>
                    {email()} " keeps contacts at " {book.provider} ". They are not here."
                </span>
                {button("Connect", Book::connect)}
            }
            .into_any(),
            Err(why) => view! {
                <span class="contacts__failed" role="alert">
                    {email()} "’s contacts couldn’t be loaded: " {why}
                </span>
                {button("Retry", Book::refresh)}
                {button("Reconnect", Book::connect)}
            }
            .into_any(),
        };
        Some(view! {
            <div class="contacts__book">
                <Glyph icon=Icon::Refresh size=14 />
                <p>{note}</p>
            </div>
        })
    }
}

#[component]
fn Editor(
    mail: Mail,
    contact: Contact,
    #[prop(into)] save: Callback<Contact>,
    #[prop(into)] cancel: Callback<()>,
) -> impl IntoView {
    let first = contact.clone();
    let draft = RwSignal::new(contact);
    let field = NodeRef::<html::Input>::new();
    field.on_load(|field| focused(field.into()));
    let line = move |name, hint, value: String, field, set: fn(&mut Contact, String)| {
        view! {
            <label class="compose__field">
                <span class="compose__label">{name}</span>
                <input
                    class="compose__input"
                    placeholder=hint
                    value=value
                    node_ref=field
                    on:input:target=move |event| {
                        let value = event.target().value();
                        draft.update(|draft| set(draft, value));
                    }
                />
            </label>
        }
    };
    let accounts = mail.accounts.get_untracked().unwrap_or_default();
    let accounts = accounts
        .into_iter()
        .map(|known| {
            view! {
                <option value=known.id selected=known.id == first.account_id>
                    {format::account_name(&known)}
                </option>
            }
        })
        .collect_view();
    view! {
        <form
            class="rules__editor"
            on:submit=move |event| {
                event.prevent_default();
                save.run(draft.get_untracked());
            }
        >
            {line("Name", "", first.name.unwrap_or_default(), field, |contact, name| {
                contact.name = Some(name);
            })}
            {line("Address", "", first.email, NodeRef::new(), |contact, email| {
                contact.email = email;
            })}
            {line("Groups", "Family, Work", first.groups.join(", "), NodeRef::new(), |contact, groups| {
                contact.groups = groups.split(',').map(|group| group.trim().into()).collect();
            })}
            <label class="compose__field">
                <span class="compose__label">"Account"</span>
                <select
                    class="compose__input"
                    disabled=first.id.is_some()
                    on:change:target=move |event| {
                        if let Ok(id) = event.target().value().parse() {
                            draft.update(|draft| draft.account_id = id);
                        }
                    }
                >
                    {accounts}
                </select>
            </label>
            <footer class="compose__footer">
                <span class="compose__spacer"></span>
                <button type="button" class="compose__cancel" on:click=move |_| cancel.run(())>
                    "Cancel"
                </button>
                <button type="submit" class="compose__send">"Save contact"</button>
            </footer>
        </form>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_field_offers_who_is_meant() {
        let contact = |name: &str, email: &str, messages, groups: &[&str]| Contact {
            name: Some(name.to_owned()).filter(|name| !name.is_empty()),
            email: email.into(),
            messages,
            groups: groups.iter().map(|&group| group.into()).collect(),
            ..Contact::default()
        };
        let known = [
            contact("Marianna", "m@example.test", 50, &[]),
            contact("Ann", "ann@example.test", 1, &["Annual party"]),
            contact("Анна Коваль", "k@example.test", 9, &["Annual party"]),
            contact("Bo", "anna.bo@example.test", 7, &[]),
            contact("Ann", "ann@example.test", 1, &[]),
        ];
        let names = |field: &str| {
            let found = suggest(&known, field).into_iter();
            found.map(|found| found.name).collect::<Vec<_>>()
        };
        assert_eq!(
            names("x@example.test, AN"),
            ["Annual party", "Bo", "Ann", "Marianna"]
        );
        assert_eq!(names("анна"), ["Анна Коваль"]);
        assert_eq!(names("ann, "), [""; 0]);
        // Somebody new, and not the contact whose address ends the same way.
        assert_eq!(names("nn@example.test"), [""; 0]);
        assert_eq!(names("ann@ex"), ["Ann"]);
        assert_eq!(names("@example").len(), 4);
        let group = suggest(&known, "annual").remove(0);
        let entries = ["Ann <ann@example.test>", "Анна Коваль <k@example.test>"];
        assert_eq!(group.entries, entries);
        assert_eq!(typing("a@b.c; d"), ("a@b.c;", " d"));
        let field = "a@b.c, \"Lee, B";
        assert_eq!(typing(field), ("a@b.c,", " \"Lee, B"));
        let known = [contact("Lee, Bo", "bo@example.test", 1, &[])];
        let found = suggest(&known, field).remove(0);
        assert_eq!(
            completed(field, found.entries),
            "a@b.c, \"Lee, Bo\" <bo@example.test>, "
        );
    }

    #[test]
    fn a_chosen_person_is_added_unless_already_there() {
        let chosen = |field: &str| completed(field, vec!["ann@x.test".into(), "bo@x.test".into()]);
        assert_eq!(chosen("a"), "ann@x.test, bo@x.test, ");
        // A longer address that ends the same way is another person.
        assert_eq!(
            chosen("joann@x.test, a"),
            "joann@x.test, ann@x.test, bo@x.test, "
        );
        assert_eq!(chosen("ann@x.test, a"), "ann@x.test, bo@x.test, ");
    }
}
