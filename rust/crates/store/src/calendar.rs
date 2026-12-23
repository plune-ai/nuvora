//! Events on this computer. What a series means is worked out elsewhere; here it is text.

use crate::{MailStore, StoreError};
use nuvora_core::view::CalendarServer;
use rusqlite::{Connection, OptionalExtension, Row, params};

/// A row of the calendar.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct EventRecord {
    /// 0 until it is stored.
    pub id: i64,
    pub account_id: i64,
    pub uid: Option<String>,
    pub sequence: i64,
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub start: i64,
    pub end: i64,
    pub all_day: bool,
    /// `confirmed`, `tentative` or `cancelled`.
    pub status: String,
    pub organizer_email: Option<String>,
    pub organizer_name: Option<String>,
    /// JSON.
    pub attendees: String,
    /// `accepted`, `tentative` or `declined`.
    pub answer: Option<String>,
    pub remind_at: Option<i64>,
    pub reminded: bool,
    pub message_id: Option<i64>,
    /// JSON, for an event with several dates.
    pub series: Option<String>,
}

const COLUMNS: &str = "id, account_id, uid, sequence, title, description, location, start_ms,
    end_ms, all_day, status, organizer_email, organizer_name, attendees, my_rsvp, remind_at,
    reminded, message_id, series";

fn record(row: &Row<'_>) -> rusqlite::Result<EventRecord> {
    Ok(EventRecord {
        id: row.get(0)?,
        account_id: row.get(1)?,
        uid: row.get(2)?,
        sequence: row.get(3)?,
        title: row.get(4)?,
        description: row.get(5)?,
        location: row.get(6)?,
        start: row.get(7)?,
        end: row.get(8)?,
        all_day: row.get(9)?,
        status: row.get(10)?,
        organizer_email: row.get(11)?,
        organizer_name: row.get(12)?,
        attendees: row.get(13)?,
        answer: row.get(14)?,
        remind_at: row.get(15)?,
        reminded: row.get(16)?,
        message_id: row.get(17)?,
        series: row.get(18)?,
    })
}

fn write(db: &Connection, event: &EventRecord) -> Result<i64, StoreError> {
    let id = (event.id != 0).then_some(event.id);
    Ok(db.query_row(
        "INSERT INTO calendar_events(id, account_id, uid, sequence, title, description, location,
             start_ms, end_ms, all_day, status, organizer_email, organizer_name, attendees,
             my_rsvp, remind_at, reminded, message_id, series)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18,
             ?19)
         ON CONFLICT(id) DO UPDATE SET uid = excluded.uid, sequence = excluded.sequence,
             title = excluded.title, description = excluded.description,
             location = excluded.location, start_ms = excluded.start_ms,
             end_ms = excluded.end_ms, all_day = excluded.all_day, status = excluded.status,
             organizer_email = excluded.organizer_email, organizer_name = excluded.organizer_name,
             attendees = excluded.attendees, my_rsvp = excluded.my_rsvp,
             remind_at = excluded.remind_at, reminded = excluded.reminded,
             message_id = excluded.message_id, series = excluded.series,
             updated_at = CURRENT_TIMESTAMP
         RETURNING id",
        params![
            id,
            event.account_id,
            event.uid,
            event.sequence,
            event.title,
            event.description,
            event.location,
            event.start,
            event.end,
            event.all_day,
            event.status,
            event.organizer_email,
            event.organizer_name,
            event.attendees,
            event.answer,
            event.remind_at,
            event.reminded,
            event.message_id,
            event.series,
        ],
        |row| row.get(0),
    )?)
}

impl MailStore {
    /// Events that touch the time from `from` to `to`, and every series: whether one of its
    /// dates does is not known here.
    pub fn events(&self, from: i64, to: i64) -> Result<Vec<EventRecord>, StoreError> {
        let mut stmt = self.db.prepare(&format!(
            "SELECT {COLUMNS} FROM calendar_events
             WHERE series IS NOT NULL OR (start_ms < ?2 AND (end_ms > ?1 OR start_ms >= ?1))"
        ))?;
        let rows = stmt.query_map([from, to], record)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn event(&self, id: i64) -> Result<Option<EventRecord>, StoreError> {
        let query = format!("SELECT {COLUMNS} FROM calendar_events WHERE id = ?1");
        Ok(self.db.query_row(&query, [id], record).optional()?)
    }

    /// The stored version of an event. One without an identifier is recognized by what it says.
    pub fn known_event(&self, event: &EventRecord) -> Result<Option<EventRecord>, StoreError> {
        let query = format!(
            "SELECT {COLUMNS} FROM calendar_events WHERE account_id = ?1 AND CASE
                 WHEN ?2 IS NULL THEN uid IS NULL AND title = ?3 AND start_ms = ?4
                 ELSE uid = ?2 END"
        );
        let key = params![event.account_id, event.uid, event.title, event.start];
        Ok(self.db.query_row(&query, key, record).optional()?)
    }

    pub fn save_event(&self, event: &EventRecord) -> Result<i64, StoreError> {
        write(&self.db, event)
    }

    /// Add those that are not here yet. Returns how many that were.
    pub fn import_events(&mut self, events: &[EventRecord]) -> Result<usize, StoreError> {
        self.db.execute_batch("BEGIN IMMEDIATE")?;
        let added = events.iter().try_fold(0, |added, event| {
            if self.known_event(event)?.is_some() {
                return Ok(added);
            }
            write(&self.db, event).map(|_| added + 1)
        });
        let end = if added.is_ok() { "COMMIT" } else { "ROLLBACK" };
        self.db.execute_batch(end)?;
        added
    }

    pub fn delete_event(&self, id: i64) -> Result<(), StoreError> {
        self.db
            .execute("DELETE FROM calendar_events WHERE id = ?1", [id])?;
        Ok(())
    }

    /// Events with a reminder that was due by `now` and has not been shown.
    pub fn due_events(&self, now: i64) -> Result<Vec<EventRecord>, StoreError> {
        let mut stmt = self.db.prepare(&format!(
            "SELECT {COLUMNS} FROM calendar_events
             WHERE remind_at IS NOT NULL AND reminded = 0 AND remind_at <= ?1 ORDER BY remind_at"
        ))?;
        let rows = stmt.query_map([now], record)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// CalDAV servers.
    pub fn calendar_servers(&self) -> Result<Vec<CalendarServer>, StoreError> {
        let query = "SELECT id, address, user, calendars FROM calendar_servers ORDER BY id";
        let mut stmt = self.db.prepare(query)?;
        let rows = stmt.query_map([], |row| {
            let calendars: String = row.get(3)?;
            Ok(CalendarServer {
                id: row.get(0)?,
                address: row.get(1)?,
                user: row.get(2)?,
                calendars: serde_json::from_str(&calendars).unwrap_or_default(),
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn save_calendar_server(&self, server: &CalendarServer) -> Result<i64, StoreError> {
        let calendars = serde_json::to_string(&server.calendars).unwrap_or_else(|_| "[]".into());
        Ok(self.db.query_row(
            "INSERT INTO calendar_servers(address, user, calendars) VALUES (?1, ?2, ?3)
             ON CONFLICT(address, user) DO UPDATE SET calendars = excluded.calendars
             RETURNING id",
            params![server.address, server.user, calendars],
            |row| row.get(0),
        )?)
    }

    pub fn delete_calendar_server(&self, id: i64) -> Result<(), StoreError> {
        let query = "DELETE FROM calendar_servers WHERE id = ?1";
        self.db.execute(query, [id])?;
        Ok(())
    }

    /// Whose mail a message is.
    pub fn message_account(&self, message: i64) -> Result<Option<i64>, StoreError> {
        let query = "SELECT account_id FROM messages WHERE id = ?1";
        let account = self.db.query_row(query, [message], |row| row.get(0));
        Ok(account.optional()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_are_found_by_time_and_by_identifier() {
        let mut store = MailStore::in_memory().unwrap();
        store
            .db
            .execute_batch(
                "INSERT INTO accounts(id,email,provider,auth_type)
                 VALUES (1,'a@example.test','imap','password'),(2,'b@example.test','imap','password')",
            )
            .unwrap();
        let event = |uid: Option<&str>, start, end| EventRecord {
            account_id: 1,
            uid: uid.map(str::to_owned),
            title: "Plan".into(),
            start,
            end,
            status: "confirmed".into(),
            attendees: "[]".into(),
            ..EventRecord::default()
        };
        let mut moving = event(Some("one"), 100, 200);
        moving.id = store.save_event(&moving).unwrap();
        let count = |store: &MailStore, from, to| store.events(from, to).unwrap().len();
        // Touching the border is not enough, but an event without a length counts at its start.
        assert_eq!(
            [
                count(&store, 0, 100),
                count(&store, 199, 300),
                count(&store, 200, 300)
            ],
            [0, 1, 0]
        );
        let list = [
            event(None, 200, 200),
            event(Some("one"), 1, 2),
            event(None, 200, 200),
        ];
        assert_eq!(store.import_events(&list).unwrap(), 1);
        assert_eq!([count(&store, 200, 300), count(&store, 100, 200)], [1, 1]);

        moving.remind_at = Some(50);
        moving.series = Some("{}".into());
        assert_eq!(store.save_event(&moving).unwrap(), moving.id);
        assert_eq!(count(&store, 5000, 6000), 1);
        assert!(store.due_events(49).unwrap().is_empty());
        assert_eq!(store.due_events(50).unwrap(), [moving.clone()]);
        moving.reminded = true;
        store.save_event(&moving).unwrap();
        assert!(store.due_events(50).unwrap().is_empty());

        let other = EventRecord {
            account_id: 2,
            ..event(Some("one"), 0, 0)
        };
        assert!(store.known_event(&other).unwrap().is_none());
        assert_eq!(store.known_event(&list[1]).unwrap().unwrap().id, moving.id);
        store.delete_event(moving.id).unwrap();
        assert!(store.event(moving.id).unwrap().is_none());
    }
}
