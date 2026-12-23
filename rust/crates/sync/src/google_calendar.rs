//! Events from Google Calendar. They are shown and never stored: Google has the original.

use crate::{
    Engine, Result,
    calendar::{answer, title},
    google::{Service, allowed},
};
use jiff::{Timestamp, civil::Date, tz::TimeZone};
use nuvora_auth::Grant;
use nuvora_core::view::{CalendarEvent, EventSource};
use serde::Deserialize;
use std::collections::HashSet;

const CALENDAR: Service = Service {
    grant: Grant::Calendar,
    name: "Google Calendar",
    missing: "This account has no Google Calendar.",
    limit: 32 * 1024 * 1024,
    too_large: "Google Calendar sent too much.",
};
const PATH: [&str; 5] = ["calendar", "v3", "calendars", "primary", "events"];
const FIELDS: &str = "nextPageToken,items(id,iCalUID,status,summary,description,location,htmlLink,\
                      organizer(displayName,email),attendees(self,responseStatus),start,end)";
/// A page may be short, or empty, with more behind it. This many pages are not one view.
const PAGES: usize = 20;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    #[serde(default)]
    items: Vec<Item>,
    next_page_token: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Item {
    id: String,
    #[serde(rename = "iCalUID")]
    uid: Option<String>,
    status: Option<String>,
    summary: Option<String>,
    description: Option<String>,
    location: Option<String>,
    html_link: Option<String>,
    organizer: Option<Organizer>,
    attendees: Vec<Attendee>,
    start: Edge,
    end: Edge,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Organizer {
    display_name: Option<String>,
    email: Option<String>,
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

fn filled(text: Option<String>) -> Option<String> {
    text.filter(|text| !text.trim().is_empty())
}

/// `None` for an event whose start cannot be read: a wrong time is worse than none.
fn shown(item: Item, account: i64, email: &str, zone: &TimeZone) -> Option<CalendarEvent> {
    let (start, all_day) = item.start.read(zone)?;
    let end = item.end.read(zone).map_or(start, |(end, _)| end);
    let me = item.attendees.iter().find(|attendee| attendee.me);
    let organizer = item.organizer;
    let organizer =
        organizer.and_then(|from| filled(from.display_name).or_else(|| filled(from.email)));
    Some(CalendarEvent {
        account_id: account,
        title: title(&item.summary),
        description: filled(item.description),
        location: filled(item.location),
        start,
        end: end.max(start),
        all_day,
        cancelled: item.status.as_deref() == Some("cancelled"),
        organizer,
        answer: answer(me.and_then(|me| me.response_status.as_deref())),
        source: Some(EventSource {
            key: item.id,
            account: email.to_owned(),
            link: item.html_link.filter(|link| EventSource::is_page(link)),
        }),
        ..CalendarEvent::default()
    })
}

impl Engine {
    /// The events of the account's own calendar at Google between two moments, soonest first.
    /// Those that this calendar has from an invitation in the mail are left out. `None` while
    /// the person has not given access.
    pub async fn google_events(
        &self,
        account: i64,
        from: i64,
        to: i64,
    ) -> Result<Option<Vec<CalendarEvent>>> {
        let email = self.account(account)?.email;
        let time = |at| {
            Timestamp::from_millisecond(at)
                .unwrap_or_default()
                .to_string()
        };
        let (from_text, to_text) = (time(from), time(to));
        let mut items = Vec::new();
        let mut token = String::new();
        for _ in 0..PAGES {
            let mut query = vec![
                ("timeMin", from_text.as_str()),
                ("timeMax", &to_text),
                // Google works out the dates of an event that repeats.
                ("singleEvents", "true"),
                ("orderBy", "startTime"),
                ("maxResults", "2500"),
                ("fields", FIELDS),
            ];
            if !token.is_empty() {
                query.push(("pageToken", &token));
            }
            let page = self.google_json(&CALENDAR, &email, &PATH, &query).await;
            let Some::<Page>(page) = allowed(&CALENDAR, page)? else {
                return Ok(None);
            };
            items.extend(page.items);
            match page.next_page_token {
                Some(next) => token = next,
                None => break,
            }
        }
        let known = self.store(|store| store.events(from, to))?;
        let known: Vec<_> = known
            .iter()
            .filter_map(|record| Some((record.uid.as_deref()?, record)))
            .flat_map(|(uid, record)| {
                let dates = crate::calendar::dates(record, &email, from, to);
                dates
                    .into_iter()
                    .map(move |event| (uid.to_owned(), event.start))
            })
            .collect();
        let known: HashSet<_> = known.into_iter().collect();
        let zone = TimeZone::system();
        let events = items.into_iter().filter_map(|mut item| {
            let uid = item.uid.take().unwrap_or_default();
            let event = shown(item, account, &email, &zone)?;
            (!known.contains(&(uid, event.start))).then_some(event)
        });
        Ok(Some(events.collect()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(item: &str) -> Option<CalendarEvent> {
        let zone = TimeZone::get("America/New_York").unwrap();
        shown(
            serde_json::from_str(item).unwrap(),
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
}
