//! The calendars at Google and Microsoft next to the one on this computer: their events and the
//! access to them.

use crate::{app::Mail, host};
use leptos::{prelude::*, task::spawn_local};
use nuvora_core::view::{CalendarEvent, OnlineCalendar};

type Range = (i64, i64);
type Answer = host::Answer<Option<Vec<CalendarEvent>>>;

#[derive(Clone, PartialEq)]
struct Account {
    id: i64,
    email: String,
    calendar: OnlineCalendar,
}

#[derive(Clone, Copy)]
pub struct Online {
    /// What each account has answered, and for which days.
    answers: LocalResource<(Range, Vec<(Account, Answer)>)>,
    again: Trigger,
    /// The account whose page is open in the browser.
    connecting: RwSignal<Option<i64>>,
    /// Why the last attempt to connect did not work.
    failed: RwSignal<Option<(i64, String)>>,
}

impl Online {
    pub fn new(mail: Mail, range: Memo<Range>) -> Self {
        // A memo: the list of accounts is loaded again with every new message.
        let accounts = Memo::new(move |_| {
            let accounts = mail.accounts.get().unwrap_or_default().into_iter();
            let online = accounts.filter_map(|account| {
                Some(Account {
                    id: account.id,
                    calendar: OnlineCalendar::of(&account.provider)?,
                    email: account.email,
                })
            });
            online.collect::<Vec<_>>()
        });
        let again = Trigger::new();
        let answers = LocalResource::new(move || {
            again.track();
            let ((from, to), accounts) = (range.get(), accounts.get());
            async move {
                let mut answers = Vec::new();
                // ponytail: one after another; together, if somebody has many such accounts.
                for account in accounts {
                    let answer = host::online_events(account.id, from, to).await;
                    answers.push((account, answer));
                }
                ((from, to), answers)
            }
        });
        Self {
            answers,
            again,
            connecting: RwSignal::new(None),
            failed: RwSignal::new(None),
        }
    }

    /// Nothing while the answer for these days is on its way.
    pub fn events(self, range: Range) -> Vec<CalendarEvent> {
        let answers = self.answers.get().filter(|(of, _)| *of == range);
        let answers = answers.into_iter().flat_map(|(_, answers)| answers);
        answers
            .filter_map(|(_, answer)| answer.ok().flatten())
            .flatten()
            .collect()
    }

    fn connect(self, account: i64) {
        self.connecting.set(Some(account));
        self.failed.set(None);
        spawn_local(async move {
            let answer = host::connect_calendar(account).await;
            // The person may have left the calendar, or stopped waiting.
            let Some(waiting) = self.connecting.try_get_untracked() else {
                return;
            };
            if waiting == Some(account) {
                self.connecting.set(None);
            }
            match answer {
                Ok(true) => self.again.notify(),
                Ok(false) => {}
                Err(why) => self.failed.set(Some((account, why))),
            }
        });
    }
}

/// What stands between a person and their online calendars.
#[component]
pub fn Notes(online: Online) -> impl IntoView {
    let connect = move |(account, calendar): (i64, OnlineCalendar), label: &'static str| {
        move || match online.connecting.get() == Some(account) {
            true => view! {
                <button type="button" disabled>"Waiting for " {calendar.name()} "…"</button>
                " "
                <button type="button" on:click=move |_| online.connecting.set(None)>
                    "Cancel"
                </button>
            }
            .into_any(),
            false => view! {
                <button type="button" on:click=move |_| online.connect(account)>{label}</button>
            }
            .into_any(),
        }
    };
    let note = move |(account, answer): (Account, Answer)| {
        let Account {
            id,
            email,
            calendar,
        } = account;
        let failed = online.failed.get().filter(|(of, _)| *of == id);
        let failed = failed.map(|(_, why)| why);
        match (answer, failed) {
            (Ok(Some(_)), _) => None,
            (Ok(None), None) => Some(view! {
                <p class="cal-note">
                    {email} "’s calendar isn’t connected. " {connect((id, calendar), "Connect")}
                </p>
            }
            .into_any()),
            (Ok(None), Some(why)) => Some(view! {
                <p class="cal-note cal-note--error" role="alert">
                    {email} "’s calendar isn’t connected: " {why} " " {connect((id, calendar), "Connect")}
                </p>
            }
            .into_any()),
            (Err(why), failed) => Some(view! {
                <p class="cal-note cal-note--error" role="alert">
                    {email} "’s calendar couldn’t be loaded: " {failed.unwrap_or(why)}
                    <span class="cal-note__actions">
                        <button type="button" on:click=move |_| online.again.notify()>
                            "Retry"
                        </button>
                        " "
                        {connect((id, calendar), "Reconnect")}
                    </span>
                </p>
            }
            .into_any()),
        }
    };
    move || {
        let (_, answers) = online.answers.get()?;
        let notes: Vec<_> = answers.into_iter().filter_map(note).collect();
        (!notes.is_empty()).then(|| view! { <div class="cal-notes">{notes}</div> })
    }
}
