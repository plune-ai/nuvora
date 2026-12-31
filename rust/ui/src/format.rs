//! How values read on screen. No DOM here, so plain tests cover it.

use nuvora_core::{
    Address,
    view::{CalendarEvent, InboxRow, MailAccount, Rsvp},
};

const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
pub const MONTHS_FULL: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
pub const WEEKDAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAYS_FULL: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];
/// The ground colours in `tokens.css`; each one carries white text with enough contrast.
const COLOURS: i32 = 8;

/// A moment on the local clock.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Local {
    pub year: u32,
    /// From 0.
    pub month: u32,
    pub day: u32,
    pub weekday: u32,
    pub hour: u32,
    pub minute: u32,
    /// Days since the epoch of the local calendar day.
    pub day_number: i64,
}

impl Local {
    /// `at` in epoch milliseconds.
    pub fn at(at: i64) -> Self {
        let date = js_sys::Date::new(&(at as f64).into());
        let minutes = at.div_euclid(60_000) - date.get_timezone_offset() as i64;
        Self {
            year: date.get_full_year(),
            month: date.get_month(),
            day: date.get_date(),
            weekday: date.get_day(),
            hour: date.get_hours(),
            minute: date.get_minutes(),
            day_number: minutes.div_euclid(24 * 60),
        }
    }

    pub fn time(self) -> String {
        format!("{:02}:{:02}", self.hour, self.minute)
    }

    pub fn day_month(self) -> String {
        let month = MONTHS.get(self.month as usize).unwrap_or(&"");
        format!("{} {month}", self.day)
    }
}

/// `09:05` today, `3 Dec` this year, `3 Dec 2025` before.
pub fn message_time(date: Local, now: Local) -> String {
    if date.day_number == now.day_number {
        date.time()
    } else if date.year == now.year {
        date.day_month()
    } else {
        format!("{} {}", date.day_month(), date.year)
    }
}

/// The day and the time: `Today, 09:05`, `Thu, 3 Dec, 09:05`.
pub fn day_and_time(date: Local, now: Local) -> String {
    let day = match now.day_number - date.day_number {
        0 => "Today".into(),
        1 => "Yesterday".into(),
        _ => {
            let weekday = WEEKDAYS.get(date.weekday as usize).unwrap_or(&"");
            format!("{weekday}, {}", message_time(date, now))
        }
    };
    format!("{day}, {}", date.time())
}

/// Two addresses, and how many more there are.
pub fn recipients(to: &[Address]) -> String {
    let named: Vec<_> = to.iter().take(2).map(|to| to.address.as_str()).collect();
    match to.len() {
        0 => String::new(),
        all @ 3.. => format!("to {} and {} more", named.join(", "), all - 2),
        _ => format!("to {}", named.join(", ")),
    }
}

/// When something was done: `today at 09:05`, `on 3 Dec at 09:05`, or `on 3 Dec 2025 at 09:05`.
pub fn past_time(date: Local, now: Local) -> String {
    let day = match now.day_number - date.day_number {
        0 => "today".into(),
        1 => "yesterday".into(),
        _ if date.year == now.year => format!("on {}", date.day_month()),
        _ => format!("on {} {}", date.day_month(), date.year),
    };
    format!("{day} at {}", date.time())
}

/// When a snoozed message returns.
pub fn future_time(date: Local, now: Local) -> String {
    let time = date.time();
    match date.day_number - now.day_number {
        ..=0 => format!("Today {time}"),
        1 => format!("Tomorrow {time}"),
        _ => day_and_hour(date, now),
    }
}

/// `Wed 08:00`, and the date from a week on, with the year when it is another one.
pub fn day_and_hour(date: Local, now: Local) -> String {
    let day = match date.day_number - now.day_number {
        ..7 => WEEKDAYS
            .get(date.weekday as usize)
            .unwrap_or(&"")
            .to_string(),
        _ if date.year == now.year => date.day_month(),
        _ => format!("{} {}", date.day_month(), date.year),
    };
    format!("{day} {}", date.time())
}

/// When the quoted message was written. In UTC, because its reader may be anywhere.
pub fn full_date(at: i64) -> String {
    let date = js_sys::Date::new(&(at as f64).into());
    date.to_utc_string().into()
}

/// `hour` o'clock, some days from `now`. The browser knows about changed clocks.
fn at_hour(now: i64, days: u32, hour: u32) -> i64 {
    let date = js_sys::Date::new(&(now as f64).into());
    date.set_date(date.get_date() + days);
    date.set_hours(hour);
    date.set_minutes(0);
    date.set_seconds(0);
    date.set_milliseconds(0);
    date.get_time() as i64
}

/// Days until the next Monday, never today. Sunday is 0.
fn to_monday(weekday: u32) -> u32 {
    7 - (weekday + 6) % 7
}

/// Snooze choices as `(label, days, hour)` for a local `weekday` (Sunday is 0).
/// On Sunday, next Monday at 8:00 is already "Tomorrow morning", so "Next week" is omitted.
fn snooze_choices(weekday: u32) -> Vec<(&'static str, u32, u32)> {
    let mut choices = vec![("Later today", 0, 18), ("Tomorrow morning", 1, 8)];
    let monday = to_monday(weekday);
    if monday > 1 {
        choices.push(("Next week", monday, 8));
    }
    choices
}

/// When a message may come back. This evening is not offered in the evening.
pub fn snooze_times(now: i64) -> Vec<(&'static str, i64)> {
    let mut times: Vec<_> = snooze_choices(Local::at(now).weekday)
        .into_iter()
        .map(|(label, days, hour)| (label, at_hour(now, days, hour)))
        .collect();
    times.retain(|(_, at)| *at > now);
    times
}

/// When a missing reply may be spoken about.
pub fn reminder_times(now: i64) -> [(&'static str, i64); 3] {
    [("Tomorrow morning", 1), ("In 3 days", 3), ("In a week", 7)]
        .map(|(name, days)| (name, at_hour(now, days, 8)))
}

/// `No reply for 7 days`.
pub fn silence(sent: Local, now: Local) -> String {
    match now.day_number - sent.day_number {
        ..=0 => "No reply yet".into(),
        1 => "No reply for a day".into(),
        days => format!("No reply for {days} days"),
    }
}

/// The value of an `<input type="datetime-local">`.
pub fn local_input(at: Local) -> String {
    let date = format!("{:04}-{:02}-{:02}", at.year, at.month + 1, at.day);
    format!("{date}T{}", at.time())
}

/// The input has no time zone, and the browser reads such a text as local time.
pub fn from_local_input(value: &str) -> Option<i64> {
    let at = js_sys::Date::new(&value.into()).get_time();
    at.is_finite().then_some(at as i64)
}

/// The local midnight of a day. The browser carries a month or a day that is too large, or not
/// positive, into the next or the last one.
pub fn midnight(year: u32, month: i32, day: i32) -> i64 {
    js_sys::Date::new_with_year_month_day(year, month, day).get_time() as i64
}

/// The midnight `days` after the one before `at`. A day may have 23 or 25 hours.
pub fn day(at: i64, days: i32) -> i64 {
    let at = Local::at(at);
    midnight(at.year, at.month as i32, at.day as i32 + days)
}

/// A time of the day that begins at `midnight`.
pub fn at_time(midnight: i64, hour: u32, minute: u32) -> i64 {
    let date = js_sys::Date::new(&(midnight as f64).into());
    date.set_hours(hour);
    date.set_minutes(minute);
    date.get_time() as i64
}

pub fn clock(at: i64) -> String {
    Local::at(at).time()
}

/// `Today`, `Tomorrow`, `Thursday, 24 Dec`, and the year when it is another one.
pub fn day_heading(at: i64, now: i64) -> String {
    heading(Local::at(at), Local::at(now))
}

fn heading(at: Local, now: Local) -> String {
    let weekday = WEEKDAYS_FULL.get(at.weekday as usize).unwrap_or(&"");
    match at.day_number - now.day_number {
        0 => "Today".into(),
        1 => "Tomorrow".into(),
        _ if at.year == now.year => format!("{weekday}, {}", at.day_month()),
        _ => format!("{weekday}, {} {}", at.day_month(), at.year),
    }
}

/// `All day`, `09:00 – 10:00`, or one time for an event without a length.
pub fn event_time(event: &CalendarEvent) -> String {
    match (event.all_day, event.end > event.start) {
        (true, _) => "All day".into(),
        (false, true) => format!("{} – {}", clock(event.start), clock(event.end)),
        (false, false) => clock(event.start),
    }
}

/// The days and the times of an event.
pub fn event_when(event: &CalendarEvent, now: i64) -> String {
    // The end of whole days is the midnight after them, and an event may end at midnight.
    let last = (event.end - 1).max(event.start);
    let (first, last) = (day_heading(event.start, now), day_heading(last, now));
    match (first == last, event.all_day) {
        (true, _) => format!("{first} · {}", event_time(event)),
        (false, true) => format!("{first} – {last}"),
        (false, false) => {
            let end = day_heading(event.end, now);
            format!(
                "{first} {} – {end} {}",
                clock(event.start),
                clock(event.end)
            )
        }
    }
}

pub fn is_past(event: &CalendarEvent, now: i64) -> bool {
    event.end.max(event.start) < now
}

/// Nothing reminds of an event that is cancelled or declined.
pub fn reminder(event: &CalendarEvent) -> Option<String> {
    if event.cancelled || event.answer == Some(Rsvp::Declined) {
        return None;
    }
    Some(before_start((event.start - event.remind_at?) / 60_000))
}

/// `At start`, `15 min before`, `1 hour before`, `2 days before`.
pub fn before_start(minutes: i64) -> String {
    if minutes <= 0 {
        return "At start".into();
    }
    let units = [("week", 7 * 24 * 60), ("day", 24 * 60), ("hour", 60)];
    let whole = units.iter().find(|(_, length)| minutes % length == 0);
    match whole {
        Some((unit, length)) if minutes == *length => format!("1 {unit} before"),
        Some((unit, length)) => format!("{} {unit}s before", minutes / length),
        None => format!("{minutes} min before"),
    }
}

/// `820 B`, `4.2 KB`, `13 MB`.
pub fn bytes(size: i64) -> String {
    if size < 1024 {
        return format!("{} B", size.max(0));
    }
    let mut value = size as f64 / 1024.0;
    let mut unit = 0;
    // As it will be shown: 1023.9 KB would say 1024.
    while value.round() >= 1024.0 && unit < 3 {
        value /= 1024.0;
        unit += 1;
    }
    let digits = usize::from((value * 10.0).round() < 100.0);
    format!("{value:.digits$} {}", ["KB", "MB", "GB", "TB"][unit])
}

pub fn account_colour(account: i64) -> String {
    let slot = account.rem_euclid(i64::from(COLOURS)) + 1;
    format!("background: var(--nv-account-{slot})")
}

/// The same label has the same colour everywhere, without storing it.
pub fn label_colour(name: &str) -> String {
    let hash = name.encode_utf16().fold(0_i32, |hash, unit| {
        hash.wrapping_mul(31).wrapping_add(i32::from(unit))
    });
    account_colour(i64::from(hash.rem_euclid(COLOURS)))
}

fn filled(text: &Option<String>) -> Option<&str> {
    text.as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

pub fn sender(row: &InboxRow) -> String {
    person(&row.from_name, &row.from_address)
}

/// Who a row of the list is about: the sender, or the people your own message goes to.
pub fn correspondent(row: &InboxRow) -> String {
    match row.to.as_deref() {
        None => sender(row),
        Some([]) => "(no recipient)".into(),
        Some(people) => format!("To {}", people.join(", ")),
    }
}

/// The letter for the avatar of that row.
pub fn row_initial(row: &InboxRow) -> String {
    match row.to.as_deref() {
        None => initial(&sender(row)),
        Some(people) => initial(people.first().map_or("", String::as_str)),
    }
}

pub fn person(name: &Option<String>, address: &Option<String>) -> String {
    let name = filled(name).or_else(|| filled(address));
    name.unwrap_or("(unknown sender)").to_owned()
}

pub fn subject(subject: &Option<String>) -> String {
    filled(subject).unwrap_or("(no subject)").to_owned()
}

pub fn account_name(account: &MailAccount) -> String {
    filled(&account.display_name)
        .unwrap_or(&account.email)
        .to_owned()
}

pub fn initial(label: &str) -> String {
    let label = label.trim();
    // Some programs send a name in quotes.
    let first = label.chars().find(|sign| sign.is_alphanumeric());
    let first = first.or_else(|| label.chars().next());
    first.map_or("?".into(), |first| first.to_uppercase().collect())
}

/// Split a search excerpt into text and whether it was found.
pub fn marked(excerpt: &str) -> Vec<(String, bool)> {
    let mut parts = Vec::new();
    for (index, part) in excerpt.split("<mark>").enumerate() {
        let (hit, rest) = match part.split_once("</mark>") {
            Some((hit, rest)) if index > 0 => (hit, rest),
            _ => ("", part),
        };
        for (text, found) in [(hit, true), (rest, false)] {
            if !text.is_empty() {
                parts.push((text.to_owned(), found));
            }
        }
    }
    parts
}

/// Whether a message brings its own look. One that does not can take the colours of the theme.
pub fn is_designed(html: Option<&str>) -> bool {
    const LOOK: [&str; 5] = ["color", "background", "<style", "<table", "<font"];
    let html = html.unwrap_or_default().to_ascii_lowercase();
    // Only the tags, and of the values only styles: a text or an address may be about colours. A
    // value in quotes can have a `>`.
    let (mut inside, mut quoted, mut style) = (false, false, false);
    let mut tags = String::new();
    for sign in html.chars() {
        match sign {
            '<' if !inside => inside = true,
            '"' if inside => {
                quoted = !quoted;
                style = quoted && tags.ends_with(" style=");
            }
            '>' if !quoted => inside = false,
            _ => {}
        }
        if inside && (!quoted || style) {
            tags.push(sign);
        }
    }
    LOOK.iter().any(|look| tags.contains(look))
}

/// The document inside the message frame. The frame itself allows no script, form or
/// navigation; this policy also keeps every remote address out until a person asks for it.
///
/// `dark` is for a message without a look of its own, see [`is_designed`].
pub fn message_document(
    html: Option<&str>,
    text: Option<&str>,
    remote_images: bool,
    dark: bool,
) -> String {
    const STYLE: &str = "html{color-scheme:light}\
        body{margin:0;padding:12px 16px;font:14px/1.5 -apple-system,BlinkMacSystemFont,\"Segoe UI\",\
        Roboto,sans-serif;color:#2b2f36;background:#fff;word-break:break-word;overflow-wrap:anywhere}\
        img{max-width:100%;height:auto}table{max-width:100%}a{color:#275ee4}\
        .nv-plain{white-space:pre-wrap;font:inherit;margin:0}";
    // The surface, ink and action colours of the dark theme.
    const DARK: &str = "html{color-scheme:dark}\
        body{color:#e7edf4;background:#151d25}a{color:#8aaaff}";
    // Where a link leads, as a browser shows it. Important rules of the first layer win over
    // every rule of the message, so a sender cannot hide or change the address.
    const LINKS: &str = "@layer nuvora{a[href]:is(:hover,:focus)::after{\
        content:attr(href)!important;display:block!important;visibility:visible!important;\
        opacity:1!important;position:fixed!important;inset:auto auto 0 0!important;\
        z-index:2147483647!important;max-width:90%!important;padding:4px 10px!important;\
        font:12px/1.4 sans-serif!important;color:#fff!important;background:#2b2f36!important;\
        text-decoration:none!important;white-space:nowrap!important;overflow:hidden!important;\
        text-overflow:ellipsis!important}}";
    let dark = if dark { DARK } else { "" };
    // An address with `http:` is asked for over `https:`.
    let images = if remote_images {
        "data: https:; upgrade-insecure-requests"
    } else {
        "data:"
    };
    let body = match html.filter(|html| !html.trim().is_empty()) {
        Some(html) => html.to_owned(),
        None => {
            let text = text.unwrap_or_default();
            let text = text.replace('&', "&amp;").replace('<', "&lt;");
            format!("<pre class=\"nv-plain\">{text}</pre>")
        }
    };
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\">\
         <meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; \
         img-src {images}; style-src 'unsafe-inline'; font-src data:; form-action 'none'\">\
         <base target=\"_blank\"><style>{LINKS}{STYLE}{dark}</style></head><body>{body}</body></html>"
    )
}

/// Whether to offer loading remote images. Only the wording depends on it: the policy above
/// blocks them either way.
pub fn has_remote_images(html: &str) -> bool {
    let html = html.to_ascii_lowercase();
    let starts = |rest: &str| {
        let quote = |c: char| c.is_whitespace() || matches!(c, '"' | '\'');
        let rest = rest.trim_start_matches(quote);
        // A quote inside a style that is in quotes itself.
        let rest = rest.trim_start_matches("&quot;").trim_start();
        rest.starts_with("http://") || rest.starts_with("https://")
    };
    let after = |mark: &str, skip: &str| {
        html.match_indices(mark).any(|(at, _)| {
            let rest = html[at + mark.len()..].trim_start();
            rest.strip_prefix(skip).is_some_and(starts)
        })
    };
    after("src", "=") || after("srcset", "=") || after("background", "=") || after("url", "(")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_message_without_a_look_follows_the_theme() {
        assert!(!is_designed(None));
        assert!(!is_designed(Some("<div dir=\"ltr\">Hi<br>there</div>")));
        assert!(!is_designed(Some("<p>Which color do you like?</p>")));
        assert!(!is_designed(Some(
            "<a href=\"https://shop.test/colors\" title=\"background\">Link</a>"
        )));
        assert!(is_designed(Some(
            "<p style=\"margin:0;background:#fff\">Hi</p>"
        )));
        assert!(is_designed(Some("<td bgcolor=\"#fff\">")));
        assert!(is_designed(Some(
            "<td background=\"https://a.test/b.png\">"
        )));
        assert!(is_designed(Some("<p title=\"a > b\" style=\"color:red\">")));
        assert!(is_designed(Some("<font size=\"2\">Hi</font>")));
        assert!(is_designed(Some("<style>p{margin:0}</style>")));
        assert!(is_designed(Some("<p STYLE=\"Color:#111\">Hi</p>")));
        assert!(is_designed(Some("<TABLE><tr><td>Hi</td></tr></TABLE>")));
        let dark = |dark| message_document(None, Some("Hi"), false, dark);
        assert!(dark(true).contains("color-scheme:dark"));
        assert!(!dark(false).contains("color-scheme:dark"));
    }

    #[test]
    fn a_time_in_another_year_says_which_one() {
        let now = local(2026, 11, 31, 20_818);
        assert_eq!(future_time(local(2027, 0, 3, 20_821), now), "Tue 09:05");
        assert_eq!(
            future_time(local(2028, 0, 3, 21_186), now),
            "3 Jan 2028 09:05"
        );
        let summer = local(2026, 5, 1, 20_605);
        assert_eq!(
            future_time(local(2026, 11, 3, 20_790), summer),
            "3 Dec 09:05"
        );
    }

    #[test]
    fn many_recipients_are_counted() {
        let to: Vec<_> = ["a@x.test", "b@x.test", "c@x.test", "d@x.test"]
            .map(|address| Address {
                name: None,
                address: address.into(),
            })
            .into();
        assert_eq!(recipients(&to[..0]), "");
        assert_eq!(recipients(&to[..2]), "to a@x.test, b@x.test");
        assert_eq!(recipients(&to), "to a@x.test, b@x.test and 2 more");
    }

    #[test]
    fn next_week_is_the_coming_monday_and_never_today() {
        assert_eq!([0, 1, 2, 6].map(to_monday), [1, 7, 6, 2]);
    }

    #[test]
    fn sunday_snooze_omits_duplicate_next_week() {
        assert_eq!(
            snooze_choices(0),
            vec![("Later today", 0, 18), ("Tomorrow morning", 1, 8)]
        );
        for (weekday, monday) in [(1, 7), (2, 6), (3, 5), (4, 4), (5, 3), (6, 2)] {
            assert_eq!(
                snooze_choices(weekday),
                vec![
                    ("Later today", 0, 18),
                    ("Tomorrow morning", 1, 8),
                    ("Next week", monday, 8),
                ]
            );
        }
    }

    fn local(year: u32, month: u32, day: u32, day_number: i64) -> Local {
        Local {
            year,
            month,
            day,
            weekday: 2,
            hour: 9,
            minute: 5,
            day_number,
        }
    }

    #[test]
    fn times_are_as_short_as_they_can_be() {
        let now = local(2026, 11, 22, 100);
        assert_eq!(message_time(now, now), "09:05");
        assert_eq!(message_time(local(2026, 11, 3, 81), now), "3 Dec");
        assert_eq!(message_time(local(2025, 11, 3, -284), now), "3 Dec 2025");
        assert_eq!(day_and_time(now, now), "Today, 09:05");
        let day = |year, before| day_and_time(local(year, 11, 3, before), now);
        assert!(day(2026, 81).ends_with(", 3 Dec, 09:05"));
        assert!(day(2025, -284).ends_with(", 3 Dec 2025, 09:05"));
        assert_eq!(past_time(now, now), "today at 09:05");
        assert_eq!(
            past_time(local(2026, 11, 21, 99), now),
            "yesterday at 09:05"
        );
        assert_eq!(
            past_time(local(2025, 11, 31, 99), local(2026, 0, 1, 100)),
            "yesterday at 09:05"
        );
        assert_eq!(past_time(local(2026, 11, 3, 81), now), "on 3 Dec at 09:05");
        assert_eq!(
            past_time(local(2025, 11, 3, -284), now),
            "on 3 Dec 2025 at 09:05"
        );
        let future = |days: i64| future_time(local(2026, 11, 22, 100 + days), now);
        assert_eq!(future(0), "Today 09:05");
        assert_eq!(future(1), "Tomorrow 09:05");
        assert_eq!(future(6), "Tue 09:05");
        assert_eq!(future(7), "22 Dec 09:05");
    }

    #[test]
    fn a_day_is_named_and_a_reminder_is_exact() {
        let now = local(2026, 11, 22, 100);
        let name = |at| heading(at, now);
        assert_eq!(name(now), "Today");
        assert_eq!(name(local(2026, 11, 23, 101)), "Tomorrow");
        assert_eq!(name(local(2026, 11, 29, 107)), "Tuesday, 29 Dec");
        assert_eq!(name(local(2027, 0, 5, 114)), "Tuesday, 5 Jan 2027");
        assert_eq!(
            [1440, 2880].map(before_start),
            ["1 day before", "2 days before"]
        );
        let text = |minutes: i64| {
            reminder(&CalendarEvent {
                start: 0,
                remind_at: Some(-minutes * 60_000),
                ..CalendarEvent::default()
            })
            .unwrap()
        };
        assert_eq!(
            [0, 15, 60, 90, 120, 1440, 2160, 2880, 10_080].map(text),
            [
                "At start",
                "15 min before",
                "1 hour before",
                "90 min before",
                "2 hours before",
                "1 day before",
                "36 hours before",
                "2 days before",
                "1 week before"
            ]
        );
        assert_eq!(reminder(&CalendarEvent::default()), None);
        let cancelled = CalendarEvent {
            remind_at: Some(0),
            cancelled: true,
            ..CalendarEvent::default()
        };
        assert_eq!(reminder(&cancelled), None);
    }

    #[test]
    fn sizes_and_colours_match_the_react_interface() {
        let sizes = [820, 4301, 13 * 1024 * 1024].map(bytes);
        assert_eq!(sizes, ["820 B", "4.2 KB", "13 MB"]);
        let borders = [1023, 10_188, 10_239, 10_240, 1_048_575].map(bytes);
        assert_eq!(borders, ["1023 B", "9.9 KB", "10 KB", "10 KB", "1.0 MB"]);
        assert_eq!(account_colour(8), "background: var(--nv-account-1)");
        assert_eq!(account_colour(1), "background: var(--nv-account-2)");
        // The JavaScript hash of this name leaves 1.
        assert_eq!(label_colour("Work"), "background: var(--nv-account-2)");
    }

    #[test]
    fn a_circle_shows_a_letter_of_the_name() {
        for (name, shown) in [
            ("'Ann Lee'", "A"),
            ("\"ann\"", "A"),
            (" (Shop)", "S"),
            ("«Їжак»", "Ї"),
            ("7 days", "7"),
            ("***", "*"),
            (" ", "?"),
        ] {
            assert_eq!(initial(name), shown, "{name}");
        }
    }

    #[test]
    fn an_excerpt_splits_into_found_words_and_plain_text() {
        let parts = marked("<b>x</b> <mark>week</mark>ly <mark>plan</mark>");
        let parts: Vec<_> = parts
            .iter()
            .map(|(text, hit)| (text.as_str(), *hit))
            .collect();
        assert_eq!(
            parts,
            [
                ("<b>x</b> ", false),
                ("week", true),
                ("ly ", false),
                ("plan", true)
            ]
        );
    }

    #[test]
    fn a_plain_message_cannot_add_markup_and_remote_images_wait() {
        let document = message_document(None, Some("a < b & <img src=x>"), false, false);
        assert!(
            document.contains("a &lt; b &amp; &lt;img src=x>"),
            "{document}"
        );
        assert!(document.contains("img-src data:;"));
        let html = "<p>x</p>";
        assert!(
            message_document(Some(html), None, true, false)
                .contains("img-src data: https:; upgrade-insecure-requests;")
        );
        for remote in [
            "<img src=\"https://a.test/x\">",
            "<td background = 'HTTP://a.test'>",
            "<p style=\"background:url( https://a.test )\">",
            "<p style=\"background-image:url(&quot;https://a.test/b.png&quot;)\">",
        ] {
            assert!(has_remote_images(remote), "{remote}");
        }
        assert!(!has_remote_images(
            "<img src=\"data:x\"><a href=\"https://a.test\"><p style=\"background:url(&quot;data:x&quot;)\">"
        ));
    }
}
