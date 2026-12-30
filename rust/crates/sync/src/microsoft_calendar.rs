//! Events from Outlook, through Microsoft Graph.

use crate::{
    Engine,
    calendar::title,
    google_calendar::filled,
    online::{Problem, Service},
    online_calendar::{Found, PAGES},
};
use jiff::{civil::DateTime, tz::TimeZone};
use nuvora_auth::Grant;
use nuvora_core::view::{CalendarEvent, EventSource, OnlineCalendar, Rsvp};
use serde::{Deserialize, de::IgnoredAny};

pub(crate) const CALENDAR: Service = Service {
    grant: Grant::MicrosoftCalendar,
    name: "Outlook",
    missing: "This account has no calendar in Outlook.",
    limit: 32 * 1024 * 1024,
    too_large: "Outlook sent too much.",
};
const PATH: [&str; 3] = ["v1.0", "me", "calendarView"];
const FIELDS: &str = "id,iCalUId,subject,location,start,end,isAllDay,isCancelled,organizer,\
                      responseStatus,webLink,changeKey,type,isOrganizer,attendees,isReminderOn,\
                      reminderMinutesBeforeStart";

#[derive(Deserialize)]
struct Page {
    value: Vec<Item>,
    #[serde(rename = "@odata.nextLink")]
    next: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Item {
    id: String,
    #[serde(rename = "iCalUId")]
    uid: Option<String>,
    subject: Option<String>,
    location: Option<Location>,
    start: Option<Moment>,
    end: Option<Moment>,
    is_all_day: bool,
    is_cancelled: bool,
    organizer: Option<Organizer>,
    response_status: Option<Response>,
    web_link: Option<String>,
    change_key: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    is_organizer: bool,
    /// Only whether there are any.
    attendees: Vec<IgnoredAny>,
    is_reminder_on: bool,
    reminder_minutes_before_start: i64,
}

impl Item {
    /// The version, if a change concerns nobody and nothing but this one event.
    fn own_version(&self) -> Option<String> {
        let single = self.kind.as_deref() == Some("singleInstance");
        let own = self.is_organizer && single && self.attendees.is_empty() && !self.is_cancelled;
        self.change_key.clone().filter(|_| own)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Location {
    display_name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Moment {
    date_time: String,
    /// UTC, unless something else is asked for.
    time_zone: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Organizer {
    email_address: Address,
}

#[derive(Deserialize)]
struct Address {
    name: Option<String>,
    address: Option<String>,
}

#[derive(Deserialize)]
struct Response {
    response: Option<String>,
}

impl Moment {
    /// A whole day begins at the midnight of this computer: it is the same day on every wall.
    fn read(&self, all_day: bool, zone: &TimeZone) -> Option<i64> {
        let at: DateTime = self.date_time.parse().ok()?;
        let at = match all_day {
            true => zone.to_timestamp(at.date().at(0, 0, 0, 0)),
            false if self.time_zone == "UTC" => TimeZone::UTC.to_timestamp(at),
            false => return None,
        };
        Some(at.ok()?.as_millisecond())
    }
}

/// `None` for an event whose start cannot be read: a wrong time is worse than none.
fn shown(item: Item, account: i64, email: &str, zone: &TimeZone) -> Option<CalendarEvent> {
    let all_day = item.is_all_day;
    let version = item.own_version();
    let before = item.reminder_minutes_before_start;
    let remind_before = item.is_reminder_on.then_some(before);
    let start_at = item.start?;
    let start = start_at.read(all_day, zone)?;
    let end = item.end.and_then(|end| end.read(all_day, zone));
    let end = match end.filter(|end| *end > start) {
        Some(end) => end,
        // At least the day itself.
        None if all_day => {
            let day = start_at.date_time.parse::<DateTime>().ok()?.date();
            let next = zone.to_timestamp(day.tomorrow().ok()?.at(0, 0, 0, 0));
            next.ok()?.as_millisecond()
        }
        None => start,
    };
    let answer = item.response_status.and_then(|status| status.response);
    let organizer = item.organizer.map(|organizer| organizer.email_address);
    Some(CalendarEvent {
        account_id: account,
        title: title(&item.subject),
        location: item.location.and_then(|place| filled(place.display_name)),
        start,
        end,
        all_day,
        remind_at: remind_before.map(|minutes| start - minutes * 60_000),
        cancelled: item.is_cancelled,
        organizer: organizer.and_then(|from| filled(from.name).or_else(|| filled(from.address))),
        answer: match answer.as_deref() {
            Some("accepted") => Some(Rsvp::Accepted),
            Some("tentativelyAccepted") => Some(Rsvp::Tentative),
            Some("declined") => Some(Rsvp::Declined),
            _ => None,
        },
        source: Some(EventSource {
            calendar: OnlineCalendar::Microsoft,
            key: item.id,
            account: email.to_owned(),
            link: item
                .web_link
                .filter(|link| OnlineCalendar::Microsoft.has_page(link)),
            version,
        }),
        ..CalendarEvent::default()
    })
}

impl Engine {
    /// The events of the account's own calendar between two moments (RFC 3339).
    pub(crate) async fn microsoft_events(
        &self,
        account: i64,
        email: &str,
        from: &str,
        to: &str,
    ) -> std::result::Result<Vec<Found>, Problem> {
        let zone = TimeZone::system();
        // The view has every date of an event that repeats.
        let query = [
            ("startDateTime", from),
            ("endDateTime", to),
            ("$top", "1000"),
            ("$select", FIELDS),
        ];
        let mut page: Page = self.online_json(&CALENDAR, email, &PATH, &query).await?;
        let mut found = Vec::new();
        for _ in 0..PAGES {
            found.extend(page.value.into_iter().filter_map(|mut item| {
                let uid = item.uid.take();
                Some((uid, shown(item, account, email, &zone)?))
            }));
            match page.next {
                Some(next) => page = self.online_next(&CALENDAR, email, &next).await?,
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
            1,
            "me@example.test",
            &zone,
        )
    }

    #[test]
    fn a_whole_day_is_the_same_day_everywhere_and_a_moment_the_same_moment() {
        let day = read(
            r#"{"id":"a","isAllDay":true,
                "start":{"dateTime":"2026-12-24T00:00:00.0000000","timeZone":"UTC"},
                "end":{"dateTime":"2026-12-24T00:00:00.0000000","timeZone":"UTC"}}"#,
        );
        let day = day.unwrap();
        // Midnight in New York, and a day that is not empty.
        assert_eq!(day.start, 1_798_088_400_000);
        assert_eq!(day.end - day.start, 24 * 3_600_000);
        let call = read(
            r#"{"id":"b","subject":"Call","responseStatus":{"response":"declined"},
                "start":{"dateTime":"2026-12-24T08:00:00.0000000","timeZone":"UTC"},
                "webLink":"https://outlook.office365.com/owa/?itemid=1",
                "organizer":{"emailAddress":{"name":"","address":"ann@example.test"}}}"#,
        );
        let call = call.unwrap();
        assert_eq!((call.start, call.end), (1_798_099_200_000, call.start));
        assert_eq!(call.answer, Some(Rsvp::Declined));
        assert_eq!(call.organizer.as_deref(), Some("ann@example.test"));
        assert!(call.source.unwrap().link.is_some());
        let elsewhere =
            r#"{"id":"c","start":{"dateTime":"2026-12-24T08:00:00","timeZone":"Mars"}}"#;
        assert_eq!(read(elsewhere), None);
    }

    #[test]
    fn only_a_plain_event_of_ones_own_can_be_changed() {
        let version = |more: &str| {
            let item = format!(
                r#"{{"id":"a","changeKey":"k",
                    "start":{{"dateTime":"2026-12-24T08:00:00","timeZone":"UTC"}},{more}}}"#
            );
            read(&item).unwrap().source.unwrap().version
        };
        let mine = r#""type":"singleInstance","isOrganizer":true"#;
        assert_eq!(version(mine).as_deref(), Some("k"));
        assert_eq!(version(r#""type":"singleInstance""#), None);
        assert_eq!(version(r#""type":"occurrence","isOrganizer":true"#), None);
        assert_eq!(
            version(&format!(r#"{mine},"attendees":[{{"type":"required"}}]"#)),
            None
        );
        assert_eq!(version(&format!(r#"{mine},"isCancelled":true"#)), None);
    }
}
