//! The calendars at Google, at Microsoft and on other servers next to the one on this computer: their events and the
//! access to them.

use crate::{
    app::Mail,
    event::Head,
    host,
    icons::{Glyph, Icon},
    modal::Dialog,
};
use leptos::{prelude::*, task::spawn_local};
use nuvora_core::view::{CalendarEvent, CalendarServer, OnlineCalendar};

type Range = (i64, i64);
type Answer = host::Answer<Option<Vec<CalendarEvent>>>;
type OnServer = (CalendarServer, host::Answer<Vec<CalendarEvent>>);

#[derive(Clone, PartialEq)]
struct Account {
    id: i64,
    email: String,
    calendar: OnlineCalendar,
}

/// A calendar for a new event.
#[derive(Clone, Debug, PartialEq)]
pub enum Place {
    /// This computer, for an account with this address.
    Here(i64, String),
    Account(i64, OnlineCalendar, String),
    /// The server, the address of the calendar there, its name, and what else to say about it.
    Server(i64, String, String, String),
}

impl Place {
    pub fn name(&self) -> String {
        match self {
            Self::Here(..) => "This device".into(),
            Self::Account(_, calendar, _) => calendar.name().into(),
            Self::Server(_, _, name, _) => name.clone(),
        }
    }

    pub fn detail(&self) -> String {
        match self {
            Self::Here(_, detail) | Self::Account(_, _, detail) | Self::Server(_, _, _, detail) => {
                detail.clone()
            }
        }
    }
}

#[derive(Clone, Copy)]
pub struct Online {
    mail: Mail,
    /// What each account has answered, and for which days.
    answers: LocalResource<(Range, Vec<(Account, Answer)>)>,
    /// The same for the servers that a person has added.
    servers: LocalResource<(Range, host::Answer<Vec<OnServer>>)>,
    /// The window for a server: a new one, or one that is here already.
    pub adding: RwSignal<Option<CalendarServer>>,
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
        let servers = LocalResource::new(move || {
            again.track();
            let (from, to) = range.get();
            async move {
                let known = async {
                    let mut answers = Vec::new();
                    for server in host::calendar_servers().await? {
                        let answer = host::server_events(server.id, from, to).await;
                        answers.push((server, answer));
                    }
                    Ok(answers)
                };
                ((from, to), known.await)
            }
        });
        Self {
            mail,
            answers,
            servers,
            adding: RwSignal::new(None),
            again,
            connecting: RwSignal::new(None),
            failed: RwSignal::new(None),
        }
    }

    /// Nothing while the answer for these days is on its way.
    pub fn events(self, range: Range) -> Vec<CalendarEvent> {
        let answers = self.answers.get().filter(|(of, _)| *of == range);
        let answers = answers.into_iter().flat_map(|(_, answers)| answers);
        let servers = self.servers.get().filter(|(of, _)| *of == range);
        let servers = servers.into_iter().filter_map(|(_, servers)| servers.ok());
        let servers = servers.flatten().filter_map(|(_, answer)| answer.ok());
        answers
            .filter_map(|(_, answer)| answer.ok().flatten())
            .chain(servers)
            .flatten()
            .collect()
    }

    /// Something has changed there.
    pub fn refresh(self) {
        self.again.notify();
    }

    /// Where a new event can go besides this computer.
    pub fn places(self) -> Vec<Place> {
        let accounts = self.mail.accounts.get().unwrap_or_default().into_iter();
        let accounts = accounts.filter_map(|account| {
            let calendar = OnlineCalendar::of(&account.provider)?;
            Some(Place::Account(account.id, calendar, account.email))
        });
        let servers = self.servers().into_iter().flat_map(|(server, _)| {
            let host = host_of(&server.address);
            let alone = server.calendars.len() == 1;
            server.calendars.into_iter().map(move |calendar| {
                let (name, detail) = match alone {
                    true => (host.clone(), OnlineCalendar::CalDav.name().to_owned()),
                    false => (calendar.name, host.clone()),
                };
                Place::Server(server.id, calendar.url, name, detail)
            })
        });
        accounts.chain(servers).collect()
    }

    fn servers(self) -> Vec<OnServer> {
        let servers = self.servers.get();
        servers
            .and_then(|(_, servers)| servers.ok())
            .unwrap_or_default()
    }

    fn remove(self, id: i64) {
        self.mail.run(async move {
            host::remove_calendar_server(id).await?;
            // The calendar may be closed by now.
            if self.adding.try_get_untracked().is_some() {
                self.again.notify();
            }
            Ok(())
        });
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
    let broken = move |(server, answer): OnServer| {
        let why = answer.err()?;
        let known = server.clone();
        Some(
            view! {
                <p class="cal-note cal-note--error" role="alert">
                    {host_of(&server.address)} "’s calendar couldn’t be loaded: " {why}
                    <span class="cal-note__actions">
                        <button type="button" on:click=move |_| online.again.notify()>
                            "Retry"
                        </button>
                        " "
                        <button
                            type="button"
                            on:click=move |_| online.adding.set(Some(known.clone()))
                        >
                            "Reconnect"
                        </button>
                    </span>
                </p>
            }
            .into_any(),
        )
    };
    move || {
        let answers = online.answers.get().map(|(_, answers)| answers);
        let answers = answers.into_iter().flatten().filter_map(note);
        let broken = online.servers().into_iter().filter_map(broken);
        let notes: Vec<_> = answers.chain(broken).collect();
        (!notes.is_empty()).then(|| view! { <div class="cal-notes">{notes}</div> })
    }
}

/// A server as a person knows it.
fn host_of(address: &str) -> String {
    let (_, rest) = address.split_once("://").unwrap_or(("", address));
    rest.split('/').next().unwrap_or(rest).to_owned()
}

/// The servers that a person has added, and the way to add one.
#[component]
pub fn Servers(online: Online) -> impl IntoView {
    let server = move |(server, _): OnServer| {
        let name = host_of(&server.address);
        view! {
            <span class="cal-legend__item">
                <span
                    class="cal-legend__edge cal-legend__edge--online"
                    aria-hidden="true"
                ></span>
                <Glyph icon=Icon::Lock size=11 />
                {name.clone()} " · read-only"
                <button
                    type="button"
                    class="cal-legend__action"
                    aria-label=format!("Remove {name}")
                    on:click=move |_| online.remove(server.id)
                >
                    "Remove"
                </button>
            </span>
        }
    };
    view! {
        {move || online.servers().into_iter().map(server).collect_view()}
        <button
            type="button"
            class="cal-legend__action"
            on:click=move |_| online.adding.set(Some(CalendarServer::default()))
        >
            "Add a calendar…"
        </button>
    }
}

#[component]
pub fn AddServer(online: Online, server: CalendarServer) -> impl IntoView {
    let known = server.id != 0;
    let address = RwSignal::new(server.address);
    let user = RwSignal::new(server.user);
    let password = RwSignal::new(String::new());
    let busy = RwSignal::new(false);
    let error = RwSignal::new(None::<String>);
    let leave = Callback::new(move |()| online.adding.set(None));
    let refused = move || {
        error.with(|why| {
            why.as_ref()
                .is_some_and(|why| why.starts_with("The server refused"))
        })
    };
    let add = move |submit: web_sys::SubmitEvent| {
        submit.prevent_default();
        if busy.get_untracked() {
            return;
        }
        busy.set(true);
        error.set(None);
        let (address, user) = (address.get_untracked(), user.get_untracked());
        let password = password.get_untracked();
        spawn_local(async move {
            let added = host::add_calendar_server(address, user, password).await;
            busy.set(false);
            match added {
                Ok(()) => {
                    online.again.notify();
                    leave.run(());
                }
                Err(why) => error.set(Some(why)),
            }
        });
    };
    view! {
        <Dialog label="Add a calendar" class="cal-overlay" busy leave>
            <div class="cal-modal">
                <Head title="Add a calendar" leave />
                <form class="cal-modal__form" on:submit=add>
                    <div class="cal-modal__body">
                        <label class="cal-field">
                            <span class="cal-field__label">"Address"</span>
                            <input
                                class="cal-input"
                                inputmode="url"
                                placeholder="https://cloud.example.test"
                                aria-describedby="server-address-hint"
                                required
                                value=address.get_untracked()
                                // The address of a server that is here already is what it is.
                                readonly=known
                                autofocus=!known
                                on:input:target=move |event| address.set(event.target().value())
                            />
                            <span id="server-address-hint" class="cal-field__hint">
                                "The address of your server. Nuvora looks for the calendars there."
                            </span>
                        </label>
                        <div class="cal-grid cal-grid--halves">
                            <label class="cal-field">
                                <span class="cal-field__label">"User name"</span>
                                <input
                                    class="cal-input"
                                    autocomplete="off"
                                    required
                                    value=user.get_untracked()
                                    readonly=known
                                    on:input:target=move |event| user.set(event.target().value())
                                />
                            </label>
                            <label class="cal-field">
                                <span class="cal-field__label">"Password"</span>
                                <input
                                    type="password"
                                    class="cal-input"
                                    autocomplete="off"
                                    required
                                    aria-invalid=move || refused().to_string()
                                    autofocus=known
                                    on:input:target=move |event| password.set(event.target().value())
                                />
                            </label>
                        </div>
                        {move || match error.get() {
                            Some(why) => view! {
                                <p class="cal-error" role="alert">
                                    <Glyph icon=Icon::Alert size=14 />
                                    {why}
                                </p>
                            }
                            .into_any(),
                            None => view! {
                                <p class="cal-field__hint">
                                    "The password is kept in the credential store of this computer."
                                </p>
                            }
                            .into_any(),
                        }}
                    </div>
                    <footer class="cal-modal__foot cal-editor__footer">
                        <button
                            type="button"
                            class="cal-btn"
                            disabled=busy
                            on:click=move |_| leave.run(())
                        >
                            "Cancel"
                        </button>
                        <button type="submit" class="cal-btn cal-btn--primary" disabled=busy>
                            {move || if busy.get() { "Adding…" } else { "Add calendar" }}
                        </button>
                    </footer>
                </form>
            </div>
        </Dialog>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_server_is_called_by_its_host() {
        assert_eq!(
            host_of("https://cloud.example.test/dav/"),
            "cloud.example.test"
        );
        assert_eq!(host_of("cloud.example.test"), "cloud.example.test");
    }
}
