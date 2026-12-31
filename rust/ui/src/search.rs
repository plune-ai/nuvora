//! Narrowing a search, and what it finds in files.

use crate::{
    app::{Load, Mail},
    format::{self, Local},
    host,
    icons::{Glyph, Icon, IconButton},
    list::{Nothing, ROW_HEIGHT},
};
use leptos::{html, prelude::*};
use nuvora_core::view::{AttachmentSearchHit, SearchFilters};

/// The host sends nothing larger.
const PREVIEW_LIMIT: i64 = 25 * 1024 * 1024;

#[component]
pub fn Filters(mail: Mail) -> impl IntoView {
    // A memo: a refresh of the accounts must not close a list that a person has open.
    let accounts = Memo::new(move |_| {
        mail.accounts.with(|accounts| {
            let accounts = accounts.iter().flatten();
            let known = accounts.map(|account| {
                let folders = account.folders.iter();
                let folders = folders.map(|folder| (folder.id, folder.name.clone()));
                let name = format::account_name(account);
                (account.id, name, folders.collect::<Vec<_>>())
            });
            known.collect::<Vec<_>>()
        })
    });
    let change = move |edit: &dyn Fn(&mut SearchFilters)| {
        mail.filters.update(edit);
        mail.load_rows();
    };
    let account = Memo::new(move |_| mail.filters.with(|filters| filters.account_id));
    let first = mail.filters.get_untracked();
    let day = |at: Option<i64>| {
        let at = at.map(|at| format::local_input(Local::at(at)));
        at.and_then(|at| at.split('T').next().map(str::to_owned))
    };
    let from = Memo::new(move |_| mail.filters.with(|filters| day(filters.date_from)));
    let to = Memo::new(move |_| mail.filters.with(|filters| day(filters.date_to)));
    let (first_day, last_day) = (NodeRef::<html::Input>::new(), NodeRef::<html::Input>::new());
    // Only for the other field. One that gets its own value back while a person types in it loses
    // what is half written.
    let show = |field: NodeRef<html::Input>, day: &str| {
        if let Some(field) = field.get_untracked() {
            field.set_value(day);
        }
    };
    let set_from = move |day: &str| {
        let at = format::from_local_input(&format!("{day}T00:00"));
        change(&|filters| filters.date_from = at);
    };
    let set_to = move |day: &str| {
        let at = format::from_local_input(&format!("{day}T23:59:59.999"));
        change(&|filters| filters.date_to = at);
    };
    // A day can also be typed, and `min` and `max` do not stop that. Only when the field is left:
    // half of a year is a year too.
    let backwards = move || {
        let (from, to) = (from.get_untracked()?, to.get_untracked()?);
        (from > to).then_some((from, to))
    };
    view! {
        <div class="inbox-filters" role="group" aria-label="Search filters">
            <select
                class="inbox-filters__select"
                aria-label="Look for"
                on:change:target=move |event| {
                    mail.files.set(event.target().value() == "files");
                    mail.rows.set(Vec::new());
                    mail.hits.set(Vec::new());
                    mail.load.set(Load::Loading);
                    mail.load_rows();
                }
            >
                <option value="mail">"Messages"</option>
                <option value="files" selected=mail.files.get_untracked()>"Files"</option>
            </select>
            <select
                class="inbox-filters__select"
                aria-label="Account"
                on:change:target=move |event| {
                    let id = event.target().value().parse().ok();
                    // A folder of another account would find nothing.
                    change(&|filters| (filters.account_id, filters.folder_id) = (id, None));
                }
            >
                <option value="">"All accounts"</option>
                {move || {
                    let chosen = account.get_untracked();
                    let option = |(id, name, _)| {
                        view! { <option value=id selected=chosen == Some(id)>{name}</option> }
                    };
                    accounts.get().into_iter().map(option).collect_view()
                }}
            </select>
            <select
                class="inbox-filters__select"
                aria-label="Folder"
                on:change:target=move |event| {
                    let id = event.target().value().parse().ok();
                    change(&|filters| filters.folder_id = id);
                }
            >
                <option value="">"All folders"</option>
                {move || {
                    let chosen = mail.filters.with_untracked(|filters| filters.folder_id);
                    let option = |(id, name)| {
                        view! { <option value=id selected=chosen == Some(id)>{name}</option> }
                    };
                    let mut accounts = accounts.get();
                    accounts.retain(|(id, ..)| account.get().is_none_or(|account| account == *id));
                    accounts
                        .into_iter()
                        .map(|(_, name, folders)| {
                            let folders = folders.into_iter().map(option).collect_view();
                            view! { <optgroup label=name>{folders}</optgroup> }
                        })
                        .collect_view()
                }}
            </select>
            <label class="inbox-filters__date">
                "From"
                <input
                    type="date"
                    value=day(first.date_from)
                    max=move || to.get()
                    node_ref=first_day
                    on:change:target=move |event| set_from(&event.target().value())
                    on:blur=move |_| {
                        if let Some((from, _)) = backwards() {
                            set_to(&from);
                            show(last_day, &from);
                        }
                    }
                />
            </label>
            <label class="inbox-filters__date">
                "To"
                <input
                    type="date"
                    value=day(first.date_to)
                    min=move || from.get()
                    node_ref=last_day
                    on:change:target=move |event| set_to(&event.target().value())
                    on:blur=move |_| {
                        if let Some((_, to)) = backwards() {
                            set_from(&to);
                            show(first_day, &to);
                        }
                    }
                />
            </label>
            <Show when=move || !mail.files.get()>
                <label class="inbox-filters__attach">
                    <input
                        type="checkbox"
                        checked=mail.filters.with_untracked(|filters| filters.has_attachments)
                        on:change:target=move |event| {
                            let only = event.target().checked();
                            change(&|filters| filters.has_attachments = only);
                        }
                    />
                    "Has attachments"
                </label>
            </Show>
        </div>
    }
}

/// The host returns 200 files at most, so all the rows are on the page.
#[component]
pub fn Files(mail: Mail) -> impl IntoView {
    let filled = Memo::new(move |_| mail.hits.with(|hits| !hits.is_empty()));
    view! {
        <Show when=move || filled.get() fallback=move || view! { <Nothing mail /> }>
            <div
                class="msg-list"
                role="list"
                aria-label="Files"
                style="height: 100%; overflow-y: auto"
            >
                <For each=move || mail.hits.get() key=|hit| hit.id let:hit>
                    <File mail hit />
                </For>
            </div>
        </Show>
    }
}

#[component]
fn File(mail: Mail, hit: AttachmentSearchHit) -> impl IntoView {
    let (id, message) = (hit.id, hit.message_id);
    let selected = Memo::new(move |_| match mail.preview.get() {
        Some(file) => file.id == id,
        None => mail.open.get() == Some(message),
    });
    let sender = format::person(&hit.from_name, &hit.from_address);
    let time = move || {
        let now = Local::at(mail.now.get());
        let date = hit
            .date
            .map(|date| format::message_time(Local::at(date), now));
        date.unwrap_or_default()
    };
    let subject = format::subject(&hit.subject);
    let name = hit.filename.clone();
    let label = format!("{name}, {subject}, {sender}");
    let (preview, download) = (format!("Preview {name}"), format!("Download {name}"));
    let size = hit.size.map(format::bytes);
    let shown = hit.clone();
    view! {
        <div
            class="attach-row"
            class=("attach-row--selected", selected)
            style=format!("height: {ROW_HEIGHT}px")
            role="listitem"
            aria-label=label
            aria-current=move || selected.get().then_some("true")
            tabindex="0"
            on:click=move |_| mail.open_row(message)
            on:keydown=move |event| {
                // A key pressed on a button inside the row belongs to that button.
                let own = event.target() == event.current_target();
                if own && matches!(event.key().as_str(), "Enter" | " ") {
                    event.prevent_default();
                    mail.open_row(message);
                }
            }
        >
            <span
                class="attach-row__stripe"
                style=format::account_colour(hit.account_id)
                aria-hidden="true"
            ></span>
            <span class="attach-row__icon" aria-hidden="true">
                <Glyph icon=Icon::File size=15 />
            </span>
            <span class="attach-row__body">
                <span class="attach-row__top">
                    <span class="attach-row__name">{name}</span>
                    {size.map(|size| view! { <span class="attach-row__size">{size}</span> })}
                </span>
                <span class="attach-row__context">
                    <span class="attach-row__subject">{subject}</span>
                    <span class="attach-row__meta">{sender} " · " {time}</span>
                </span>
            </span>
            <button
                type="button"
                class="attach-row__action"
                aria-label=preview
                title="Preview"
                on:click=move |event| {
                    event.stop_propagation();
                    mail.preview.set(Some(shown.clone()));
                }
            >
                <Glyph icon=Icon::Eye size=15 />
            </button>
            <button
                type="button"
                class="attach-row__action"
                aria-label=download
                title="Download"
                on:click=move |event| {
                    event.stop_propagation();
                    save(mail, id);
                }
            >
                <Glyph icon=Icon::Download size=15 />
            </button>
        </div>
    }
}

fn save(mail: Mail, file: i64) {
    mail.run(async move { host::download(file).await.map(drop) });
}

/// What can be shown without another program. The rest can be saved.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Kind {
    Image,
    Text,
    Other,
}

fn kind(name: &str, mime_type: Option<&str>, size: Option<i64>) -> Kind {
    const TEXTS: [&str; 5] = ["txt", "csv", "log", "md", "json"];
    let mime_type = mime_type.unwrap_or_default().to_ascii_lowercase();
    // Some programs do not say what a file is.
    let unknown = matches!(mime_type.as_str(), "" | "application/octet-stream");
    let ending = name.rsplit_once('.');
    let text = ending
        .is_some_and(|(_, ending)| TEXTS.iter().any(|text| text.eq_ignore_ascii_case(ending)));
    match mime_type.split('/').next() {
        _ if size.is_some_and(|size| size > PREVIEW_LIMIT) => Kind::Other,
        Some("image") => Kind::Image,
        Some("text") => Kind::Text,
        _ if mime_type == "application/json" || unknown && text => Kind::Text,
        _ => Kind::Other,
    }
}

/// The text inside a `data:` address.
fn decode(data_url: &str) -> Option<String> {
    let (head, content) = data_url.split_once(',')?;
    // One character for every byte.
    let bytes = window().atob(content).ok()?;
    let bytes = bytes.chars().map(|byte| byte as u8).collect::<Vec<_>>();
    // A name that the browser does not know counts as none.
    let decoder = web_sys::TextDecoder::new_with_label(charset(head));
    let decoder = decoder.or_else(|_| web_sys::TextDecoder::new()).ok()?;
    decoder.decode_with_u8_array(&bytes).ok()
}

/// What the message said about the letters of the file.
fn charset(head: &str) -> &str {
    let mut parameters = head.split(';');
    let named = parameters.find_map(|parameter| parameter.strip_prefix("charset="));
    named.unwrap_or("utf-8")
}

#[component]
pub fn Preview(mail: Mail, file: AttachmentSearchHit) -> impl IntoView {
    let (id, message) = (file.id, file.message_id);
    let kind = kind(&file.filename, file.mime_type.as_deref(), file.size);
    let content = LocalResource::new(move || async move {
        match kind {
            Kind::Other => Ok(None),
            _ => host::preview(id).await,
        }
    });
    // The browser does not know every kind of picture.
    let broken = RwSignal::new(false);
    let name = file.filename;
    let title = name.clone();
    let state = |line: &'static str, detail: String| {
        view! {
            <div class="attach-preview__state">
                <span class="attach-preview__fallback-icon" aria-hidden="true">
                    <Glyph icon=Icon::File size=28 />
                </span>
                <span>{line}</span>
                <span class="inbox-state__detail">{detail}</span>
            </div>
        }
        .into_any()
    };
    let body = {
        let name = name.clone();
        move || match (if broken.get() { Kind::Other } else { kind }, content.get()) {
            (Kind::Other, _) => state(
                "No preview for this type of file.",
                "Use Download to open it in another app.".into(),
            ),
            (_, None) => view! {
                <div class="attach-preview__state" role="status">
                    <span class="inbox-state__spinner" aria-hidden="true"></span>
                    <span>"Loading preview…"</span>
                </div>
            }
            .into_any(),
            (_, Some(Err(error))) => view! {
                <div role="alert">{state("Couldn’t load this file.", error)}</div>
            }
            .into_any(),
            (Kind::Image, Some(Ok(Some(file)))) => view! {
                <img
                    class="attach-preview__image"
                    src=file.data_url
                    alt=name.clone()
                    on:error=move |_| broken.set(true)
                />
            }
            .into_any(),
            (Kind::Text, Some(Ok(Some(file)))) => match decode(&file.data_url) {
                Some(text) => view! { <pre class="attach-preview__text">{text}</pre> }.into_any(),
                None => state("Couldn’t load this file.", String::new()),
            },
            (_, Some(Ok(None))) => state(
                "Preview unavailable.",
                "The file may not be downloaded yet. Try Download.".into(),
            ),
        }
    };
    view! {
        <section class="attach-preview" aria-label="File preview">
            <header class="attach-preview__header">
                <button
                    type="button"
                    class="attach-preview__close"
                    aria-label="Close preview"
                    on:click=move |_| mail.preview.set(None)
                >
                    <Glyph icon=Icon::Close size=15 />
                </button>
                <span class="attach-preview__icon" aria-hidden="true">
                    <Glyph icon=Icon::File size=15 />
                </span>
                <span class="attach-preview__name" title=title>{name}</span>
                {file.size.map(|size| view! {
                    <span class="attach-preview__size">{format::bytes(size)}</span>
                })}
            </header>
            <div class="attach-preview__body">{body}</div>
            <footer class="attach-preview__actions">
                <IconButton
                    tip="Open message"
                    icon=Icon::Mail
                    on:click=move |_| mail.open_row(message)
                />
                <IconButton tip="Download" icon=Icon::Download on:click=move |_| save(mail, id) />
            </footer>
        </section>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_letters_of_a_file_are_named_in_its_address() {
        assert_eq!(charset("data:text/plain;charset=koi8-u;base64"), "koi8-u");
        assert_eq!(charset("data:text/plain;base64"), "utf-8");
    }

    #[test]
    fn only_small_images_and_text_are_shown() {
        let large = PREVIEW_LIMIT + 1;
        for (name, mime_type, size, shown) in [
            ("", "IMAGE/png", 1, Kind::Image),
            ("", "text/csv", PREVIEW_LIMIT, Kind::Text),
            ("", "text/csv", large, Kind::Other),
            ("a.txt", "application/pdf", 10, Kind::Other),
            ("notes.TXT", "application/octet-stream", 10, Kind::Text),
            ("notes.txt", "", 10, Kind::Text),
            ("notes.txt", "", large, Kind::Other),
            ("list", "application/json", 10, Kind::Text),
            ("setup.exe", "application/octet-stream", 10, Kind::Other),
            ("txt", "application/octet-stream", 10, Kind::Other),
        ] {
            let found = kind(name, Some(mime_type), Some(size));
            assert_eq!(found, shown, "{name} {mime_type} {size}");
        }
        assert_eq!(kind("", None, None), Kind::Other);
    }
}
