//! Calendars on a CalDAV server. Their events are shown and never stored.

use crate::{
    Engine, Failure, Result,
    calendar::{dates, update},
};
use jiff::Timestamp;
use nuvora_auth::Secret;
use nuvora_caldav::{Error, Server};
use nuvora_core::{
    Credentials,
    view::{CalendarEvent, CalendarServer, EventSource, OnlineCalendar, ServerCalendar},
};
use nuvora_store::EventRecord;

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        match error {
            Error::Network | Error::Incomplete => Self::Offline(error.to_string()),
            Error::Auth => Self::Blocked(error.to_string()),
            _ => Self::Refused(error.to_string()),
        }
    }
}

/// The name of the secret. The credential store is one for all profiles, so the name says for
/// whom and where the password is. No account has a space in its address.
fn key(address: &str, user: &str) -> String {
    format!("{user} at {address}")
}

fn moment(at: i64) -> String {
    let at = Timestamp::from_second(at.div_euclid(1000)).unwrap_or_default();
    at.to_string().replace(['-', ':'], "")
}

/// The dates between two moments of the events in a file from a calendar.
fn read(file: &str, from: i64, to: i64) -> Vec<(Option<String>, CalendarEvent)> {
    let events = nuvora_calendar::parse(file.as_bytes()).events;
    let dates = events.iter().flat_map(|event| {
        let mut record = EventRecord::default();
        update(&mut record, event);
        let uid = event.uid.clone();
        let dates = dates(&record, "", from, to).into_iter();
        dates.map(move |date| (uid.clone(), date))
    });
    // An event of one date is in the file, whether it is asked for or not.
    let asked =
        |event: &CalendarEvent| event.start < to && (event.end > from || event.start >= from);
    dates.filter(|(_, event)| asked(event)).collect()
}

impl Engine {
    /// Look for the calendars of a person on a server, and keep it. The same one again brings
    /// its list of calendars and the password up to date.
    pub async fn add_calendar_server(
        &self,
        address: &str,
        user: &str,
        password: &str,
    ) -> Result<CalendarServer> {
        let (address, user) = (address.trim(), user.trim());
        // A person may leave out what goes without saying.
        let address = &match address.contains("://") {
            true => address.to_owned(),
            false => format!("https://{address}"),
        };
        let found = Server::new(address, user, password)?.calendars().await?;
        let mut server = CalendarServer {
            address: address.into(),
            user: user.into(),
            calendars: found
                .into_iter()
                .map(|calendar| ServerCalendar {
                    name: calendar.name,
                    url: calendar.url,
                })
                .collect(),
            ..CalendarServer::default()
        };
        let secret = Secret::Password {
            user: user.into(),
            password: password.into(),
        };
        self.0.auth.save(&key(address, user), secret).await?;
        server.id = self.store(|store| store.save_calendar_server(&server))?;
        Ok(server)
    }

    pub async fn remove_calendar_server(&self, id: i64) -> Result<()> {
        if let Some(server) = self.calendar_server(id)? {
            let key = key(&server.address, &server.user);
            self.0.auth.forget(&key).await?;
            self.store(|store| store.delete_calendar_server(id))?;
        }
        Ok(())
    }

    fn calendar_server(&self, id: i64) -> Result<Option<CalendarServer>> {
        let servers = self.store(|store| store.calendar_servers())?;
        Ok(servers.into_iter().find(|server| server.id == id))
    }

    /// A server with its calendars, ready to be asked.
    pub(crate) async fn open_calendar_server(&self, id: i64) -> Result<(CalendarServer, Server)> {
        let Some(known) = self.calendar_server(id)? else {
            return Err(Failure::Refused("This server is no longer here.".into()));
        };
        let key = key(&known.address, &known.user);
        let Credentials::Password { password, .. } = self.0.auth.credentials(&key).await? else {
            return Err(Error::Auth.into());
        };
        let server = Server::new(&known.address, &known.user, &password)?;
        Ok((known, server))
    }

    /// The events between two moments, without those that this calendar has from an invitation in
    /// the mail.
    pub async fn server_events(&self, id: i64, from: i64, to: i64) -> Result<Vec<CalendarEvent>> {
        let (known, server) = self.open_calendar_server(id).await?;
        let (start, end) = (moment(from), moment(to));
        let mut found = Vec::new();
        for calendar in &known.calendars {
            let files = match server.events(&calendar.url, &start, &end).await {
                // Deleted there since the server was added: the others are still good.
                Err(Error::Gone) => continue,
                files => files?,
            };
            for file in files {
                found.extend(read(&file, from, to).into_iter().map(|(uid, event)| {
                    let source = Some(EventSource {
                        calendar: OnlineCalendar::CalDav,
                        key: format!("{} {}", calendar.url, uid.as_deref().unwrap_or_default()),
                        account: known.user.clone(),
                        link: None,
                        version: None,
                    });
                    let event = CalendarEvent {
                        source,
                        can_answer: false,
                        ..event
                    };
                    (uid, event)
                }));
            }
        }
        self.not_here(found, "", from, to)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_series_comes_whole_and_shows_the_dates_that_were_asked_for() {
        let file = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nSUMMARY:Standup\r\n\
                    DTSTART:20300601T090000Z\r\nDTEND:20300601T091500Z\r\nRRULE:FREQ=DAILY\r\n\
                    END:VEVENT\r\nBEGIN:VEVENT\r\nUID:a\r\nSUMMARY:Late standup\r\n\
                    RECURRENCE-ID:20300603T090000Z\r\nDTSTART:20300603T110000Z\r\n\
                    DTEND:20300603T111500Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let at = |text: &str| text.parse::<Timestamp>().unwrap().as_millisecond();
        let (from, to) = (at("2030-06-02T00:00:00Z"), at("2030-06-04T00:00:00Z"));
        let titles = |file: &str| -> Vec<_> {
            let mut events = read(file, from, to);
            events.sort_by_key(|(_, event)| event.start);
            events.into_iter().map(|(_, event)| event.title).collect()
        };
        assert_eq!(titles(file), ["Standup", "Late standup"]);
        // Somebody invited to that one date only has no more than it.
        let alone = file.replace("SUMMARY:Standup\r\n", "SUMMARY:Standup\r\nEND:VEVENT\r\n");
        let (_, change) = alone.split_once("END:VEVENT\r\nBEGIN:VEVENT").unwrap();
        let alone = format!("BEGIN:VCALENDAR\r\nBEGIN:VEVENT{change}");
        assert_eq!(titles(&alone), ["Late standup"]);
        assert_eq!(moment(from), "20300602T000000Z");
    }
}
