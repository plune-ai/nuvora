//! Time zones, and moments in them.

use crate::{ical::Component, rule::Rule};
use jiff::{Timestamp, civil::DateTime, tz::TimeZone};

/// `None` is the zone of this computer.
pub(crate) fn zone(name: Option<&str>) -> TimeZone {
    let named = |name| TimeZone::get(name).or_else(|_| TimeZone::posix(name));
    name.and_then(|name| named(name).ok())
        .unwrap_or_else(TimeZone::system)
}

/// Epoch milliseconds. A time that the clocks skip or repeat is the one RFC 5545 names.
pub(crate) fn instant(at: DateTime, zone: &TimeZone) -> Option<i64> {
    let at = zone.to_ambiguous_timestamp(at).compatible().ok()?;
    Some(at.as_millisecond())
}

pub(crate) fn civil(at: i64, zone: &TimeZone) -> Option<DateTime> {
    Some(zone.to_datetime(Timestamp::from_millisecond(at).ok()?))
}

/// The zone a file describes itself, as a POSIX rule: Outlook calls its zones by names that no
/// one else has. `None` when the description is not usable.
pub(crate) fn described(zone: &Component) -> Option<String> {
    let latest = |name: &str| {
        let parts = zone.parts.iter().filter(|part| part.name == name);
        let parts = parts.filter_map(|part| {
            let start = part.value("DTSTART")?;
            Some((start, part))
        });
        // The dates have one form, so the text order is the order in time.
        parts.max_by_key(|(start, _)| *start)
    };
    let (standard_start, standard) = latest("STANDARD")?;
    let standard_offset = offset(standard.value("TZOFFSETTO")?)?;
    let daylight =
        latest("DAYLIGHT").filter(|(start, part)| !given_up(part, start, standard_start));
    let Some((daylight_start, daylight)) = daylight else {
        return Some(format!("<STD>{standard_offset}"));
    };
    let daylight_offset = offset(daylight.value("TZOFFSETTO")?)?;
    let begin = change(daylight, daylight_start)?;
    let end = change(standard, standard_start)?;
    Some(format!(
        "<STD>{standard_offset}<DST>{daylight_offset},{begin},{end}"
    ))
}

/// Whether summer time came for the last time, and standard time was set for good after that. The
/// two of one year stand for every year.
// ponytail: summer time that ended in the year before is still kept, because a file with
// only one year of its zone looks the same.
fn given_up(daylight: &Component, start: &str, standard_start: &str) -> bool {
    let year = |text: &str| text.trim().get(..4)?.parse::<i16>().ok();
    let last = match daylight.value("RRULE") {
        Some(rule) => Rule::parse(rule).and_then(|rule| year(&rule.until?)),
        None => year(start),
    };
    last.zip(year(standard_start))
        .is_some_and(|(last, standard)| last + 1 < standard)
}

/// `+0200` as POSIX writes it: how far behind UTC, so with the other sign.
fn offset(text: &str) -> Option<String> {
    let text = text.trim();
    let (sign, digits) = text.split_at_checked(1)?;
    let sign = match sign {
        "+" => "-",
        "-" => "+",
        _ => return None,
    };
    let part = |from: usize| digits.get(from..from + 2)?.parse::<u8>().ok();
    let (hours, minutes) = (part(0)?, part(2)?);
    let seconds = part(4).unwrap_or(0);
    Some(format!("{sign}{hours}:{minutes:02}:{seconds:02}"))
}

/// When the clocks change every year: `M10.5.0/4:00:00` is the last Sunday of October at 4.
fn change(part: &Component, start: &str) -> Option<String> {
    let start: DateTime = start.trim().trim_end_matches('Z').parse().ok()?;
    let time = start.time();
    let (month, week, weekday) = match part.value("RRULE") {
        Some(rule) => Rule::parse(rule)?.yearly()?,
        // Only the day of one year is known.
        None => {
            let last = start.day() + 7 > start.date().days_in_month();
            let week = if last { 5 } else { (start.day() - 1) / 7 + 1 };
            (start.month(), week, start.date().weekday())
        }
    };
    let weekday = weekday.to_sunday_zero_offset();
    Some(format!("M{month}.{week}.{weekday}/{time}"))
}
