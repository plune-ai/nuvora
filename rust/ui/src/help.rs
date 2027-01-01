//! Short answers, without leaving the app.

use crate::{app::Mail, modal::Modal};
use leptos::prelude::*;

const HELP: [(&str, &[&str]); 6] = [
    (
        "Accounts",
        &[
            "Settings → Accounts connects another mailbox: Google, Microsoft, or any IMAP or POP3 server.",
            "When a sign-in has expired, Settings → Accounts offers to sign in again. Your mail stays where it is.",
            "Mail that is written without a connection waits in the Outbox and goes out later.",
        ],
    ),
    (
        "Mail",
        &[
            "Snooze hides a message until the time you choose.",
            "“Remind me” brings your own message back to the top of the inbox if nobody has replied.",
            "A reply that is sent later can wait in the Outbox if somebody writes first: turn on “Not if somebody replies first”.",
            "Right-click a message or a folder for more: labels, moving, blocking a sender, renaming.",
            "Ctrl or Shift with a click selects several messages, and Ctrl + A selects them all.",
            "Ctrl with ↑ or ↓ goes through the list without opening a message.",
            "Rules sort new mail as it arrives.",
            "Settings → Templates keeps texts you write often. “Insert a template” under a message puts one in.",
            "The tab General has the theme and the accent colour.",
            "The tab General can turn on a summary once a day: what is unread and what waits for a reply.",
            "The tab Backup takes in mail, contacts and events from files: .eml, .mbox, .vcf and .ics.",
            "The tab Shortcuts lists the keys, and you can change them.",
        ],
    ),
    (
        "Calendar",
        &[
            "An invitation in a message has a card below the text. Your answer goes to the organizer.",
            "Reminders appear while Nuvora is running.",
            "A new event stays on this computer, or goes to the online calendar you choose.",
            "Your own event in a Google or Microsoft calendar can be changed here. One with guests, one that repeats, and one from another server open where they live.",
        ],
    ),
    (
        "Assistant and agents",
        &[
            "The assistant sums up a conversation and helps with a reply. Settings → Assistant connects a language model.",
            "The model can be online, on your own server, or in an agent that is installed on this computer, such as OpenCode or Gemini CLI. The agent uses your own sign-in, and it may only write.",
            "An agent is another program on this computer that may work with your mail. Settings → Agents lets one in and says what it may do.",
            "Nuvora asks you before an agent sends a message, answers an invitation or moves an event. Without your answer nothing happens.",
            "The log in Settings → Agents shows what agents did, and takes a change back.",
        ],
    ),
    (
        "Apps",
        &["A web app opens in its own window. It sees neither your mail nor the other apps."],
    ),
    (
        "Privacy",
        &[
            "Remote images stay blocked until you allow them, and tracking pixels are named.",
            "Your mail is stored on this computer, and passwords in the keychain of the system.",
            "The tab Backup copies your mail to a folder you choose. Passwords are not in it.",
        ],
    ),
];

#[component]
pub fn HelpWindow(mail: Mail, #[prop(into)] leave: Callback<()>) -> impl IntoView {
    let sections = HELP.map(|(title, answers)| {
        let answers = answers.iter().map(|answer| view! { <li>{*answer}</li> });
        view! {
            <section class="help-modal__section">
                <h3 class="help-modal__title">{title}</h3>
                <ul class="help-modal__list">{answers.collect_view()}</ul>
            </section>
        }
    });
    view! {
        <Modal title="Help" class="help-modal" leave>
            // Nothing inside takes the focus, so the text itself does: arrow keys scroll it.
            <div class="compose__form help-modal__body" tabindex="0">
                <button
                    type="button"
                    class="compose__attach help-modal__tour"
                    on:click=move |_| {
                        leave.run(());
                        mail.tour_again();
                    }
                >
                    "Show the tour again"
                </button>
                {sections.collect_view()}
            </div>
        </Modal>
    }
}
