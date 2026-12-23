//! Events from the calendar that an account has at Google or Microsoft. They are shown and never
//! stored: the original is there.

use crate::{
    Engine, Failure, Result, calendar::dates, google_calendar, microsoft_calendar, online::allowed,
};
use jiff::Timestamp;
use nuvora_auth::Grant;
use nuvora_core::view::{CalendarEvent, OnlineCalendar};

/// An event with the name that all calendars know it by.
pub(crate) type Found = (Option<String>, CalendarEvent);

/// A page may be short, or empty, with more behind it. This many pages are not one view.
pub(crate) const PAGES: usize = 20;

impl Engine {
    fn online_calendar(&self, account: i64) -> Result<(String, OnlineCalendar)> {
        let account = self.account(account)?;
        match OnlineCalendar::of(&account.provider) {
            Some(calendar) => Ok((account.email, calendar)),
            _ => Err(Failure::Refused(
                "This account has no online calendar.".into(),
            )),
        }
    }

    /// Ask the person for access to the calendar of an account. False when they refuse.
    pub async fn connect_calendar(
        &self,
        account: i64,
        open: impl FnOnce(&str) -> std::io::Result<()>,
    ) -> Result<bool> {
        let grant = match self.online_calendar(account)?.1 {
            OnlineCalendar::Google => Grant::GoogleCalendar,
            _ => Grant::MicrosoftCalendar,
        };
        self.allow(account, grant, open).await
    }

    /// The events between two moments, without those that this calendar has from an invitation in
    /// the mail. `None` while the person has not given access.
    pub async fn online_events(
        &self,
        account: i64,
        from: i64,
        to: i64,
    ) -> Result<Option<Vec<CalendarEvent>>> {
        let (email, calendar) = self.online_calendar(account)?;
        let time = |at| {
            Timestamp::from_millisecond(at)
                .unwrap_or_default()
                .to_string()
        };
        let (start, end) = (time(from), time(to));
        let found = match calendar {
            OnlineCalendar::Google => {
                let found = self.google_events(account, &email, &start, &end).await;
                allowed(&google_calendar::CALENDAR, found)?
            }
            _ => {
                let found = self.microsoft_events(account, &email, &start, &end).await;
                allowed(&microsoft_calendar::CALENDAR, found)?
            }
        };
        match found {
            Some(found) => self.not_here(found, &email, from, to).map(Some),
            None => Ok(None),
        }
    }

    /// Events from elsewhere without those that this calendar has from an invitation in the mail.
    pub(crate) fn not_here(
        &self,
        found: Vec<Found>,
        email: &str,
        from: i64,
        to: i64,
    ) -> Result<Vec<CalendarEvent>> {
        let known = self.store(|store| store.events(from, to))?;
        let known: Vec<Found> = known
            .iter()
            .filter(|record| record.uid.is_some())
            .flat_map(|record| {
                let dates = dates(record, email, from, to).into_iter();
                dates.map(|date| (record.uid.clone(), date))
            })
            .collect();
        // Microsoft gives every date of a series a name of its own, so the title counts too.
        let same = |(uid, event): &Found| {
            known.iter().any(|(known_uid, known)| {
                known.start == event.start
                    && (known_uid == uid || (known.end, &known.title) == (event.end, &event.title))
            })
        };
        let new = found.into_iter().filter(|found| !same(found));
        Ok(new.map(|(_, event)| event).collect())
    }
}
