//! Attaching a file from Google Drive.

use crate::{
    app::{TYPING, after},
    draft::Draft,
    format, host,
    modal::Modal,
    modal::focused,
};
use leptos::{prelude::*, task::spawn_local};
use nuvora_core::view::DriveFile;

#[derive(Clone, PartialEq)]
enum Shown {
    Loading,
    /// The person has not allowed Nuvora to read the Drive.
    Ask,
    Files(Vec<DriveFile>),
    Failed(String),
}

/// What is said under the name of a file.
fn about(file: &DriveFile) -> String {
    let size = file.size.map(format::bytes);
    let how = match (&file.saved_as, file.attachable) {
        (Some(ending), _) => Some(format!("attaches as .{ending}")),
        (None, false) if file.size.is_some() => Some("too large to attach".into()),
        (None, false) => Some("can’t be attached".into()),
        (None, true) => None,
    };
    let parts: Vec<_> = size.into_iter().chain(how).collect();
    parts.join(" · ")
}

#[component]
pub fn DrivePicker(
    /// Whose Drive it is.
    account: i64,
    draft: RwSignal<Draft>,
    #[prop(into)] leave: Callback<()>,
) -> impl IntoView {
    let query = RwSignal::new(String::new());
    let shown = RwSignal::new(Shown::Loading);
    let connecting = RwSignal::new(false);
    // The file that is being downloaded.
    let taking = RwSignal::new(None::<String>);

    let load = move || {
        let asked = query.get_untracked();
        spawn_local(async move {
            let answer = host::drive_files(account, asked.clone()).await;
            // The window may be closed by now, and an old answer must not replace a newer one.
            if query.try_get_untracked().as_ref() == Some(&asked) {
                shown.set(match answer {
                    Ok(Some(files)) => Shown::Files(files),
                    Ok(None) => Shown::Ask,
                    Err(why) => Shown::Failed(why),
                });
            }
        });
    };
    load();
    let search = move |text: String| {
        query.set(text.clone());
        let same = move || query.try_get_untracked().as_ref() == Some(&text);
        after(TYPING, move || same().then(load).unwrap_or_default());
    };
    let connect = move |_| {
        connecting.set(true);
        spawn_local(async move {
            let answer = host::connect_drive(account).await;
            if connecting.try_set(false).is_some() {
                return;
            }
            match answer {
                Ok(true) => {
                    shown.set(Shown::Loading);
                    load();
                }
                Ok(false) => {}
                Err(why) => shown.set(Shown::Failed(why)),
            }
        });
    };
    let take = move |id: String| {
        taking.set(Some(id.clone()));
        spawn_local(async move {
            let answer = host::attach_drive_file(account, id).await;
            if taking.try_set(None).is_some() {
                return;
            }
            match answer {
                Ok(Some(file)) => {
                    draft.update(|draft| draft.attach(vec![file]));
                    leave.run(());
                }
                Ok(None) => shown.set(Shown::Ask),
                Err(why) => shown.set(Shown::Failed(why)),
            }
        });
    };
    let row = move |file: DriveFile| {
        let about = about(&file);
        let DriveFile { id, name, .. } = file;
        let mine = id.clone();
        let label = move || match taking.with(|taking| taking.as_ref() == Some(&mine)) {
            true => "Attaching…",
            false => "Attach",
        };
        view! {
            <li class="rules__item">
                <span class="rules__item-body">
                    <span class="rules__item-name">{name.clone()}</span>
                    <span class="rules__item-summary">{about}</span>
                </span>
                <span class="rules__item-actions">
                    <button
                        type="button"
                        aria-label=format!("Attach {name}")
                        disabled=move || !file.attachable || taking.with(Option::is_some)
                        on:click=move |_| take(id.clone())
                    >
                        {label}
                    </button>
                </span>
            </li>
        }
    };
    let list = move || match shown.get() {
        Shown::Loading => view! { <li class="msg-list__empty">"Loading…"</li> }.into_any(),
        Shown::Files(files) if files.is_empty() => {
            view! { <li class="msg-list__empty">"Nothing found."</li> }.into_any()
        }
        Shown::Files(files) => files.into_iter().map(row).collect_view().into_any(),
        Shown::Ask | Shown::Failed(_) => ().into_any(),
    };
    let failure = move || match shown.get() {
        Shown::Failed(why) => Some(view! {
            <p class="compose__error" role="alert">{why}</p>
        }),
        _ => None,
    };
    let asks = Memo::new(move |_| shown.with(|shown| *shown == Shown::Ask));
    view! {
        <Modal title="Attach from Drive" class="rules" leave>
            {failure}
            <Show
                when=move || asks.get()
                fallback=move || view! {
                    <div class="rules__list-wrap">
                        <div class="contacts__filter">
                            <input
                                type="search"
                                class="compose__input"
                                placeholder="Search Drive…"
                                aria-label="Search Drive"
                                autofocus
                                use:focused
                                on:input:target=move |event| search(event.target().value())
                            />
                        </div>
                        <ul class="rules__list">{list}</ul>
                    </div>
                }
            >
                <div class="drive-consent">
                    <p>
                        "Nuvora needs your permission to read this account’s Drive. Signing in for \
                         mail didn’t ask for it, so nothing is shared until you approve."
                    </p>
                    <button
                        type="button"
                        class="compose__send"
                        disabled=connecting
                        on:click=connect
                    >
                        {move || match connecting.get() {
                            true => "Waiting for Google…",
                            false => "Connect Drive",
                        }}
                    </button>
                </div>
            </Show>
        </Modal>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_says_what_will_be_attached() {
        let file = |size, saved_as: Option<&str>, attachable| {
            about(&DriveFile {
                id: "1".into(),
                name: "Plan".into(),
                size,
                saved_as: saved_as.map(str::to_owned),
                attachable,
            })
        };
        assert_eq!(file(None, Some("pdf"), true), "attaches as .pdf");
        assert_eq!(file(None, None, false), "can’t be attached");
        assert!(file(Some(30 << 20), None, false).ends_with(" · too large to attach"));
        assert_eq!(file(Some(820), None, true), format::bytes(820));
    }
}
