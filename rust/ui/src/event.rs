//! One event: what it says with the answer to it, and the form to make or change one.

use crate::{
    app::Mail,
    format, host,
    icons::{Glyph, Icon},
    modal::Dialog,
    online::{Online, Place},
};
use leptos::{html, prelude::*, task::spawn_local};
use nuvora_core::view::{CalendarEvent, EventSource, OnlineCalendar, Rsvp};

const ANSWERS: [(Rsvp, &str); 3] = [
    (Rsvp::Accepted, "Going"),
    (Rsvp::Tentative, "Maybe"),
    (Rsvp::Declined, "Can’t go"),
];
const MINUTE: i64 = 60_000;
/// Minutes before the start.
const REMINDERS: [(i64, &str); 5] = [
    (0, "At start"),
    (5, "5 minutes before"),
    (15, "15 minutes before"),
    (30, "30 minutes before"),
    (60, "1 hour before"),
];

/// The head of both windows.
#[component]
pub fn Head(#[prop(into)] title: String, leave: Callback<()>) -> impl IntoView {
    view! {
        <header class="cal-modal__head">
            <span class="cal-modal__icon"><Glyph icon=Icon::Calendar size=18 /></span>
            <span class="cal-modal__title">{title}</span>
            <button
                type="button"
                class="cal-modal__close"
                aria-label="Close"
                on:click=move |_| leave.run(())
            >
                <Glyph icon=Icon::Close size=14 />
            </button>
        </header>
    }
}

fn line(icon: Icon, text: Option<String>) -> impl IntoView {
    text.map(|text| {
        view! {
            <p class="cal-detail__line">
                <Glyph icon=icon size=14 />
                {text}
            </p>
        }
    })
}

#[component]
pub fn Details(
    mail: Mail,
    event: CalendarEvent,
    #[prop(into)] leave: Callback<()>,
    #[prop(into)] edit: Callback<CalendarEvent>,
) -> impl IntoView {
    let now = js_sys::Date::now() as i64;
    let busy = RwSignal::new(false);
    let error = RwSignal::new(None::<String>);
    let run = move |work: host::Pending, close: bool| {
        busy.set(true);
        error.set(None);
        spawn_local(async move {
            let done = work.await;
            busy.set(false);
            match done {
                Ok(()) => {
                    mail.events.notify();
                    if close {
                        leave.run(());
                    }
                }
                Err(why) => error.set(Some(why)),
            }
        });
    };
    let (id, start) = (event.id.unwrap_or_default(), event.start);
    let state = match (event.cancelled, format::is_past(&event, now)) {
        (true, _) => Some("Cancelled"),
        (false, true) => Some("Past"),
        _ => None,
    };
    let answers = (event.can_answer && !event.cancelled).then(|| {
        let buttons = ANSWERS.map(|(answer, label)| {
            let active = event.answer == Some(answer);
            view! {
                <button
                    type="button"
                    class="cal-rsvp__btn"
                    class=("cal-rsvp__btn--active", active)
                    aria-pressed=active.to_string()
                    disabled=busy
                    on:click=move |_| {
                        run(Box::pin(host::answer_event(id, start, answer)), false);
                    }
                >
                    {active.then(|| view! { <Glyph icon=Icon::Check size=14 /> })}
                    {label}
                </button>
            }
        });
        view! {
            <div class="cal-rsvp" role="group" aria-label="Your reply">
                {buttons.collect_view()}
                {event.answer.is_none().then(|| view! {
                    <span class="cal-rsvp__hint">"You haven’t replied yet."</span>
                })}
            </div>
        }
    });
    let series = event.repeats.is_some();
    // Of a series only the reminder can change, and whole days have none.
    let editable = !(series && event.all_day);
    let organizer = event.organizer.as_ref();
    let organizer = organizer.map(|organizer| format!("Organizer: {organizer}"));
    let description = event.description.clone().map(|text| {
        view! { <p class="cal-detail__line cal-detail__text">{text}</p> }
    });
    let stored = StoredValue::new(event.clone());
    view! {
        <Dialog label="Event details" class="cal-overlay" busy leave>
            <div class="cal-modal">
                <Head title=event.title.clone() leave />
                <div class="cal-modal__body">
                    <p class="cal-detail__when">
                        {format::event_when(&event, now)}
                        {state.map(|state| view! {
                            <span class="cal-detail__state">{state}</span>
                        })}
                    </p>
                    {line(Icon::Repeat, event.repeats.clone())}
                    {line(Icon::Pin, event.location.clone())}
                    {line(Icon::Bell, format::reminder(&event))}
                    {line(Icon::User, organizer)}
                    {description}
                    {answers}
                    {move || error.get().map(|why| view! {
                        <p class="cal-error" role="alert">{why}</p>
                    })}
                </div>
                <footer class="cal-modal__foot cal-editor__footer">
                    <button
                        type="button"
                        class="cal-btn cal-btn--danger"
                        disabled=busy
                        on:click=move |_| run(Box::pin(host::delete_event(id)), true)
                    >
                        <Glyph icon=Icon::Trash size=14 />
                        {if series { "Delete all dates" } else { "Delete" }}
                    </button>
                    {editable.then(|| view! {
                        <button
                            type="button"
                            class="cal-btn cal-btn--primary"
                            disabled=busy
                            on:click=move |_| edit.run(stored.get_value())
                        >
                            {if series { "Set a reminder" } else { "Edit event" }}
                        </button>
                    })}
                </footer>
            </div>
        </Dialog>
    }
}

/// An event that lives somewhere else. Nuvora shows it, and can change a plain one of one's own.
#[component]
pub fn Elsewhere(
    event: CalendarEvent,
    source: EventSource,
    #[prop(into)] leave: Callback<()>,
    #[prop(into)] edit: Callback<CalendarEvent>,
) -> impl IntoView {
    let editable = (!source.read_only()).then(|| StoredValue::new(event.clone()));
    let error = RwSignal::new(None::<String>);
    let when = format::event_when(&event, js_sys::Date::now() as i64);
    let open = source.link.map(|link| {
        let open = move |_| {
            let link = link.clone();
            spawn_local(async move {
                match host::open_event(link).await {
                    Ok(()) => leave.run(()),
                    Err(why) => error.set(Some(why)),
                }
            });
        };
        view! {
            <button type="button" class="cal-btn cal-btn--link" on:click=open>
                {match source.calendar {
                    OnlineCalendar::Google => "Open in Google Calendar",
                    OnlineCalendar::Microsoft => "Open in Outlook",
                    OnlineCalendar::CalDav => "Open",
                }}
            </button>
        }
    });
    view! {
        <Dialog label="Event details" class="cal-overlay" leave>
            <div class="cal-modal cal-elsewhere">
                <header class="cal-elsewhere__head">
                    <span class="cal-elsewhere__icon">
                        <Glyph
                            icon=if editable.is_some() { Icon::Calendar } else { Icon::Lock }
                            size=18
                        />
                    </span>
                    <span class="cal-elsewhere__titles">
                        <span class="cal-elsewhere__title">{event.title}</span>
                        <span class="cal-elsewhere__when">{when}</span>
                    </span>
                </header>
                <p class="cal-elsewhere__text">
                    {match editable {
                        Some(_) => format!(
                            "From the {} calendar of {}.",
                            source.calendar.name(),
                            source.account,
                        ),
                        None => format!(
                            "This event comes from {} on {}. Nuvora shows it, but changes have to \
                             be made where it lives.",
                            source.account,
                            source.calendar.name(),
                        ),
                    }}
                </p>
                {move || error.get().map(|why| view! {
                    <p class="cal-error" role="alert">{why}</p>
                })}
                <footer
                    class="cal-elsewhere__foot"
                    class=("cal-elsewhere__foot--edit", editable.is_some())
                >
                    <button type="button" class="cal-btn" on:click=move |_| leave.run(())>
                        "Close"
                    </button>
                    {editable.map(|event| view! {
                        <button
                            type="button"
                            class="cal-btn cal-btn--primary"
                            on:click=move |_| edit.run(event.get_value())
                        >
                            "Edit event"
                        </button>
                    })}
                    {open}
                </footer>
            </div>
        </Dialog>
    }
}

/// The date and the time of an input, and back.
fn split(at: i64) -> (String, String) {
    let text = format::local_input(format::Local::at(at));
    let (date, time) = text.split_once('T').unwrap_or_default();
    (date.to_owned(), time.to_owned())
}

fn join(date: &str, time: &str) -> Option<i64> {
    format::from_local_input(&format!("{date}T{time}"))
}

/// `None` for a field a person has left empty.
fn filled(text: String) -> Option<String> {
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

/// A name that no other event has. It is no secret.
fn new_name() -> String {
    let part = || (js_sys::Math::random() * f64::from(u32::MAX)) as u32;
    format!("{:08x}{:08x}{:08x}{:08x}", part(), part(), part(), part())
}

/// Try to change an online calendar. Without the permission, ask for it in the browser and try once
/// more. `None` if the person has stopped waiting, or left.
async fn permitted<F: Future<Output = host::Answer<bool>>>(
    account: i64,
    calendar: OnlineCalendar,
    waiting: RwSignal<Option<OnlineCalendar>>,
    attempt: impl Fn() -> F,
) -> Option<host::Answer<()>> {
    let mut done = attempt().await;
    if done == Ok(false) {
        waiting.set(Some(calendar));
        done = host::allow_calendar_changes(account).await;
        waiting.try_get_untracked().flatten()?;
        waiting.set(None);
        if done == Ok(true) {
            done = attempt().await;
        }
    }
    Some(done.and_then(|done| match done {
        true => Ok(()),
        false => Err("Nuvora is not allowed to change this calendar.".into()),
    }))
}

#[component]
pub fn Editor(
    mail: Mail,
    online: Online,
    event: CalendarEvent,
    #[prop(into)] leave: Callback<()>,
) -> impl IntoView {
    let source = event.source.clone();
    // It lives somewhere else, and only what Nuvora knows about it can be changed.
    let remote = source.is_some();
    let new = event.id.is_none() && !remote;
    let series = event.repeats.is_some();
    let title = RwSignal::new(event.title.clone());
    let location = RwSignal::new(event.location.clone().unwrap_or_default());
    let notes = RwSignal::new(event.description.clone().unwrap_or_default());
    let known = mail.accounts.get_untracked().unwrap_or_default();
    let own: Vec<_> = known
        .iter()
        .map(|account| Place::Here(account.id, account.email.clone()))
        .collect();
    let first_place = own
        .iter()
        .find(|place| matches!(place, Place::Here(id, _) if *id == event.account_id));
    let place = RwSignal::new(first_place.cloned());
    let name = StoredValue::new(new_name());
    let all_day = RwSignal::new(event.all_day);
    let (first, from) = split(event.start);
    // Whole days end at the midnight after them; a person thinks of the last day.
    let (last, to) = match event.all_day {
        true => (split(format::day(event.end, -1)).0, "10:00".to_owned()),
        false => split(event.end),
    };
    let from = match event.all_day {
        true => "09:00".to_owned(),
        false => from,
    };
    let (first, last) = (RwSignal::new(first), RwSignal::new(last));
    let (from, to) = (RwSignal::new(from), RwSignal::new(to));
    let before = event.remind_at.map(|at| (event.start - at) / MINUTE);
    let reminder = RwSignal::new(before);
    let busy = RwSignal::new(false);
    // The page that asks for access is open in the browser.
    let waiting = RwSignal::new(None::<OnlineCalendar>);
    let error = RwSignal::new(None::<String>);
    let account = event.account_id;
    let stored = StoredValue::new(event);

    // The last day goes along with the first one.
    let set_first = move |value: String| {
        let days = |date: &str| Some(format::Local::at(join(date, "12:00")?).day_number);
        let old = first.get_untracked();
        if let (Some(old), Some(new), Some(end)) = (
            days(&old),
            days(&value),
            join(&last.get_untracked(), "12:00"),
        ) {
            let moved = i32::try_from(new - old).unwrap_or(0);
            last.set(split(format::day(end, moved)).0);
        }
        first.set(value);
    };
    // The end goes along with the start. While a time is being typed there is none for a moment.
    let started = StoredValue::new(from.get_untracked());
    let end_field = NodeRef::<html::Input>::new();
    let set_from = move |value: String| {
        let date = first.get_untracked();
        if let (Some(old), Some(new), Some(end)) = (
            join(&date, &started.get_value()),
            join(&date, &value),
            join(&last.get_untracked(), &to.get_untracked()),
        ) {
            let (date, time) = split(end + new - old);
            last.set(date);
            if let Some(field) = end_field.get_untracked() {
                field.set_value(&time);
            }
            to.set(time);
            started.set_value(value.clone());
        }
        from.set(value);
    };
    let read = move || {
        let mut event = stored.get_value();
        if !series {
            let whole = all_day.get_untracked();
            let time = |date: RwSignal<String>, time: RwSignal<String>| match whole {
                true => join(&date.get_untracked(), "00:00"),
                false => join(&date.get_untracked(), &time.get_untracked()),
            };
            let (start, end) = (time(first, from), time(last, to));
            let (Some(start), Some(end)) = (start, end) else {
                return Err("Pick a valid date and time.");
            };
            event.title = filled(title.get_untracked()).ok_or("The event needs a title.")?;
            event.location = filled(location.get_untracked());
            event.description = filled(notes.get_untracked());
            event.all_day = whole;
            event.start = start;
            event.end = if whole { format::day(end, 1) } else { end };
            if event.end < event.start {
                return Err("The event can’t end before it starts.");
            }
        }
        let before = reminder.get_untracked().filter(|_| !event.all_day);
        event.remind_at = before.map(|before| event.start - before * MINUTE);
        Ok(event)
    };
    let save = move |submit: web_sys::SubmitEvent| {
        submit.prevent_default();
        if busy.get_untracked() {
            return;
        }
        let event = match read() {
            Ok(event) => event,
            Err(why) => return error.set(Some(why.into())),
        };
        busy.set(true);
        error.set(None);
        let place = place.get_untracked().filter(|_| new);
        let before = stored.get_value();
        let there = before.source.as_ref().map(|source| source.calendar);
        spawn_local(async move {
            let saved = match place {
                None if let Some(calendar) = there => {
                    let attempt = || host::change_online_event(before.clone(), event.clone());
                    match permitted(account, calendar, waiting, attempt).await {
                        Some(done) => done,
                        None => return,
                    }
                }
                None => host::save_event(event).await,
                Some(Place::Here(account_id, _)) => {
                    host::save_event(CalendarEvent {
                        account_id,
                        ..event
                    })
                    .await
                }
                Some(Place::Server(server, calendar, ..)) => {
                    host::create_server_event(server, calendar, event, name.get_value()).await
                }
                Some(Place::Account(account_id, calendar, _)) => {
                    let event = CalendarEvent {
                        account_id,
                        ..event
                    };
                    let name = name.get_value();
                    let attempt = || host::create_online_event(event.clone(), name.clone());
                    match permitted(account_id, calendar, waiting, attempt).await {
                        Some(done) => done,
                        None => return,
                    }
                }
            };
            busy.set(false);
            match saved {
                Ok(()) => {
                    mail.events.notify();
                    online.refresh();
                    leave.run(());
                }
                Err(why) => {
                    error.set(Some(why));
                    if remote {
                        // It may have been changed there, so show the calendar as it is now.
                        online.refresh();
                    }
                }
            }
        });
    };
    let cancel = Callback::new(move |()| match waiting.get_untracked() {
        Some(_) => {
            waiting.set(None);
            busy.set(false);
        }
        None => leave.run(()),
    });
    let stuck = Memo::new(move |_| busy.get() && waiting.get().is_none());
    let account_name = known
        .iter()
        .find(|known| known.id == account)
        .map(format::account_name);
    let row = move |one: Place| {
        let (title, detail) = (one.name(), one.detail());
        let (this, wanted) = (one.clone(), one);
        view! {
            <label class="cal-place">
                <input
                    type="radio"
                    name="place"
                    prop:checked=move || place.with(|place| place.as_ref() == Some(&this))
                    disabled=busy
                    on:change=move |_| place.set(Some(wanted.clone()))
                />
                <span class="cal-place__name">{title}</span>
                <span class="cal-place__detail">{detail}</span>
            </label>
        }
    };
    let elsewhere = Memo::new(move |_| online.places());
    let asks = move || {
        elsewhere.with(|places| {
            places
                .iter()
                .any(|place| matches!(place, Place::Account(..)))
        })
    };
    let here = move || place.with(|place| matches!(place, Some(Place::Here(..))));
    // A reminder that came from elsewhere may be any time before.
    let other = before.filter(|before| REMINDERS.iter().all(|(known, _)| known != before));
    let reminders = REMINDERS
        .iter()
        .map(|(minutes, label)| (*minutes, (*label).to_owned()))
        .chain(other.map(|minutes| (minutes, format!("{minutes} minutes before"))))
        .map(move |(minutes, label)| {
            view! {
                <option value=minutes selected=before == Some(minutes)>
                    {label}
                </option>
            }
        });
    let fixed = move || series;
    let no_time = move || series || all_day.get();
    view! {
        <Dialog label="Event editor" class="cal-overlay" busy=stuck leave=cancel>
            <div class="cal-modal">
                <Head
                    title=match (new, series) {
                        (true, _) => "New event",
                        (false, true) => "Reminder",
                        (false, false) => "Edit event",
                    }
                    leave=cancel
                />
                <form class="cal-modal__form" on:submit=save>
                    <div class="cal-modal__body">
                        {series.then(|| view! {
                            <p class="cal-modal__note">
                                "This event repeats. The reminder is for every date; the rest is \
                                 up to the organizer."
                            </p>
                        })}
                        <label class="cal-field">
                            <span class="cal-field__label">"Title"</span>
                            <input
                                class="cal-input"
                                placeholder="Add a title"
                                value=title.get_untracked()
                                disabled=fixed
                                autofocus=!series
                                on:input:target=move |event| title.set(event.target().value())
                            />
                        </label>
                        {new.then(|| view! {
                            <fieldset class="cal-field cal-places">
                                <legend class="cal-field__label">"Calendar"</legend>
                                <div class="cal-places__list">
                                    {own.into_iter().map(row).collect_view()}
                                    {move || elsewhere.get().into_iter().map(row).collect_view()}
                                </div>
                                {move || asks().then(|| view! {
                                    <span class="cal-field__hint">
                                        "An event at Google or Microsoft asks for permission to \
                                         change that calendar once."
                                    </span>
                                })}
                            </fieldset>
                        })}
                        <div class="cal-grid cal-grid--halves">
                            {account_name.filter(|_| !new && !remote).map(|name| view! {
                                <label class="cal-field">
                                    <span class="cal-field__label">"Account"</span>
                                    <input class="cal-input" value=name disabled=true />
                                </label>
                            })}
                            {(!remote).then(|| view! { <div class="cal-field">
                                <span class="cal-field__label">"All day"</span>
                                <label class="cal-switch">
                                    <input
                                        type="checkbox"
                                        aria-label="All day"
                                        checked=all_day.get_untracked()
                                        disabled=fixed
                                        on:change:target=move |event| {
                                            all_day.set(event.target().checked());
                                        }
                                    />
                                    <span class="cal-switch__state">
                                        {move || if all_day.get() { "On" } else { "Off" }}
                                    </span>
                                </label>
                            </div> })}
                        </div>
                        <div class="cal-grid cal-grid--halves">
                            <label class="cal-field">
                                <span class="cal-field__label">"Starts"</span>
                                <input
                                    type="date"
                                    class="cal-input"
                                    value=first.get_untracked()
                                    disabled=fixed
                                    on:change:target=move |event| set_first(event.target().value())
                                />
                            </label>
                            <label class="cal-field">
                                <span class="cal-field__label">"From"</span>
                                <input
                                    type="time"
                                    class="cal-input"
                                    value=from.get_untracked()
                                    disabled=no_time
                                    on:input:target=move |event| set_from(event.target().value())
                                />
                            </label>
                            <label class="cal-field">
                                <span class="cal-field__label">"Ends"</span>
                                <input
                                    type="date"
                                    class="cal-input"
                                    prop:value=last
                                    disabled=fixed
                                    on:change:target=move |event| last.set(event.target().value())
                                />
                            </label>
                            <label class="cal-field">
                                <span class="cal-field__label">"To"</span>
                                <input
                                    type="time"
                                    class="cal-input"
                                    value=to.get_untracked()
                                    node_ref=end_field
                                    disabled=no_time
                                    on:input:target=move |event| to.set(event.target().value())
                                />
                            </label>
                            <label class="cal-field">
                                <span class="cal-field__label">"Reminder"</span>
                                <select
                                    class="cal-select calendar__account"
                                    disabled=all_day
                                    autofocus=series
                                    on:change:target=move |event| {
                                        reminder.set(event.target().value().parse().ok());
                                    }
                                >
                                    <option value="" selected=before.is_none()>"None"</option>
                                    {reminders.collect_view()}
                                </select>
                            </label>
                            {(!remote).then(|| view! { <label class="cal-field">
                                <span class="cal-field__label">"Location"</span>
                                <input
                                    class="cal-input"
                                    placeholder="Optional"
                                    value=location.get_untracked()
                                    disabled=fixed
                                    on:input:target=move |event| {
                                        location.set(event.target().value());
                                    }
                                />
                            </label> })}
                        </div>
                        {(!remote).then(|| view! { <label class="cal-field">
                            <span class="cal-field__label">"Notes"</span>
                            <textarea
                                class="cal-input"
                                rows="3"
                                placeholder="Optional"
                                prop:value=notes.get_untracked()
                                disabled=fixed
                                on:input:target=move |event| notes.set(event.target().value())
                            ></textarea>
                        </label> })}
                        {source.map(|source| view! {
                            <p class="cal-modal__note">
                                {format!(
                                    "Saved in the {} calendar of {}.",
                                    source.calendar.name(),
                                    source.account,
                                )}
                            </p>
                        })}
                    </div>
                    // Not inside the part that scrolls, where nobody would see it.
                    {move || error.get().map(|why| view! {
                        <p class="cal-error cal-modal__alert" role="alert">{why}</p>
                    })}
                    <footer class="cal-modal__foot cal-editor__footer">
                        {move || (new && here()).then(|| view! {
                            <span class="cal-modal__note">"Saved to this device."</span>
                        })}
                        <button
                            type="button"
                            class="cal-btn"
                            disabled=stuck
                            on:click=move |_| cancel.run(())
                        >
                            "Cancel"
                        </button>
                        <button type="submit" class="cal-btn cal-btn--primary" disabled=busy>
                            {move || match (waiting.get(), busy.get(), new) {
                                (Some(calendar), ..) => {
                                    format!("Waiting for {}…", calendar.name())
                                }
                                (None, true, _) => "Saving…".into(),
                                (None, false, true) => "Create event".into(),
                                (None, false, false) => "Save changes".into(),
                            }}
                        </button>
                    </footer>
                </form>
            </div>
        </Dialog>
    }
}
