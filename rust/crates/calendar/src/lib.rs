//! Events: calendar files, dates that repeat, and time zones. Pure: no files, no network.

mod ical;
mod rule;
mod zone;

pub use ical::{Calendar, NewEvent, Reply, parse};

use jiff::{ToSpan, civil::DateTime, tz::TimeZone};
use nuvora_core::{Address, view::Rsvp};
use rule::Rule;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use zone::{civil, instant, zone};

const DAY: i64 = 24 * 60 * 60 * 1000;
/// Dates of one event that were changed one by one. More is a try to keep the computer busy: it
/// would be a change on every day for 27 years.
const MOST_CHANGES: usize = 10_000;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum Status {
    #[default]
    Confirmed,
    Tentative,
    Cancelled,
}

/// An event of a file. Times are epoch milliseconds; whole days start at a local midnight.
#[derive(Clone, Debug, Default)]
pub struct Event {
    pub uid: Option<String>,
    /// It grows with each change that the organizer makes.
    pub sequence: i64,
    pub title: Option<String>,
    pub description: Option<String>,
    pub location: Option<String>,
    pub start: i64,
    pub end: i64,
    pub all_day: bool,
    pub status: Status,
    pub organizer: Option<Address>,
    pub attendees: Vec<Address>,
    pub series: Option<Series>,
    /// It is one date of an event that the file does not have.
    pub one_date: bool,
    /// Its rule is not known here, so there is only the first date.
    pub first_only: bool,
}

/// How an event repeats. Times are on the clock of `zone`, so a meeting at nine stays at nine
/// when the clocks change.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Series {
    /// `None` when only single dates of the event are known.
    pub start: Option<DateTime>,
    /// Days for whole days, else milliseconds.
    pub length: i64,
    pub all_day: bool,
    /// An IANA name or a POSIX rule; `None` is the zone of this computer.
    pub zone: Option<String>,
    pub rule: Option<String>,
    pub extra: Vec<DateTime>,
    pub excluded: Vec<DateTime>,
    pub changed: Vec<Change>,
    /// Milliseconds before each date.
    pub remind_before: Option<i64>,
}

/// One date that differs from the others.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Change {
    /// When it would have been.
    pub at: DateTime,
    pub sequence: i64,
    pub title: Option<String>,
    pub description: Option<String>,
    pub location: Option<String>,
    pub start: DateTime,
    pub end: DateTime,
    pub all_day: bool,
    pub cancelled: bool,
    pub answer: Option<Rsvp>,
}

/// One date of a series.
#[derive(Clone, Debug)]
pub struct Occurrence<'a> {
    pub start: i64,
    pub end: i64,
    pub change: Option<&'a Change>,
}

impl Series {
    pub fn read(text: &str) -> Option<Self> {
        serde_json::from_str(text).ok()
    }

    /// As the store keeps it.
    pub fn write(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }

    /// The dates that touch the time from `from` to `to`, in order.
    pub fn between(&self, from: i64, to: i64) -> Vec<Occurrence<'_>> {
        let zone = zone(self.zone.as_deref());
        let touches = |start: i64, end: i64| start < to && (end > from || start >= from);
        let changed = self.changed.iter().filter_map(|change| {
            Some(Occurrence {
                start: instant(change.start, &zone)?,
                end: instant(change.end, &zone)?,
                change: Some(change),
            })
        });
        let changes = self.changed.iter().map(|change| change.at);
        let gone: HashSet<_> = self.excluded.iter().copied().chain(changes).collect();
        let mut starts = civil(to, &zone)
            .map(|last| self.starts(last, &zone))
            .unwrap_or_default();
        starts.retain(|start| !gone.contains(start));
        let regular = starts.into_iter().filter_map(|at| {
            let start = instant(at, &zone)?;
            let end = match self.all_day {
                true => instant(at.checked_add(self.length.days()).ok()?, &zone)?,
                false => start.checked_add(self.length)?,
            };
            Some(Occurrence {
                start,
                end,
                change: None,
            })
        });
        let mut dates: Vec<_> = regular
            .chain(changed)
            .filter(|date| touches(date.start, date.end))
            .collect();
        dates.sort_by_key(|date| date.start);
        dates
    }

    fn starts(&self, last: DateTime, zone: &TimeZone) -> Vec<DateTime> {
        let Some(first) = self.start else {
            return Vec::new();
        };
        let mut starts = match self.rule.as_deref().and_then(Rule::parse) {
            Some(rule) => {
                let until = rule.until.as_deref();
                rule.starts(first, until.and_then(|until| end_of(until, zone)), last)
            }
            None => vec![first],
        };
        starts.extend(&self.extra);
        starts.sort_unstable();
        starts.dedup();
        starts
    }

    /// The first date that starts more than `before` milliseconds after `now`.
    pub fn next_after(&self, now: i64, before: i64) -> Option<i64> {
        let from = now.checked_add(before)?;
        // Most series have a date soon. A leap day comes back after at most eight years.
        [40, 8 * 366 + 1].into_iter().find_map(|days| {
            let dates = self.between(from, from + days * DAY);
            let mut dates = dates.iter().filter(|date| {
                let called_off = date.change.is_some_and(|change| change.cancelled);
                date.start > from && !called_off
            });
            dates.next().map(|date| date.start)
        })
    }

    /// Put a changed date in, in place of an older version of it.
    pub fn set(&mut self, mut change: Change) {
        match self.changed.binary_search_by_key(&change.at, |old| old.at) {
            Ok(known) => {
                let old = &mut self.changed[known];
                if old.sequence <= change.sequence {
                    change.answer = change.answer.or(old.answer);
                    *old = change;
                }
            }
            Err(place) if self.changed.len() < MOST_CHANGES => self.changed.insert(place, change),
            Err(_) => {}
        }
    }

    /// The changes of `other` on the clock of this series.
    fn on_this_clock(&self, other: &Self) -> Vec<Change> {
        let (from, to) = (zone(other.zone.as_deref()), zone(self.zone.as_deref()));
        let on = |at: DateTime| match other.zone == self.zone {
            true => Some(at),
            false => civil(instant(at, &from)?, &to),
        };
        let changes = other.changed.iter().filter_map(|change| {
            Some(Change {
                // A date without a time is the same on every clock.
                at: match other.all_day {
                    true => change.at,
                    false => on(change.at)?,
                },
                start: on(change.start)?,
                end: on(change.end)?,
                ..change.clone()
            })
        });
        changes.collect()
    }

    /// Take over the changes of `other`.
    pub fn take(&mut self, other: &Self) {
        for change in self.on_this_clock(other) {
            self.set(change);
        }
    }

    /// The change here of the date that `other` changes.
    pub fn known(&self, other: &Self) -> Option<&Change> {
        let at = self.on_this_clock(other).first()?.at;
        self.changed.iter().find(|change| change.at == at)
    }

    /// The organizer has sent the series again. Dates that were changed one by one stay, unless
    /// all of them have moved.
    pub fn replaces(&mut self, old: &Self) {
        self.remind_before = old.remind_before;
        let same = |new: &Self| {
            old.start.is_none()
                || (&new.start, &new.rule, &new.zone) == (&old.start, &old.rule, &old.zone)
        };
        if same(self) {
            let newer = std::mem::take(&mut self.changed);
            self.take(old);
            for change in newer {
                self.set(change);
            }
        }
    }

    /// The change that starts at `start`, for an answer about that date.
    pub fn change_at(&mut self, start: i64) -> Option<&mut Change> {
        let zone = zone(self.zone.as_deref());
        self.changed
            .iter_mut()
            .find(|change| instant(change.start, &zone) == Some(start))
    }

    pub fn describe(&self) -> Option<String> {
        self.start?;
        let rule = self.rule.as_deref().and_then(Rule::parse);
        Some(rule.map_or("On several dates".into(), |rule| rule.describe()))
    }
}

/// The last moment that `UNTIL` allows, on the clock of the event.
fn end_of(until: &str, zone: &TimeZone) -> Option<DateTime> {
    let at = until.trim_end_matches('Z');
    let time: DateTime = at.parse().ok()?;
    match (at.contains('T'), at.len() < until.len()) {
        (false, _) => Some(time.date().at(23, 59, 59, 0)),
        (true, true) => civil(instant(time, &TimeZone::UTC)?, zone),
        (true, false) => Some(time),
    }
}

/// What a notification says about an event that starts soon.
pub fn reminder(title: &str, start: i64, all_day: bool, now: i64) -> String {
    let zone = TimeZone::system();
    let (Some(at), Some(today)) = (civil(start, &zone), civil(now, &zone)) else {
        return title.to_owned();
    };
    let time = at.strftime("%H:%M");
    let day = at.strftime("%-d %b");
    match (all_day, at.date() == today.date()) {
        (true, true) => format!("{title} — all day today"),
        (true, false) => format!("{title} — {day}"),
        (false, true) => format!("{title} — {time}"),
        (false, false) => format!("{title} — {day}, {time}"),
    }
}

#[cfg(test)]
mod tests;
