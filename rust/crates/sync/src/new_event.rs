//! A new event in a calendar that is somewhere else.
//!
//! Each one has a name before it is sent. When the answer is lost and the person tries again, the
//! calendar knows the event by this name and does not keep it twice.

use crate::{
    Engine, Failure, Result, google_calendar, microsoft_calendar,
    online::{Service, allowed},
};
use jiff::{Timestamp, civil::Date, tz::TimeZone};
use nuvora_auth::Grant;
use nuvora_calendar::NewEvent;
use nuvora_core::view::{CalendarEvent, OnlineCalendar};
use serde_json::{Value, json};

const GOOGLE: Service = Service {
    grant: Grant::GoogleCalendarChanges,
    ..google_calendar::CALENDAR
};
const MICROSOFT: Service = Service {
    grant: Grant::MicrosoftCalendarChanges,
    ..microsoft_calendar::CALENDAR
};
const CONFLICT: u16 = 409;
/// Google takes a reminder up to four weeks before.
const FOUR_WEEKS: i64 = 40_320;

fn date(at: i64, zone: &TimeZone) -> Date {
    let at = Timestamp::from_millisecond(at).unwrap_or_default();
    zone.to_datetime(at).date()
}

fn moment(at: i64) -> Timestamp {
    Timestamp::from_second(at.div_euclid(1000)).unwrap_or_default()
}

fn minutes_before(event: &CalendarEvent) -> Option<i64> {
    let before = (event.start - event.remind_at?) / 60_000;
    Some(before.clamp(0, FOUR_WEEKS))
}

fn for_google(event: &CalendarEvent, key: &str, zone: &TimeZone) -> Value {
    let edge = |at| match event.all_day {
        true => json!({ "date": date(at, zone).to_string() }),
        false => json!({ "dateTime": moment(at).to_string() }),
    };
    let reminders: Vec<_> = minutes_before(event)
        .map(|minutes| json!({ "method": "popup", "minutes": minutes }))
        .into_iter()
        .collect();
    json!({
        "id": key,
        "summary": event.title,
        "description": event.description,
        "location": event.location,
        "start": edge(event.start),
        "end": edge(event.end),
        "reminders": { "useDefault": false, "overrides": reminders },
    })
}

fn for_microsoft(event: &CalendarEvent, key: &str, zone: &TimeZone) -> Value {
    let edge = |at| {
        // A whole day has to begin at a midnight. Which one that is, says the date.
        let at = match event.all_day {
            true => format!("{}T00:00:00", date(at, zone)),
            false => moment(at).to_string().trim_end_matches('Z').to_owned(),
        };
        json!({ "dateTime": at, "timeZone": "UTC" })
    };
    let remind = minutes_before(event);
    json!({
        "transactionId": key,
        "subject": event.title,
        "body": { "contentType": "text", "content": event.description.as_deref().unwrap_or("") },
        "location": { "displayName": event.location.as_deref().unwrap_or("") },
        "start": edge(event.start),
        "end": edge(event.end),
        "isAllDay": event.all_day,
        "isReminderOn": remind.is_some(),
        "reminderMinutesBeforeStart": remind.unwrap_or(0),
    })
}

/// The name goes into an address, and Google wants it short and simple.
fn check(key: &str) -> Result<()> {
    let simple = |c: char| c.is_ascii_digit() || ('a'..='f').contains(&c);
    match (16..=64).contains(&key.len()) && key.chars().all(simple) {
        true => Ok(()),
        false => Err(Failure::Refused("The event has no name.".into())),
    }
}

impl Engine {
    fn changing(&self, account: i64) -> Result<(String, &'static Service)> {
        let account = self.account(account)?;
        match OnlineCalendar::of(&account.provider) {
            Some(OnlineCalendar::Google) => Ok((account.email, &GOOGLE)),
            Some(OnlineCalendar::Microsoft) => Ok((account.email, &MICROSOFT)),
            _ => Err(Failure::Refused(
                "This account has no online calendar.".into(),
            )),
        }
    }

    /// Ask the person whether new events may go to the calendar of an account. False when they
    /// refuse.
    pub async fn allow_calendar_changes(
        &self,
        account: i64,
        open: impl FnOnce(&str) -> std::io::Result<()>,
    ) -> Result<bool> {
        let grant = self.changing(account)?.1.grant;
        self.allow(account, grant, open).await
    }

    /// Put a new event into the calendar that its account has online. False while the person has
    /// not allowed it.
    pub async fn create_online_event(&self, event: &CalendarEvent, key: &str) -> Result<bool> {
        check(key)?;
        let (email, service) = self.changing(event.account_id)?;
        let zone = TimeZone::system();
        let sent = async {
            match service.grant {
                Grant::GoogleCalendarChanges => {
                    let body = for_google(event, key, &zone);
                    let path = google_calendar::PATH;
                    let answer = self.online_send(service, &email, &path, &body).await?;
                    if answer.status().as_u16() == CONFLICT {
                        return Ok(());
                    }
                    service.finish(answer).await.map(drop)
                }
                _ => {
                    let body = for_microsoft(event, key, &zone);
                    let path = ["v1.0", "me", "events"];
                    let answer = self.online_send(service, &email, &path, &body).await?;
                    service.finish(answer).await.map(drop)
                }
            }
        };
        Ok(allowed(service, sent.await)?.is_some())
    }

    /// Put a new event into a calendar on a server.
    pub async fn create_server_event(
        &self,
        id: i64,
        calendar: &str,
        event: &CalendarEvent,
        key: &str,
    ) -> Result<()> {
        check(key)?;
        let (known, server) = self.open_calendar_server(id).await?;
        if !known.calendars.iter().any(|known| known.url == calendar) {
            return Err(Failure::Refused("This calendar is no longer here.".into()));
        }
        let file = NewEvent {
            uid: key,
            title: &event.title,
            description: event.description.as_deref(),
            location: event.location.as_deref(),
            start: event.start,
            end: event.end,
            all_day: event.all_day,
            remind_before: minutes_before(event),
            now: Timestamp::now().as_millisecond(),
        };
        Ok(server.create(calendar, key, &file.write()).await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_event_says_the_same_to_both() {
        let zone = TimeZone::get("America/New_York").unwrap();
        let mut event = CalendarEvent {
            title: "Review".into(),
            location: Some("Room 2".into()),
            // Midnight in New York, 24 December 2026.
            start: 1_798_088_400_000,
            end: 1_798_088_400_000 + 24 * 3_600_000,
            all_day: true,
            ..CalendarEvent::default()
        };
        let google = for_google(&event, "00ff", &zone);
        assert_eq!(google["start"], json!({ "date": "2026-12-24" }));
        assert_eq!(google["end"], json!({ "date": "2026-12-25" }));
        assert_eq!(google["reminders"]["overrides"], json!([]));
        let microsoft = for_microsoft(&event, "00ff", &zone);
        let midnight = json!({ "dateTime": "2026-12-24T00:00:00", "timeZone": "UTC" });
        assert_eq!(microsoft["start"], midnight);
        assert_eq!(microsoft["isReminderOn"], json!(false));

        event.all_day = false;
        event.remind_at = Some(event.start - 15 * 60_000);
        let google = for_google(&event, "00ff", &zone);
        let start = json!({ "dateTime": "2026-12-24T05:00:00Z" });
        assert_eq!(google["start"], start);
        assert_eq!(google["reminders"]["overrides"][0]["minutes"], json!(15));
        let microsoft = for_microsoft(&event, "00ff", &zone);
        let start = json!({ "dateTime": "2026-12-24T05:00:00", "timeZone": "UTC" });
        assert_eq!(microsoft["start"], start);
        assert_eq!(microsoft["reminderMinutesBeforeStart"], json!(15));
    }

    #[test]
    fn a_name_is_only_a_name() {
        assert!(check("0123456789abcdef").is_ok());
        assert!(check("../../0123456789abcdef").is_err());
        assert!(check("abc").is_err());
    }
}
