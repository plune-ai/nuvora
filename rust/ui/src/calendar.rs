//! The calendar in place of the mail list: a day, a week or a month.

use crate::{
    app::Mail,
    event::{Details, Editor, Elsewhere},
    format::{self, Local, MONTHS_FULL, WEEKDAYS, day},
    host::{self, Scope},
    icons::{Glyph, Icon},
    online::{AddServer, Notes, Online, Servers},
};
use leptos::prelude::*;
use nuvora_core::view::{CalendarEvent, OnlineCalendar, Rsvp};

/// What a day of the month shows before it says how many more there are.
const CHIPS: usize = 3;
const NOTHING: &str = "New events are saved to this device.";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Mode {
    Day,
    Week,
    Month,
}

/// The first day of a week is Sunday, as in the rest of the app.
fn week_start(at: i64) -> i64 {
    day(at, -(Local::at(at).weekday as i32))
}

/// The first day of the month that is `months` after the one of `at`.
fn month_start(at: i64, months: i32) -> i64 {
    let at = Local::at(at);
    format::midnight(at.year, at.month as i32 + months, 1)
}

/// The days a view shows. A month always has six weeks, so its rows keep their height.
fn days(mode: Mode, anchor: i64) -> Vec<i64> {
    let (first, count) = match mode {
        Mode::Day => (day(anchor, 0), 1),
        Mode::Week => (week_start(anchor), 7),
        Mode::Month => (week_start(month_start(anchor, 0)), 42),
    };
    (0..count).map(|index| day(first, index)).collect()
}

fn step(mode: Mode, anchor: i64, by: i32) -> i64 {
    match mode {
        Mode::Day => day(anchor, by),
        Mode::Week => day(anchor, by * 7),
        Mode::Month => month_start(anchor, by),
    }
}

/// `September 2026`, `Sep 7 – 13, 2026`, `Monday, 7 Sep`.
fn range_label(mode: Mode, anchor: i64, now: i64) -> String {
    match mode {
        Mode::Day => format::day_heading(anchor, now),
        Mode::Week => {
            let first = week_start(anchor);
            week_label(Local::at(first), Local::at(day(first, 6)))
        }
        Mode::Month => {
            let at = Local::at(anchor);
            let month = MONTHS_FULL.get(at.month as usize).unwrap_or(&"");
            format!("{month} {}", at.year)
        }
    }
}

fn week_label(first: Local, last: Local) -> String {
    let short = |at: Local| {
        let month = MONTHS_FULL.get(at.month as usize).unwrap_or(&"");
        format!("{} {}", &month[..3.min(month.len())], at.day)
    };
    let end = match first.month == last.month {
        true => last.day.to_string(),
        false => short(last),
    };
    format!("{} – {end}, {}", short(first), last.year)
}

/// Whether an event is on screen between two moments. One without a length counts at its start.
fn touches(event: &CalendarEvent, from: i64, to: i64) -> bool {
    event.start < to && (event.end > from || event.start >= from)
}

fn on_day(events: &[CalendarEvent], at: i64) -> Vec<CalendarEvent> {
    let end = day(at, 1);
    let events = events.iter().filter(|event| touches(event, at, end));
    events.cloned().collect()
}

/// What the views need besides the events.
#[derive(Clone, Copy)]
struct Shown {
    now: i64,
    details: RwSignal<Option<Key>>,
}

/// What tells one date of one event from all others.
type Key = (Option<i64>, i64, Option<String>);

fn key(event: &CalendarEvent) -> Key {
    let source = event.source.as_ref();
    (
        event.id,
        event.start,
        source.map(|source| source.key.clone()),
    )
}

impl Shown {
    fn class(self, base: &str, event: &CalendarEvent) -> String {
        let mut class = base.to_owned();
        let marks = [
            ("allday", event.all_day),
            ("cancelled", event.cancelled),
            ("past", format::is_past(event, self.now)),
            ("online", event.source.is_some()),
        ];
        for (mark, on) in marks {
            if on {
                class += &format!(" {base}--{mark}");
            }
        }
        class
    }

    fn open(self, event: &CalendarEvent) -> impl Fn(web_sys::MouseEvent) + use<> {
        let key = key(event);
        move |_| self.details.set(Some(key.clone()))
    }
}

#[component]
pub fn CalendarPanel(mail: Mail) -> impl IntoView {
    let clock = || js_sys::Date::now() as i64;
    let mode = RwSignal::new(Mode::Week);
    let anchor = RwSignal::new(day(clock(), 0));
    let today = Memo::new(move |_| day(mail.now.get(), 0));
    // The answer carries what it is an answer to: until the next one is here, the old view stays
    // whole.
    let stored = LocalResource::new(move || {
        mail.events.track();
        today.track();
        let (mode, anchor) = (mode.get(), anchor.get());
        async move {
            let days = days(mode, anchor);
            let (first, last) = (days[0], days[days.len() - 1]);
            let events = host::events(first, day(last, 1)).await;
            (mode, anchor, clock(), days, events)
        }
    });
    let range = Memo::new(move |_| {
        let days = days(mode.get(), anchor.get());
        (days[0], day(days[days.len() - 1], 1))
    });
    let online = Online::new(mail, range);
    // The events of this computer do not wait for the others.
    let loaded = move || {
        let (mode, anchor, now, days, events) = stored.get()?;
        let events = events.map(|mut events| {
            events.extend(online.events((days[0], day(days[days.len() - 1], 1))));
            events.sort_by_key(|event| event.start);
            events
        });
        Some((mode, anchor, now, days, events))
    };
    let show_day = move |at| {
        anchor.set(at);
        mode.set(Mode::Day);
    };
    let details = RwSignal::new(None);
    let editing = RwSignal::new(None::<CalendarEvent>);
    let shown_event = move || {
        let wanted = details.get()?;
        let events = loaded()?.4.ok()?;
        events.into_iter().find(|event| key(event) == wanted)
    };
    let views = move || {
        let Some((mode, anchor, now, days, events)) = loaded() else {
            return view! { <p class="cal-state" role="status">"Loading…"</p> }.into_any();
        };
        let events = match events {
            Ok(events) => events,
            Err(why) => {
                return view! {
                    <p class="cal-state cal-state--error" role="alert">
                        "Couldn’t load the calendar. " {why} " "
                        <button type="button" on:click=move |_| mail.events.notify()>
                            "Try again"
                        </button>
                    </p>
                }
                .into_any();
            }
        };
        let shown = Shown { now, details };
        let open_day = Callback::new(show_day);
        let none = events.is_empty();
        let of = |calendar| {
            let mut sources = events.iter().filter_map(|event| event.source.as_ref());
            sources.any(|source| source.calendar == calendar)
        };
        let mut elsewhere = vec![OnlineCalendar::Google, OnlineCalendar::Microsoft];
        elsewhere.retain(|calendar| of(*calendar));
        // The servers say it themselves, each with its name.
        let locked = events
            .iter()
            .filter_map(|event| event.source.as_ref())
            .any(|source| source.calendar != OnlineCalendar::CalDav && source.read_only());
        let body = match mode {
            Mode::Day => day_view(shown, on_day(&events, anchor)).into_any(),
            Mode::Week => week_view(shown, &days, &events).into_any(),
            Mode::Month => month_view(shown, anchor, &days, &events, open_day).into_any(),
        };
        view! {
            {body}
            {(none && mode == Mode::Month).then(|| view! {
                <div class="cal-notes">
                    <p class="cal-note">"Nothing scheduled this month."</p>
                </div>
            })}
            <div class="cal-legend">
                {(!elsewhere.is_empty() || of(OnlineCalendar::CalDav)).then(|| view! {
                    <span class="cal-legend__item">
                        <span class="cal-legend__edge" aria-hidden="true"></span>
                        "On this device · editable"
                    </span>
                })}
                {elsewhere.into_iter().map(|calendar| view! {
                    <span class="cal-legend__item">
                        <span
                            class="cal-legend__edge cal-legend__edge--online"
                            aria-hidden="true"
                        ></span>
                        {calendar.name()}
                    </span>
                }).collect_view()}
                {locked.then(|| view! {
                    <span class="cal-legend__item">
                        <Glyph icon=Icon::Lock size=11 />
                        "Read-only"
                    </span>
                })}
                <Servers online />
                <span>"Dimmed = past · struck through = cancelled"</span>
            </div>
        }
        .into_any()
    };
    let create = move |_| {
        let accounts = mail.accounts.get_untracked().unwrap_or_default();
        let Some(account) = accounts.first() else {
            return;
        };
        let (now, today) = (clock(), day(clock(), 0));
        // Not every time zone is whole hours away from UTC.
        let next_hour = format::at_time(today, Local::at(now).hour + 1, 0);
        // On another day than today, the morning is the better guess.
        let start = match anchor.get_untracked() {
            chosen if mode.get_untracked() == Mode::Day && chosen != today => {
                format::at_time(chosen, 9, 0)
            }
            _ => next_hour,
        };
        editing.set(Some(CalendarEvent {
            account_id: account.id,
            start,
            end: start + 3_600_000,
            remind_at: Some(start),
            ..CalendarEvent::default()
        }));
    };
    let tab = move |one: Mode, label: &'static str| {
        view! {
            <button
                type="button"
                class="cal-seg__btn"
                class=("cal-seg__btn--active", move || mode.get() == one)
                aria-pressed=move || (mode.get() == one).to_string()
                on:click=move |_| mode.set(one)
            >
                {label}
            </button>
        }
    };
    let turn = move |by| anchor.update(|anchor| *anchor = step(mode.get_untracked(), *anchor, by));
    view! {
        <main class="cal-panel" aria-label="Calendar">
            <header class="cal-panel__header">
                <div class="cal-seg" role="group" aria-label="Calendar view">
                    {tab(Mode::Day, "Day")} {tab(Mode::Week, "Week")} {tab(Mode::Month, "Month")}
                </div>
                <h1 class="cal-range" aria-live="polite">
                    {move || range_label(mode.get(), anchor.get(), clock())}
                </h1>
                <div class="cal-nav">
                    <button
                        type="button"
                        class="cal-nav__btn"
                        aria-label="Previous"
                        on:click=move |_| turn(-1)
                    >
                        <Glyph icon=Icon::ChevronLeft size=15 />
                    </button>
                    <button
                        type="button"
                        class="cal-nav__today"
                        on:click=move |_| anchor.set(day(clock(), 0))
                    >
                        "Today"
                    </button>
                    <button
                        type="button"
                        class="cal-nav__btn"
                        aria-label="Next"
                        on:click=move |_| turn(1)
                    >
                        <Glyph icon=Icon::ChevronRight size=15 />
                    </button>
                </div>
                <span class="cal-panel__spacer"></span>
                <button type="button" class="cal-new" on:click=create>
                    "New event"
                </button>
                <button
                    type="button"
                    class="cal-close"
                    aria-label="Close"
                    on:click=move |_| mail.show(Scope::Inbox(None))
                >
                    <Glyph icon=Icon::Close size=15 />
                </button>
            </header>
            <div class="cal-body">{views} <Notes online /></div>
        </main>
        {move || shown_event().map(|event| match event.source.clone() {
            Some(source) => view! {
                <Elsewhere
                    event
                    source
                    leave=move |()| details.set(None)
                    edit=move |event| {
                        details.set(None);
                        editing.set(Some(event));
                    }
                />
            }
            .into_any(),
            None => view! {
                <Details
                    mail
                    event
                    leave=move |()| details.set(None)
                    edit=move |event| {
                        details.set(None);
                        editing.set(Some(event));
                    }
                />
            }
            .into_any(),
        })}
        {move || editing.get().map(|event| view! {
            <Editor mail online event leave=move |()| editing.set(None) />
        })}
        {move || online.adding.get().map(|server| view! { <AddServer online server /> })}
    }
}

/// What keeps an event from taking place, or this person from being there.
fn state(event: &CalendarEvent) -> Option<&'static str> {
    match (event.cancelled, event.answer) {
        (true, _) => Some("Cancelled"),
        (false, Some(Rsvp::Declined)) => Some("Not going"),
        _ => None,
    }
}

fn day_view(shown: Shown, events: Vec<CalendarEvent>) -> impl IntoView {
    if events.is_empty() {
        return view! {
            <div class="cal-empty">
                <span class="cal-empty__icon"><Glyph icon=Icon::Calendar size=24 /></span>
                <span class="cal-empty__title">"Nothing scheduled this day."</span>
                <span class="cal-empty__hint">{NOTHING}</span>
            </div>
        }
        .into_any();
    }
    let rows = events.into_iter().map(|event| {
        let past = format::is_past(&event, shown.now).then_some("Past");
        let state = state(&event).or(past);
        let (from, to) = match event.all_day {
            true => ("All day".to_owned(), None),
            false => {
                let end = (event.end > event.start).then(|| format::clock(event.end));
                (format::clock(event.start), end)
            }
        };
        view! {
            <button
                type="button"
                class=shown.class("cal-row", &event)
                on:click=shown.open(&event)
            >
                <span class="cal-row__when">
                    <span class="cal-row__start">{from}</span>
                    {to.map(|to| view! { <span class="cal-row__end">{to}</span> })}
                </span>
                <span class="cal-row__main">
                    <span class="cal-row__titles">
                        <span class="cal-row__title">{event.title.clone()}</span>
                        {format::reminder(&event).map(|text| view! {
                            <span class="cal-row__meta">
                                <Glyph icon=Icon::Bell size=11 />
                                {text}
                            </span>
                        })}
                    </span>
                    {event.location.clone().map(|place| view! {
                        <span class="cal-row__meta">
                            <Glyph icon=Icon::Pin size=12 />
                            {place}
                        </span>
                    })}
                    {event.source.clone().map(|source| view! {
                        <span class="cal-row__meta">
                            {source.read_only().then(|| view! { <Glyph icon=Icon::Lock size=11 /> })}
                            {source.account.clone()}
                            {source.read_only().then_some(" · read-only")}
                        </span>
                    })}
                    {state.map(|state| view! { <span class="cal-row__meta">{state}</span> })}
                </span>
            </button>
        }
    });
    view! {
        <section class="cal-day" aria-label="Day view">
            {rows.collect_view()}
        </section>
    }
    .into_any()
}

fn week_view(shown: Shown, days: &[i64], events: &[CalendarEvent]) -> impl IntoView {
    let today = day(shown.now, 0);
    let columns = days.iter().map(|&at| {
        let local = Local::at(at);
        let weekday = WEEKDAYS.get(local.weekday as usize).copied();
        let events = on_day(events, at);
        let none = events.is_empty();
        let cards = events.into_iter().map(|event| {
            view! {
                <button
                    type="button"
                    class=shown.class("cal-card", &event)
                    on:click=shown.open(&event)
                >
                    <span class="cal-card__meta">
                        {format::event_time(&event)}
                        {format::reminder(&event).map(|text| view! {
                            <Glyph icon=Icon::Bell size=11 />
                            <span class="cal-sr">"Reminder " {text}</span>
                        })}
                    </span>
                    <span class="cal-card__title">{event.title.clone()}</span>
                    {state(&event).map(|state| view! {
                        <span class="cal-card__note">{state}</span>
                    })}
                    {match &event.source {
                        Some(source) => Some(view! {
                            <span class="cal-card__note">
                                {source.calendar.name()}
                                {source.read_only().then_some(" · read-only")}
                            </span>
                        }.into_any()),
                        None => event.location.clone().map(|place| view! {
                            <span class="cal-card__note">{place}</span>
                        }.into_any()),
                    }}
                </button>
            }
        });
        view! {
            <section
                class="cal-week__col"
                class=("cal-week__col--today", at == today)
                aria-current=(at == today).then_some("date")
            >
                <h2 class="cal-week__head">
                    <span class="cal-week__dow">
                        {weekday} {(at == today).then_some(" · today")}
                    </span>
                    <span class="cal-week__num">{local.day}</span>
                </h2>
                <div class="cal-week__list">
                    {none.then(|| view! {
                        <span class="cal-week__none">"Nothing scheduled."</span>
                    })}
                    {cards.collect_view()}
                </div>
            </section>
        }
    });
    view! {
        <section class="cal-week" aria-label="Week view">
            {columns.collect_view()}
        </section>
    }
}

fn month_view(
    shown: Shown,
    anchor: i64,
    days: &[i64],
    events: &[CalendarEvent],
    open_day: Callback<i64>,
) -> impl IntoView {
    let (today, month) = (day(shown.now, 0), Local::at(anchor).month);
    let cells = days.iter().map(|&at| {
        let local = Local::at(at);
        let mut events = on_day(events, at);
        let hidden = events.len().saturating_sub(CHIPS);
        events.truncate(CHIPS);
        let chips = events.into_iter().map(|event| {
            view! {
                <button
                    type="button"
                    class=shown.class("cal-chip", &event)
                    on:click=shown.open(&event)
                >
                    {(!event.all_day).then(|| view! {
                        <span class="cal-chip__time">{format::clock(event.start)}</span>
                    })}
                    <span class="cal-chip__title">{event.title.clone()}</span>
                    {state(&event).map(|state| view! { <span class="cal-sr">{state}</span> })}
                    {event.source.as_ref().map(|source| view! {
                        {source.read_only().then(|| view! {
                            <span class="cal-chip__lock"><Glyph icon=Icon::Lock size=11 /></span>
                        })}
                        <span class="cal-sr">
                            {source.calendar.name()}
                            {source.read_only().then_some(" · read-only")}
                        </span>
                    })}
                </button>
            }
        });
        view! {
            <div
                class="cal-month__cell"
                class=("cal-month__cell--outside", local.month != month)
                class=("cal-month__cell--today", at == today)
            >
                <button
                    type="button"
                    class="cal-month__day"
                    aria-label=format!("{}, {}", local.day, format::day_heading(at, shown.now))
                    aria-current=(at == today).then_some("date")
                    on:click=move |_| open_day.run(at)
                >
                    {local.day}
                </button>
                {chips.collect_view()}
                {(hidden > 0).then(|| view! {
                    <button
                        type="button"
                        class="cal-month__more"
                        on:click=move |_| open_day.run(at)
                    >
                        "+" {hidden} " more"
                    </button>
                })}
            </div>
        }
    });
    view! {
        <section class="cal-month" aria-label="Month view">
            <div class="cal-month__dows" aria-hidden="true">
                {WEEKDAYS.map(|name| view! {
                    <span class="cal-month__dow">{name}</span>
                }).collect_view()}
            </div>
            <div class="cal-month__grid">{cells.collect_view()}</div>
        </section>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_week_says_its_month_once() {
        let at = |year, month, day| Local {
            year,
            month,
            day,
            weekday: 0,
            hour: 0,
            minute: 0,
            day_number: 0,
        };
        assert_eq!(
            week_label(at(2026, 8, 6), at(2026, 8, 12)),
            "Sep 6 – 12, 2026"
        );
        let turn = week_label(at(2026, 11, 27), at(2027, 0, 2));
        assert_eq!(turn, "Dec 27 – Jan 2, 2027");
    }

    #[test]
    fn an_event_without_a_length_is_on_its_day_only() {
        let event = CalendarEvent {
            start: 100,
            end: 100,
            ..CalendarEvent::default()
        };
        assert!(touches(&event, 100, 200) && !touches(&event, 0, 100));
        let long = CalendarEvent { end: 200, ..event };
        assert!(touches(&long, 150, 300) && !touches(&long, 200, 300));
    }
}
