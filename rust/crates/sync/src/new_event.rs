//! A new event in a calendar that is somewhere else, and a change of one that is there.
//!
//! Each new one has a name before it is sent. When the answer is lost and the person tries again, the
//! calendar knows the event by this name and does not keep it twice.

use crate::{
    Engine, Failure, Result,
    google_calendar::{self, Reminder},
    microsoft_calendar,
    online::{Service, allowed, refused},
};
use jiff::{Timestamp, civil::Date, tz::TimeZone};
use nuvora_auth::{Grant, Response};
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
/// And no more than this many for one event.
const REMINDERS: usize = 5;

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

/// What is new in `after`. Only that is sent, so nothing that Nuvora does not show is lost. The
/// start and the end go together: a service may move the one when it gets the other. Google merges
/// an edge into the one it has, so what a day has and a time has not is taken away by name.
fn changes(before: Value, after: Value) -> Value {
    let (Value::Object(before), Value::Object(mut after)) = (before, after) else {
        return Value::Null;
    };
    let moved = ["start", "end"]
        .iter()
        .any(|edge| before[*edge] != after[*edge]);
    for edge in ["start", "end"] {
        let old: &[&str] = match (&before[edge]["date"], &after[edge]["date"]) {
            (Value::Null, Value::String(_)) => &["dateTime", "timeZone"],
            (Value::String(_), Value::Null) => &["date"],
            _ => &[],
        };
        for name in old {
            after[edge][*name] = Value::Null;
        }
    }
    after.retain(|key, value| before[key] != *value || moved && (key == "start" || key == "end"));
    Value::Object(after)
}

/// The reminders after the shown one was changed. The others stay, but who wants none on the screen
/// gets none there.
fn reminders(mut all: Vec<Reminder>, shown: Option<i64>, new: Option<i64>) -> Vec<Reminder> {
    let on_screen = |one: &Reminder| one.method == "popup";
    let Some(minutes) = new else {
        all.retain(|one| !on_screen(one));
        return all;
    };
    all.retain(|one| !on_screen(one) || Some(one.minutes) != shown && one.minutes != minutes);
    let method = "popup".into();
    all.insert(0, Reminder { method, minutes });
    all.truncate(REMINDERS);
    all
}

fn changed_meanwhile(service: &Service) -> Failure {
    Failure::Refused(format!(
        "This event was changed in {} in the meantime. Close this window and open the event again.",
        service.name
    ))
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

    /// Change an event that an account has in its online calendar. `before` is how it was shown.
    /// Nothing is overwritten: if the event is another version by now, this is refused. False while
    /// the person has not allowed it.
    pub async fn change_online_event(
        &self,
        before: &CalendarEvent,
        event: &CalendarEvent,
    ) -> Result<bool> {
        let source = before.source.as_ref();
        let known =
            source.and_then(|source| Some((source.key.as_str(), source.version.as_deref()?)));
        let Some((key, version)) = known else {
            let why = "This event has to be changed where it lives.";
            return Err(Failure::Refused(why.into()));
        };
        let (email, service) = self.changing(before.account_id)?;
        let zone = TimeZone::system();
        // The form has no reminder for whole days, so it cannot say anything about one.
        let event = &CalendarEvent {
            remind_at: match event.all_day {
                true => before.remind_at.map(|at| at + event.start - before.start),
                false => event.remind_at,
            },
            ..event.clone()
        };
        let google = matches!(service.grant, Grant::GoogleCalendarChanges);
        let write = if google { for_google } else { for_microsoft };
        let mut body = changes(write(before, key, &zone), write(event, key, &zone));
        if body == json!({}) {
            return Ok(true);
        }
        let gone = |answer: &Response| match answer.status().as_u16() {
            404 | 410 => Err(refused(google_calendar::GONE)),
            412 => Err(changed_meanwhile(service).into()),
            _ => Ok(()),
        };
        let sent = async {
            let answer = if google {
                // Google puts the list that it gets in the place of the one it has.
                if body.get("reminders").is_some() {
                    let all = self.google_reminders(service, &email, key).await?;
                    let all = reminders(all, minutes_before(before), minutes_before(event));
                    body["reminders"]["overrides"] = json!(all);
                }
                let path = [&google_calendar::PATH[..], &[key]].concat();
                self.online_change(service, &email, &path, Some(version), &body)
                    .await?
            } else {
                // Microsoft documents no condition for a change, only the version.
                // ponytail: a change in the moment between the two requests is not noticed.
                let path = ["v1.0", "me", "events", key];
                let query = [("$select", "changeKey")];
                let auth = &self.0.auth;
                let answer = auth.get(&email, service.grant, &path, &query).await?;
                gone(&answer)?;
                let now: Value = service.parse(&service.finish(answer).await?)?;
                if now["changeKey"] != version {
                    return Err(changed_meanwhile(service).into());
                }
                self.online_change(service, &email, &path, None, &body)
                    .await?
            };
            gone(&answer)?;
            service.finish(answer).await.map(drop)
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
    fn only_what_is_new_is_sent() {
        let zone = TimeZone::UTC;
        let before = CalendarEvent {
            title: "Dentist".into(),
            location: Some("Main street".into()),
            start: 1_798_088_400_000,
            end: 1_798_090_200_000,
            ..CalendarEvent::default()
        };
        let sent = |after: &CalendarEvent| {
            let write = |event| for_google(event, "a", &zone);
            changes(write(&before), write(after))
        };
        assert_eq!(sent(&before), json!({}));
        let mut after = before.clone();
        after.title = "Dentist, again".into();
        assert_eq!(sent(&after), json!({ "summary": "Dentist, again" }));
        after.title = before.title.clone();
        after.end += 60_000;
        let keys = sent(&after);
        let keys: Vec<_> = keys.as_object().unwrap().keys().cloned().collect();
        assert_eq!(keys, ["end", "start"]);
    }

    #[test]
    fn an_edge_has_a_day_or_a_time_but_not_both() {
        let zone = TimeZone::UTC;
        let timed = CalendarEvent {
            start: 1_798_070_400_000,
            end: 1_798_156_800_000,
            ..CalendarEvent::default()
        };
        let whole = CalendarEvent {
            all_day: true,
            ..timed.clone()
        };
        let sent = |before, after| {
            let write = |event| for_google(event, "a", &zone);
            changes(write(before), write(after))
        };
        assert_eq!(
            sent(&timed, &whole)["start"],
            json!({ "date": "2026-12-24", "dateTime": null, "timeZone": null })
        );
        assert_eq!(
            sent(&whole, &timed)["end"],
            json!({ "dateTime": "2026-12-25T00:00:00Z", "date": null })
        );
    }

    #[test]
    fn a_changed_reminder_leaves_the_others_alone() {
        let list = |all: &[(&str, i64)]| -> Vec<Reminder> {
            let one = |(method, minutes): &(&str, i64)| Reminder {
                method: (*method).into(),
                minutes: *minutes,
            };
            all.iter().map(one).collect()
        };
        let all = [("email", 10), ("popup", 10), ("popup", 60)];
        let after = |shown, new| reminders(list(&all), shown, new);
        let expected = [("popup", 30), ("email", 10), ("popup", 60)];
        assert_eq!(after(Some(10), Some(30)), list(&expected));
        let expected = [("popup", 60), ("email", 10)];
        assert_eq!(after(Some(10), Some(60)), list(&expected));
        assert_eq!(after(Some(10), None), list(&[("email", 10)]));
        let five = [
            ("email", 1),
            ("email", 2),
            ("email", 3),
            ("email", 4),
            ("email", 5),
        ];
        assert_eq!(reminders(list(&five), None, Some(9)).len(), 5);
    }

    #[test]
    fn a_name_is_only_a_name() {
        assert!(check("0123456789abcdef").is_ok());
        assert!(check("../../0123456789abcdef").is_err());
        assert!(check("abc").is_err());
    }
}
