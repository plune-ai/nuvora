//! Backup, restore, and the import of files from other programs.

use crate::{app::Mail, format, host, modal::Modal};
use leptos::{prelude::*, task::spawn_local};
use nuvora_core::view::Imported;

/// Run one thing at a time and show how it ended. Closing a system dialog ends with nothing.
#[derive(Clone, Copy)]
struct Job {
    busy: RwSignal<bool>,
    done: RwSignal<Option<String>>,
    error: RwSignal<Option<String>>,
}

impl Job {
    fn new() -> Self {
        Self {
            busy: RwSignal::new(false),
            done: RwSignal::new(None),
            error: RwSignal::new(None),
        }
    }

    fn run(self, work: impl Future<Output = host::Answer<Option<String>>> + 'static) {
        self.busy.set(true);
        self.done.set(None);
        self.error.set(None);
        spawn_local(async move {
            let answer = work.await;
            self.busy.set(false);
            match answer {
                Ok(text) => self.done.set(text),
                Err(why) => self.error.set(Some(why)),
            }
        });
    }

    fn outcome(self) -> impl IntoView {
        view! {
            {move || self.error.get().map(|why| view! {
                <p class="compose__error" role="alert">{why}</p>
            })}
            <p class="backup-modal__text" role="status">{move || self.done.get()}</p>
        }
    }
}

#[component]
pub fn BackupWindow(mail: Mail, #[prop(into)] leave: Callback<()>) -> impl IntoView {
    let (job, import) = (Job::new(), Job::new());
    let busy = Signal::derive(move || job.busy.get() || import.busy.get());
    // The first screen has no account to import into.
    let some = !mail.accounts.get_untracked().unwrap_or_default().is_empty();
    let back_up = move |_| {
        job.run(async {
            let path = host::back_up().await?;
            Ok(path.map(|path| format!("Backed up to {path}")))
        });
    };
    let restore = move |_| {
        job.run(async {
            let staged = host::restore().await?;
            Ok(staged.then(|| "Nuvora restarts with the backup…".to_owned()))
        });
    };
    view! {
        <Modal title="Backup" class="backup-modal" busy leave>
            <div class="compose__form backup-modal__body">
                <p class="backup-modal__text">
                    "A backup is a folder with all your mail, contacts, rules, signatures and \
                     attachments. Passwords are not in it: on another computer you sign in again."
                </p>
                <p class="backup-modal__text">
                    "Restoring replaces the mail on this computer with a backup and restarts \
                     Nuvora. What was here is kept in a folder next to it."
                </p>
                {job.outcome()}
            </div>
            <footer class="compose__footer">
                <button
                    type="button"
                    class="compose__attach"
                    disabled=busy
                    on:click=restore
                >
                    "Restore a backup…"
                </button>
                <span class="compose__spacer"></span>
                <button
                    type="button"
                    class="compose__send"
                    disabled=busy
                    autofocus
                    on:click=back_up
                >
                    {move || if job.busy.get() { "Working…" } else { "Back up…" }}
                </button>
            </footer>
            {some.then(|| view! { <Import mail job=import busy /> })}
        </Modal>
    }
}

fn summary(done: Imported) -> String {
    let count = |count: usize, one: &str| match count {
        0 => None,
        1 => Some(format!("1 {one}")),
        count => Some(format!("{count} {one}s")),
    };
    let new = [
        count(done.messages, "message"),
        count(done.contacts, "contact"),
        count(done.events, "event"),
    ];
    let new: Vec<_> = new.into_iter().flatten().collect();
    let mut text = match new.is_empty() {
        true => "Nothing new.".to_owned(),
        false => format!("Imported {}.", new.join(", ")),
    };
    if done.known > 0 {
        text += &format!(" {} already here.", done.known);
    }
    if done.no_address > 0 {
        text += &format!(" {} without a mail address left out.", done.no_address);
    }
    if done.unreadable > 0 {
        text += &format!(" {} could not be read.", done.unreadable);
    }
    text
}

#[component]
fn Import(mail: Mail, job: Job, busy: Signal<bool>) -> impl IntoView {
    let accounts = mail.accounts.get_untracked().unwrap_or_default();
    let account = RwSignal::new(mail.sender());
    let choices = accounts
        .iter()
        .map(|known| {
            view! {
                <option value=known.id selected=account.get_untracked() == Some(known.id)>
                    {format::account_name(known)}
                </option>
            }
        })
        .collect_view();
    let import = move |_| {
        let Some(account) = account.get_untracked() else {
            return;
        };
        job.run(async move {
            let done = host::import_files(account).await?;
            mail.refresh();
            mail.load_contacts();
            mail.events.notify();
            Ok(done.map(summary))
        });
    };
    view! {
        <div class="compose__form backup-modal__body">
                <h3 class="help-modal__title">"Import"</h3>
                <p class="backup-modal__text">
                    "Choose .eml or .mbox files with mail, .vcf files with contacts, or .ics files \
                     with events. The mail goes to the folder Imported. All of it stays on this \
                     computer and is not sent to the server."
                </p>
                <label class="compose__field">
                    <span class="compose__label">"Account"</span>
                    <select
                        class="compose__input"
                        disabled=busy
                        on:change:target=move |event| {
                            account.set(event.target().value().parse().ok());
                        }
                    >
                        {choices}
                    </select>
                </label>
                {job.outcome()}
            </div>
            <footer class="compose__footer">
                <span class="compose__spacer"></span>
                <button
                    type="button"
                    class="compose__attach"
                    disabled=move || busy.get() || account.get().is_none()
                    on:click=import
                >
                    {move || if job.busy.get() { "Importing…" } else { "Choose files…" }}
                </button>
            </footer>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_result_of_an_import_is_one_sentence() {
        let done = |messages, contacts, events, known, unreadable| {
            summary(Imported {
                messages,
                contacts,
                events,
                known,
                unreadable,
                ..Imported::default()
            })
        };
        assert_eq!(done(0, 0, 0, 0, 0), "Nothing new.");
        assert_eq!(
            done(1, 2, 1, 0, 0),
            "Imported 1 message, 2 contacts, 1 event."
        );
        assert_eq!(
            done(3, 0, 0, 4, 1),
            "Imported 3 messages. 4 already here. 1 could not be read."
        );
        let phones = Imported {
            contacts: 1,
            no_address: 2,
            ..Imported::default()
        };
        assert_eq!(
            summary(phones),
            "Imported 1 contact. 2 without a mail address left out."
        );
    }
}
