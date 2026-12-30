//! Events from Google Calendar.

use crate::{
    Engine,
    calendar::{answer, title},
    online::{Problem, Service},
    online_calendar::{Found, PAGES},
};
use jiff::{Timestamp, civil::Date, tz::TimeZone};
use nuvora_auth::Grant;
use nuvora_core::view::{CalendarEvent, EventSource, OnlineCalendar};
use serde::{Deserialize, Serialize};

pub(crate) const CALENDAR: Service = Service {
    grant: Grant::GoogleCalendar,
    name: "Google Calendar",
    missing: "This account has no Google Calendar.",
    limit: 32 * 1024 * 1024,
    too_large: "Google Calendar sent too much.",
};
pub(crate) const GONE: &str = "This event is not there any more.";
pub(crate) const PATH: [&str; 5] = ["calendar", "v3", "calendars", "primary", "events"];
const FIELDS: &str = "nextPageToken,defaultReminders,items(id,iCalUID,etag,status,summary,location,\
                      htmlLink,organizer(displayName,email,self),attendees(self,responseStatus),\
                      attendeesOmitted,recurringEventId,eventType,locked,reminders,start,end)";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    #[serde(default)]
    items: Vec<Item>,
    next_page_token: Option<String>,
    /// For the events that do not say anything else.
    #[serde(default)]
    default_reminders: Vec<Reminder>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Item {
    id: String,
    #[serde(rename = "iCalUID")]
    uid: Option<String>,
    etag: Option<String>,
    status: Option<String>,
    summary: Option<String>,
    location: Option<String>,
    html_link: Option<String>,
    organizer: Option<Organizer>,
    attendees: Vec<Attendee>,
    attendees_omitted: bool,
    recurring_event_id: Option<String>,
    event_type: Option<String>,
    locked: bool,
    reminders: Option<Reminders>,
    start: Edge,
    end: Edge,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Organizer {
    display_name: Option<String>,
    email: Option<String>,
    #[serde(default, rename = "self")]
    me: bool,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Reminders {
    use_default: bool,
    overrides: Vec<Reminder>,
}

#[derive(Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(crate) struct Reminder {
    /// `popup` or `email`.
    pub(crate) method: String,
    pub(crate) minutes: i64,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Attendee {
    #[serde(rename = "self")]
    me: bool,
    response_status: Option<String>,
}

/// A day, or a moment.
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Edge {
    date: Option<String>,
    date_time: Option<String>,
}

impl Edge {
    /// The moment, and whether it is the start of a whole day. A day begins at the midnight of
    /// this computer: it is the same day on every wall.
    fn read(&self, zone: &TimeZone) -> Option<(i64, bool)> {
        if let Some(at) = &self.date_time {
            let at: Timestamp = at.parse().ok()?;
            return Some((at.as_millisecond(), false));
        }
        let day: Date = self.date.as_ref()?.parse().ok()?;
        let at = zone.to_timestamp(day.at(0, 0, 0, 0)).ok()?;
        Some((at.as_millisecond(), true))
    }
}

pub(crate) fn filled(text: Option<String>) -> Option<String> {
    text.filter(|text| !text.trim().is_empty())
}

impl Item {
    /// The version, if a change concerns nobody and nothing but this one event.
    fn own_version(&self) -> Option<String> {
        let mine = self.organizer.as_ref().is_some_and(|from| from.me);
        let guests = !self.attendees.is_empty() || self.attendees_omitted;
        let plain = self.event_type.as_deref().unwrap_or("default") == "default";
        let cancelled = self.status.as_deref() == Some("cancelled");
        let own = mine && plain && !guests && !cancelled && !self.locked;
        let version = self.etag.clone().filter(|_| own);
        version.filter(|_| self.recurring_event_id.is_none())
    }
}

/// `None` for an event whose start cannot be read: a wrong time is worse than none.
fn shown(
    item: Item,
    known: &[Reminder],
    account: i64,
    email: &str,
    zone: &TimeZone,
) -> Option<CalendarEvent> {
    let version = item.own_version();
    let reminders = item.reminders.as_ref().map(|own| match own.use_default {
        true => known,
        false => &own.overrides,
    });
    let popup = reminders.into_iter().flatten();
    let popup = popup
        .filter(|one| one.method == "popup")
        .map(|one| one.minutes);
    let remind_before = popup.min();
    let (start, all_day) = item.start.read(zone)?;
    let end = item.end.read(zone).map_or(start, |(end, _)| end);
    let me = item.attendees.iter().find(|attendee| attendee.me);
    let organizer = item.organizer;
    let organizer =
        organizer.and_then(|from| filled(from.display_name).or_else(|| filled(from.email)));
    Some(CalendarEvent {
        account_id: account,
        title: title(&item.summary),
        location: filled(item.location),
        start,
        end: end.max(start),
        all_day,
        remind_at: remind_before.map(|minutes| start - minutes * 60_000),
        cancelled: item.status.as_deref() == Some("cancelled"),
        organizer,
        answer: answer(me.and_then(|me| me.response_status.as_deref())),
        source: Some(EventSource {
            calendar: OnlineCalendar::Google,
            key: item.id,
            account: email.to_owned(),
            link: item
                .html_link
                .filter(|link| OnlineCalendar::Google.has_page(link)),
            version,
        }),
        ..CalendarEvent::default()
    })
}

impl Engine {
    /// All reminders of an event as they are now, also those that Nuvora does not show.
    pub(crate) async fn google_reminders(
        &self,
        service: &Service,
        email: &str,
        key: &str,
    ) -> std::result::Result<Vec<Reminder>, Problem> {
        #[derive(Default, Deserialize)]
        #[serde(default)]
        struct Event {
            reminders: Reminders,
        }
        let path = [&PATH[..], &[key]].concat();
        let query = [("fields", "reminders")];
        let one = Service {
            missing: GONE,
            ..*service
        };
        let event: Event = self.online_json(&one, email, &path, &query).await?;
        if !event.reminders.use_default {
            return Ok(event.reminders.overrides);
        }
        // Only a list says what the calendar has for all of its events.
        let query = [("maxResults", "1"), ("fields", "defaultReminders")];
        let page: Page = self.online_json(service, email, &PATH, &query).await?;
        Ok(page.default_reminders)
    }

    /// The events of the account's own calendar between two moments (RFC 3339).
    pub(crate) async fn google_events(
        &self,
        account: i64,
        email: &str,
        from: &str,
        to: &str,
    ) -> std::result::Result<Vec<Found>, Problem> {
        let zone = TimeZone::system();
        let mut found = Vec::new();
        let mut token = String::new();
        for _ in 0..PAGES {
            let mut query = vec![
                ("timeMin", from),
                ("timeMax", to),
                // Google works out the dates of an event that repeats.
                ("singleEvents", "true"),
                ("orderBy", "startTime"),
                ("maxResults", "2500"),
                ("fields", FIELDS),
            ];
            if !token.is_empty() {
                query.push(("pageToken", &token));
            }
            let page: Page = self.online_json(&CALENDAR, email, &PATH, &query).await?;
            let known = page.default_reminders;
            found.extend(page.items.into_iter().filter_map(|mut item| {
                let uid = item.uid.take();
                Some((uid, shown(item, &known, account, email, &zone)?))
            }));
            match page.next_page_token {
                Some(next) => token = next,
                None => break,
            }
        }
        Ok(found)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(item: &str) -> Option<CalendarEvent> {
        let zone = TimeZone::get("America/New_York").unwrap();
        shown(
            serde_json::from_str(item).unwrap(),
            &[Reminder {
                method: "popup".into(),
                minutes: 10,
            }],
            1,
            "me@example.test",
            &zone,
        )
    }

    #[test]
    fn a_whole_day_is_the_same_day_everywhere_and_a_moment_the_same_moment() {
        let day = read(r#"{"id":"a","start":{"date":"2026-12-24"},"end":{"date":"2026-12-25"}}"#);
        let day = day.unwrap();
        assert!(day.all_day);
        // Midnight in New York.
        assert_eq!(day.start, 1_798_088_400_000);
        assert_eq!(day.end - day.start, 24 * 3_600_000);
        assert_eq!(day.title, "(no title)");
        let call = read(
            r#"{"id":"b","summary":"Call","start":{"dateTime":"2026-12-24T10:00:00+02:00"},
                "attendees":[{"responseStatus":"accepted"},{"self":true,"responseStatus":"declined"}],
                "htmlLink":"javascript:alert(1)"}"#,
        );
        let call = call.unwrap();
        assert_eq!((call.start, call.end), (1_798_099_200_000, call.start));
        assert_eq!(call.answer, answer(Some("declined")));
        assert_eq!(call.source.unwrap().link, None);
        assert_eq!(read(r#"{"id":"c","start":{"date":"soon"}}"#), None);
    }

    #[test]
    fn only_a_plain_event_of_ones_own_can_be_changed() {
        let version = |more: &str| {
            let item =
                format!(r#"{{"id":"a","etag":"\"7\"","start":{{"date":"2026-12-24"}},{more}}}"#);
            read(&item).unwrap().source.unwrap().version
        };
        let mine = r#""organizer":{"self":true}"#;
        assert_eq!(version(mine).as_deref(), Some("\"7\""));
        assert_eq!(version(r#""organizer":{"email":"ann@example.test"}"#), None);
        for more in [
            r#""attendees":[{"self":true}]"#,
            r#""attendeesOmitted":true"#,
            r#""recurringEventId":"b""#,
            r#""eventType":"birthday""#,
            r#""locked":true"#,
            r#""status":"cancelled""#,
        ] {
            assert_eq!(version(&format!("{mine},{more}")), None, "{more}");
        }
    }

    #[test]
    fn a_reminder_is_the_events_own_or_the_calendars() {
        let before = |reminders: &str| {
            let item = format!(
                r#"{{"id":"a","start":{{"dateTime":"2026-12-24T10:00:00Z"}},
                    "reminders":{reminders}}}"#
            );
            let event = read(&item).unwrap();
            event.remind_at.map(|at| (event.start - at) / 60_000)
        };
        assert_eq!(before(r#"{"useDefault":true}"#), Some(10));
        let own = r#"{"useDefault":false,"overrides":[{"method":"email","minutes":5},
                      {"method":"popup","minutes":30}]}"#;
        assert_eq!(before(own), Some(30));
        assert_eq!(before(r#"{"useDefault":false}"#), None);
    }
}
