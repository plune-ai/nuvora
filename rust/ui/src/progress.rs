//! How far a long synchronization is, with a way to stop it.

use crate::{app::Mail, format, host};
use leptos::prelude::*;
use nuvora_core::view::Progress;
use std::collections::BTreeMap;

/// The accounts that are downloading mail now. Every pass looks into every folder, mostly to
/// find nothing: an account comes in only with its first stored message.
#[derive(Clone, Default)]
struct Running(BTreeMap<i64, Progress>);

impl Running {
    fn hear(&mut self, progress: Progress) {
        let account = progress.account_id;
        if progress.done {
            self.0.remove(&account);
        } else if progress.stored > 0 || self.0.contains_key(&account) {
            self.0.insert(account, progress);
        }
    }
}

#[component]
pub fn SyncProgress(mail: Mail) -> impl IntoView {
    let running = RwSignal::new(Running::default());
    host::on("sync:progress", move |progress: Progress| {
        // Nothing to draw for a pass without news.
        let news = running.with_untracked(|running| {
            progress.stored > 0 || running.0.contains_key(&progress.account_id)
        });
        if news {
            running.update(|running| running.hear(progress));
        }
    });
    let accounts =
        Memo::new(move |_| running.with(|running| running.0.keys().copied().collect::<Vec<_>>()));
    let row = move |id: i64| {
        let name = move || {
            mail.accounts.with(|accounts| {
                let account = accounts.iter().flatten().find(|account| account.id == id);
                account.map(format::account_name).unwrap_or_default()
            })
        };
        let text = move || {
            running.with(|running| running.0.get(&id).map(|progress| words(&name(), progress)))
        };
        // The same bar counts messages from a file: there is no server to stop.
        let server = Memo::new(move |_| {
            running.with(|running| {
                let folder = running
                    .0
                    .get(&id)
                    .and_then(|progress| progress.folder.as_deref());
                folder != Some("Imported")
            })
        });
        view! {
            <div class="sync-progress__row">
                <span class="sync-progress__spinner" aria-hidden="true"></span>
                <span class="sync-progress__label">{text}</span>
                <Show when=move || server.get()>
                    <button
                        type="button"
                        class="sync-progress__cancel"
                        aria-label=move || format!("Stop downloading {}", name())
                        on:click=move |_| mail.run(host::cancel_sync(id))
                    >
                        "Stop"
                    </button>
                </Show>
            </div>
        }
    };
    view! {
        <Show when=move || !accounts.with(Vec::is_empty)>
            <section class="sync-progress" aria-label="Downloads">
                <For each=move || accounts.get() key=|id| *id let:id>
                    {row(id)}
                </For>
            </section>
        </Show>
    }
}

fn words(account: &str, progress: &Progress) -> String {
    let folder = progress.folder.as_deref().unwrap_or_default();
    let mail = match progress.stored {
        1 => "1 message".into(),
        stored => format!("{stored} messages"),
    };
    match progress.folder_count {
        ..=1 => format!("{account} · {folder} · {mail}"),
        count => format!(
            "{account} · {folder}, folder {} of {count} · {mail}",
            progress.folder_index
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_download_is_shown_until_it_is_done() {
        let step = |stored, done| Progress {
            account_id: 1,
            folder: Some("INBOX".into()),
            folder_index: 2,
            folder_count: 5,
            stored,
            done,
        };
        let mut running = Running::default();
        running.hear(step(0, false));
        assert!(running.0.is_empty());
        running.hear(step(1, false));
        assert_eq!(
            words("Me", &running.0[&1]),
            "Me · INBOX, folder 2 of 5 · 1 message"
        );
        running.hear(step(0, false));
        assert_eq!(running.0.len(), 1);
        running.hear(step(0, true));
        assert!(running.0.is_empty());
    }
}
