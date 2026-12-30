//! The calendar: events a person makes, invitations in the mail with the answers to them, and
//! reminders.

use crate::{Engine, Failure, Result, outbox::now, reader::sender};
use nuvora_calendar::{Calendar, Event, Reply, Series, Status, parse, reminder};
use nuvora_core::{
    Address, ComposedAttachment, ComposedMessage,
    view::{CalendarEvent, Invitation, InvitationKind, Rsvp},
};
use nuvora_store::EventRecord;

/// The kind of a stored answer, both ways.
const ANSWERS: [(Rsvp, &str); 3] = [
    (Rsvp::Accepted, "accepted"),
    (Rsvp::Tentative, "tentative"),
    (Rsvp::Declined, "declined"),
];
const CANCELLED: &str = "cancelled";

fn answer_name(answer: Rsvp) -> &'static str {
    let known = ANSWERS.iter().find(|(known, _)| *known == answer);
    known.map_or("", |(_, name)| name)
}

pub(crate) fn answer(name: Option<&str>) -> Option<Rsvp> {
    let known = ANSWERS.iter().find(|(_, known)| Some(*known) == name);
    known.map(|(answer, _)| *answer)
}

/// A title goes into a subject line, so it must not have a second line.
fn one_line(text: &Option<String>) -> Option<String> {
    let text = text.as_deref()?.replace(char::is_control, " ");
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

pub(crate) fn title(text: &Option<String>) -> String {
    one_line(text).unwrap_or_else(|| "(no title)".into())
}

fn same(one: &str, other: &str) -> bool {
    one.trim().eq_ignore_ascii_case(other.trim())
}

fn series(record: &EventRecord) -> Option<Series> {
    record.series.as_deref().and_then(Series::read)
}

fn organizer(record: &EventRecord) -> Option<Address> {
    record.organizer_email.clone().map(|address| Address {
        name: record.organizer_name.clone(),
        address,
    })
}

/// A stored event as the calendar shows it. `me` is the address of its account.
fn shown(record: &EventRecord, series: Option<&Series>, me: &str) -> CalendarEvent {
    let theirs = record.organizer_email.as_deref();
    CalendarEvent {
        id: Some(record.id).filter(|id| *id != 0),
        account_id: record.account_id,
        title: record.title.clone(),
        description: record.description.clone(),
        location: record.location.clone(),
        start: record.start,
        end: record.end,
        all_day: record.all_day,
        cancelled: record.status == CANCELLED,
        organizer: record.organizer_name.clone().or(theirs.map(str::to_owned)),
        can_answer: record.uid.is_some() && theirs.is_some_and(|theirs| !same(theirs, me)),
        answer: answer(record.answer.as_deref()),
        remind_at: record.remind_at,
        repeats: series.and_then(Series::describe),
        source: None,
    }
}

/// The dates of a stored event from `from` to `to`.
pub(crate) fn dates(record: &EventRecord, me: &str, from: i64, to: i64) -> Vec<CalendarEvent> {
    let series = series(record);
    let whole = shown(record, series.as_ref(), me);
    let Some(series) = series else {
        return vec![whole];
    };
    let dates = series.between(from, to).into_iter().map(|date| {
        let mut event = CalendarEvent {
            start: date.start,
            end: date.end,
            remind_at: series.remind_before.map(|before| date.start - before),
            ..whole.clone()
        };
        if let Some(change) = date.change {
            event.title = one_line(&change.title).unwrap_or(event.title);
            event.description = change.description.clone().or(event.description);
            event.location = change.location.clone().or(event.location);
            event.all_day = change.all_day;
            event.cancelled |= change.cancelled;
            event.answer = change.answer.or(event.answer);
        }
        event
    });
    dates.collect()
}

/// What a file says goes into the row. What a person has chosen stays: the answer, the reminder.
pub(crate) fn update(record: &mut EventRecord, event: &Event) {
    let known = series(record);
    let before = match &known {
        Some(known) => known.remind_before,
        None => record.remind_at.map(|at| record.start - at),
    };
    let mut dates = event.series.clone();
    if let (Some(dates), Some(known)) = (&mut dates, &known) {
        dates.replaces(known);
    }
    if let Some(dates) = &mut dates
        && known.is_none()
    {
        dates.remind_before = before;
    }
    let single = dates.is_none();
    let moved = event.start - record.start;
    record.uid.clone_from(&event.uid);
    record.sequence = event.sequence;
    record.title = title(&event.title);
    record.description.clone_from(&event.description);
    record.location = one_line(&event.location);
    (record.start, record.end) = (event.start, event.end);
    record.all_day = event.all_day;
    record.status = match event.status {
        Status::Confirmed => "confirmed",
        Status::Tentative => "tentative",
        Status::Cancelled => CANCELLED,
    }
    .into();
    let organizer = event.organizer.as_ref();
    record.organizer_email = organizer.map(|person| person.address.clone());
    record.organizer_name = organizer.and_then(|person| one_line(&person.name));
    record.attendees = serde_json::to_string(&event.attendees).unwrap_or_else(|_| "[]".into());
    record.series = dates.as_ref().map(Series::write);
    if !single {
        remind_next(record, dates.as_ref(), now());
    } else if moved != 0 && record.id != 0 {
        record.remind_at = before.map(|before| event.start - before);
        record.reminded = false;
    }
}

/// The reminder of a series is always the one for its next date.
fn remind_next(record: &mut EventRecord, series: Option<&Series>, now: i64) {
    let next = series.and_then(|series| {
        let before = series.remind_before?;
        Some(series.next_after(now, before)? - before)
    });
    record.remind_at = next;
    record.reminded = false;
}

/// The stored event with what a file says about it. `Err` says why that cannot be.
fn merged(known: &EventRecord, event: &Event) -> Result<EventRecord> {
    let refuse = |why: &str| Err(Failure::Refused(why.into()));
    let mut record = known.clone();
    if let (Some(known), Some(new)) = (&known.organizer_email, &event.organizer)
        && !same(known, &new.address)
    {
        // Anybody can write a file with the identifier of another event.
        return refuse("Somebody else organizes the event that is on the calendar.");
    }
    if event.one_date {
        let (Some(mut stored), Some(new)) = (series(known), &event.series) else {
            return refuse("This date of the event is not on the calendar.");
        };
        stored.take(new);
        record.series = Some(stored.write());
        remind_next(&mut record, Some(&stored), now());
    } else if known.sequence > event.sequence {
        // An old message, opened again.
    } else if event.status == Status::Cancelled {
        record.status = CANCELLED.into();
        record.sequence = event.sequence;
    } else {
        update(&mut record, event);
    }
    Ok(record)
}

/// The one event that a message is about. A file with several is a calendar, not an invitation.
fn invited(raw: &[u8]) -> Option<(Event, Option<String>)> {
    let Calendar { method, mut events } = parse(raw);
    let known = ["PUBLISH", "REQUEST", "CANCEL"];
    if method
        .as_deref()
        .is_some_and(|method| !known.contains(&method))
        || events.len() != 1
    {
        return None;
    }
    let mut event = events.pop()?;
    if method.as_deref() == Some("CANCEL") {
        event.status = Status::Cancelled;
        if event.one_date
            && let Some(series) = &mut event.series
        {
            for change in &mut series.changed {
                change.cancelled = true;
            }
        }
    }
    Some((event, method))
}

impl Engine {
    pub fn events_between(&self, from: i64, to: i64) -> Result<Vec<CalendarEvent>> {
        let (records, accounts) =
            self.store(|store| Ok::<_, Failure>((store.events(from, to)?, store.accounts()?)))?;
        let mut events: Vec<_> = records
            .iter()
            .flat_map(|record| {
                let account = accounts.iter().find(|known| known.id == record.account_id);
                let me = account.map_or("", |account| account.email.as_str());
                dates(record, me, from, to)
            })
            .collect();
        events.sort_by_key(|event| (event.start, event.id));
        Ok(events)
    }

    /// Add an event, or change the one with the same `id`. Of a series only the reminder
    /// changes: the rest belongs to who has made it, and one date may differ from the others.
    /// Returns its `id`.
    pub fn change_event(&self, event: &CalendarEvent) -> Result<i64> {
        let refuse = |why: &str| Err(Failure::Refused(why.into()));
        let Some(title) = one_line(&Some(event.title.clone())) else {
            return refuse("The event needs a title.");
        };
        if event.end < event.start {
            return refuse("The event can’t end before it starts.");
        }
        let mut record = match event.id {
            Some(id) => match self.store(|store| store.event(id))? {
                Some(record) => record,
                None => return refuse("That event is no longer on the calendar."),
            },
            None => EventRecord {
                account_id: self.account(event.account_id)?.id,
                status: "confirmed".into(),
                attendees: "[]".into(),
                ..EventRecord::default()
            },
        };
        if let Some(mut series) = series(&record) {
            series.remind_before = event.remind_at.map(|at| event.start - at);
            record.series = Some(series.write());
            remind_next(&mut record, Some(&series), now());
        } else {
            let before = (record.start, record.remind_at);
            record.title = title;
            record.description.clone_from(&event.description);
            record.location = one_line(&event.location);
            (record.start, record.end) = (event.start, event.end);
            record.all_day = event.all_day;
            record.remind_at = event.remind_at;
            record.reminded &= before == (record.start, record.remind_at);
        }
        Ok(self.store(|store| store.save_event(&record))?)
    }

    /// The invitation in a file of a message, or `None` when it has none. Looking changes
    /// nothing.
    pub fn invitation(&self, message: i64, raw: &[u8]) -> Result<Option<Invitation>> {
        let Some((event, method)) = invited(raw) else {
            return Ok(None);
        };
        let Some(account) = self.store(|store| store.message_account(message))? else {
            return Ok(None);
        };
        let me = self.account(account)?.email;
        let mut record = EventRecord {
            account_id: account,
            message_id: Some(message),
            ..EventRecord::default()
        };
        update(&mut record, &event);
        let known = self.store(|store| store.known_event(&record))?;
        let mut view = shown(&record, event.series.as_ref(), &me);
        let (mut news, mut outdated) = (false, false);
        if let Some(known) = known {
            let stored = series(&known);
            let change = event.series.as_ref().filter(|_| event.one_date);
            let change = change.and_then(|change| stored.as_ref()?.known(change));
            view.id = Some(known.id);
            view.answer = match event.one_date {
                true => change.and_then(|change| change.answer),
                false => answer(known.answer.as_deref()),
            };
            outdated = event.sequence < change.map_or(known.sequence, |change| change.sequence)
                && event.one_date == change.is_some();
            news = merged(&known, &event).is_ok_and(|new| {
                let facts = |record: &EventRecord| EventRecord {
                    remind_at: None,
                    reminded: false,
                    ..record.clone()
                };
                facts(&new) != facts(&known)
            });
        }
        let invited = method.as_deref() == Some("REQUEST")
            || event
                .attendees
                .iter()
                .any(|person| same(&person.address, &me));
        let organizer_address = record.organizer_email;
        let own = organizer_address
            .as_deref()
            .is_some_and(|who| same(who, &me));
        let kind = match event.status {
            Status::Cancelled => InvitationKind::Cancelled,
            _ if own => InvitationKind::Own,
            _ if view.can_answer && invited => InvitationKind::Answer,
            _ => InvitationKind::Event,
        };
        Ok(Some(Invitation {
            kind,
            event: view,
            organizer_address,
            news,
            outdated,
            one_date: event.one_date,
            first_only: event.first_only,
        }))
    }

    /// Put the event of an invitation into the calendar, or bring the one there up to date, and
    /// send an answer when there is one.
    pub fn take_invitation(&self, message: i64, raw: &[u8], reply: Option<Rsvp>) -> Result<()> {
        let refuse = |why: &str| Err(Failure::Refused(why.into()));
        let account = self.store(|store| store.message_account(message))?;
        let (Some((event, _)), Some(account)) = (invited(raw), account) else {
            return refuse("The invitation could not be read.");
        };
        let mut fresh = EventRecord {
            account_id: account,
            message_id: Some(message),
            ..EventRecord::default()
        };
        update(&mut fresh, &event);
        let cancelled = event.status == Status::Cancelled;
        let known = self.store(|store| store.known_event(&fresh))?;
        let mut record = match known {
            None if cancelled => return refuse("This event is not on the calendar."),
            None => fresh,
            Some(known) => EventRecord {
                message_id: Some(message),
                ..merged(&known, &event)?
            },
        };
        record.id = self.store(|store| store.save_event(&record))?;
        match reply {
            Some(reply) => self.reply(record, event.one_date.then_some(event.start), reply),
            None => Ok(()),
        }
    }

    pub fn delete_event(&self, id: i64) -> Result<()> {
        Ok(self.store(|store| store.delete_event(id))?)
    }

    /// Answer the invitation of an event in the calendar. `start` is the date on screen: when
    /// that date differs from the others, the answer is about it alone.
    pub fn answer_event(&self, id: i64, start: i64, reply: Rsvp) -> Result<()> {
        let record = self.store(|store| store.event(id))?;
        let record = record
            .ok_or_else(|| Failure::Refused("That event is no longer on the calendar.".into()))?;
        self.reply(record, Some(start), reply)
    }

    fn reply(&self, mut record: EventRecord, date: Option<i64>, reply: Rsvp) -> Result<()> {
        let account = self.account(record.account_id)?;
        let (Some(uid), Some(organizer)) = (record.uid.clone(), organizer(&record)) else {
            return Err(Failure::Refused("Nobody waits for an answer.".into()));
        };
        if same(&organizer.address, &account.email) {
            return Err(Failure::Refused("You organize this event.".into()));
        }
        let mut dates = series(&record);
        let change = date.and_then(|date| {
            let change = dates.as_mut()?.change_at(date)?;
            change.answer = Some(reply);
            Some((date, change.clone()))
        });
        let me = sender(&account);
        let mut answer = Reply {
            uid: &uid,
            sequence: record.sequence,
            title: &record.title,
            start: record.start,
            end: record.end,
            all_day: record.all_day,
            date: None,
            organizer: &organizer,
            me: &me,
            answer: reply,
            now: now(),
        };
        if let (Some((start, change)), Some(series)) = (&change, &dates) {
            let length = series.between(*start, start + 1);
            let length = length.iter().find(|date| date.start == *start);
            answer.sequence = change.sequence;
            answer.start = *start;
            answer.end = length.map_or(*start, |date| date.end);
            answer.all_day = change.all_day;
            answer.date = Some((change.at, series));
        }
        let word = match reply {
            Rsvp::Accepted => "Accepted",
            Rsvp::Tentative => "Tentative",
            Rsvp::Declined => "Declined",
        };
        let did = match reply {
            Rsvp::Accepted => "has accepted",
            Rsvp::Tentative => "may come to",
            Rsvp::Declined => "has declined",
        };
        let message = ComposedMessage {
            to: vec![organizer.address.clone()],
            subject: format!("{word}: {}", record.title),
            text: Some(format!("{} {did} “{}”.", account.email, record.title)),
            attachments: vec![ComposedAttachment {
                filename: "invite-reply.ics".into(),
                content: Some(answer.write()),
                content_type: Some("text/calendar; method=REPLY; charset=utf-8".into()),
                ..ComposedAttachment::default()
            }],
            ..ComposedMessage::default()
        };
        match change {
            Some(_) => record.series = dates.as_ref().map(Series::write),
            None => record.answer = Some(answer_name(reply).into()),
        }
        self.store(|store| store.save_event(&record))?;
        self.queue(account.id, message, None)?;
        self.send_queued();
        Ok(())
    }

    /// The title and the text of a notification, when something starts soon. Each reminder is
    /// given once.
    pub fn due_reminders(&self, now: i64) -> Result<Option<(String, String)>> {
        let mut soon = Vec::new();
        for mut record in self.store(|store| store.due_events(now))? {
            let due = record.remind_at.unwrap_or(now);
            let series = series(&record);
            let before = series.as_ref().and_then(|series| series.remind_before);
            // After a long sleep several dates of a series may have gone by.
            let to = before.map_or(i64::MAX, |before| now.saturating_add(before).max(now) + 1);
            let dates = dates(&record, "", now, to);
            soon.extend(dates.into_iter().filter(|event| {
                let reminder = event.remind_at.unwrap_or(now);
                !event.cancelled
                    && event.answer != Some(Rsvp::Declined)
                    && event.end.max(event.start + 1) > now
                    && (due..=now).contains(&reminder)
            }));
            match &series {
                Some(series) => remind_next(&mut record, Some(series), now),
                None => record.reminded = true,
            }
            self.store(|store| store.save_event(&record))?;
        }
        Ok(match &soon[..] {
            [] => None,
            [one] => Some((
                "Upcoming event".into(),
                reminder(&one.title, one.start, one.all_day, now),
            )),
            many => Some((
                "Upcoming events".into(),
                format!("{} events start soon.", many.len()),
            )),
        })
    }

    /// Events from a file. Returns how many are new, and how many were here already.
    pub(crate) fn import_events(&self, account: i64, raw: &[u8]) -> Result<(usize, usize)> {
        let records = parse(raw).events;
        let records = records.iter().map(|event| {
            let mut record = EventRecord {
                account_id: account,
                ..EventRecord::default()
            };
            update(&mut record, event);
            record
        });
        let records: Vec<_> = records.collect();
        let added = self.store(|store| store.import_events(&records))?;
        Ok((added, records.len() - added))
    }
}
