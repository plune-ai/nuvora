//! iCalendar files (RFC 5545) and the messages about invitations that they carry (RFC 5546).

use crate::{
    Change, Event, Series, Status,
    rule::Rule,
    zone::{civil, described, instant, zone},
};
use jiff::{
    Span, ToSpan,
    civil::{Date, DateTime},
    tz::TimeZone,
};
use nuvora_core::{Address, view::Rsvp};
use nuvora_mime::lines::{escape, filled, fold, lines, split, value_start};
use std::{collections::HashMap, fmt::Write};

/// Components inside components. Real files use three levels.
const DEPTH: usize = 8;
/// An event outside these years is a mistake, or a try to keep the computer busy.
const YEARS: std::ops::RangeInclusive<i16> = 1900..=2200;

#[derive(Debug, Default)]
pub(crate) struct Component {
    pub name: String,
    properties: Vec<Property>,
    pub parts: Vec<Component>,
}

#[derive(Debug)]
struct Property {
    name: String,
    parameters: Vec<(String, String)>,
    value: String,
}

impl Property {
    fn read(line: &[u8]) -> Option<Self> {
        let colon = value_start(line)?;
        let head = String::from_utf8_lossy(&line[..colon]);
        let mut quoted = false;
        let mut head = head.split(|c| {
            quoted ^= c == '"';
            c == ';' && !quoted
        });
        let name = head.next()?.trim().to_uppercase();
        let parameters = head.filter_map(|parameter| {
            let (name, value) = parameter.split_once('=')?;
            Some((name.trim().to_uppercase(), value.replace('"', "")))
        });
        Some(Self {
            name,
            parameters: parameters.collect(),
            value: String::from_utf8_lossy(&line[colon + 1..]).into_owned(),
        })
    }

    fn parameter(&self, name: &str) -> Option<&str> {
        let mut parameters = self.parameters.iter();
        let found = parameters.find(|(known, _)| known == name);
        found.map(|(_, value)| value.as_str())
    }

    fn address(&self) -> Option<Address> {
        let value = self.value.trim();
        let address = match value.get(..7) {
            Some(scheme) if scheme.eq_ignore_ascii_case("mailto:") => &value[7..],
            _ => value,
        };
        let bad = |c: char| c.is_whitespace() || c.is_control() || "<>,;\"".contains(c);
        // Not every calendar names people by their address; it is in a parameter then (RFC 7986,
        // section 6.2).
        let known = [Some(address), self.parameter("EMAIL").map(str::trim)];
        let address = known
            .into_iter()
            .flatten()
            .find(|address| address.contains('@') && !address.contains(bad))?;
        Some(Address {
            name: self.parameter("CN").map(str::to_owned).and_then(filled),
            address: address.to_owned(),
        })
    }
}

impl Component {
    fn property(&self, name: &str) -> Option<&Property> {
        self.properties
            .iter()
            .find(|property| property.name == name)
    }

    pub fn value(&self, name: &str) -> Option<&str> {
        self.property(name).map(|property| property.value.as_str())
    }

    fn text(&self, name: &str) -> Option<String> {
        filled(split(self.value(name)?, None).concat())
    }
}

/// The calendars of a file.
fn read(raw: &[u8]) -> Vec<Component> {
    let mut open = vec![Component::default()];
    for line in lines(raw) {
        let Some(property) = Property::read(&line) else {
            continue;
        };
        match property.name.as_str() {
            "BEGIN" if open.len() < DEPTH => open.push(Component {
                name: property.value.trim().to_uppercase(),
                ..Component::default()
            }),
            "BEGIN" => {}
            "END" => {
                let name = property.value.trim().to_uppercase();
                if open.len() > 1
                    && open.last().is_some_and(|last| last.name == name)
                    && let Some(done) = open.pop()
                    && let Some(outer) = open.last_mut()
                {
                    outer.parts.push(done);
                }
            }
            _ => {
                if let Some(last) = open.last_mut() {
                    last.properties.push(property);
                }
            }
        }
    }
    open.swap_remove(0).parts
}

/// A date, or a time on the clock of a zone.
#[derive(Clone, Debug)]
struct Moment {
    at: DateTime,
    whole_day: bool,
    zone: Option<String>,
}

impl Moment {
    fn instant(&self) -> Option<i64> {
        instant(self.at, &zone(self.zone.as_deref()))
    }

    /// The same moment on the clock of `zone`. A date has none.
    fn on(&self, zone: &TimeZone) -> Option<DateTime> {
        match self.whole_day {
            true => Some(self.at),
            false => civil(self.instant()?, zone),
        }
    }
}

fn moment(value: &str, zone: Option<&String>) -> Option<Moment> {
    let value = value.trim();
    let local = value.strip_suffix(['Z', 'z']);
    let at: DateTime = local.unwrap_or(value).parse().ok()?;
    YEARS.contains(&at.year()).then(|| Moment {
        at,
        whole_day: !value.contains(['T', 't']),
        zone: match local {
            Some(_) => Some("UTC".into()),
            None => zone.cloned(),
        },
    })
}

/// What the zones of a file mean here: the name when it is known, else its own description.
type Zones = HashMap<String, Option<String>>;

fn moments(property: &Property, zones: &Zones) -> Vec<Moment> {
    let named = property.parameter("TZID");
    let named = named.and_then(|name| match zones.get(name) {
        Some(known) => known.clone(),
        None => TimeZone::get(name).is_ok().then(|| name.to_owned()),
    });
    let values = property.value.split(',');
    // An extra date can be a period, `start/end` or `start/length` (RFC 5545, section 3.8.5.2). It
    // gets the length of the event: one of its own is left out.
    let values = values.map(|value| value.split_once('/').map_or(value, |(start, _)| start));
    values
        .filter_map(|value| moment(value, named.as_ref()))
        .collect()
}

/// What a calendar file says.
#[derive(Clone, Debug, Default)]
pub struct Calendar {
    /// `REQUEST`, `CANCEL` and so on. A file that is not about an invitation has none.
    pub method: Option<String>,
    pub events: Vec<Event>,
}

pub fn parse(raw: &[u8]) -> Calendar {
    let mut calendar = Calendar::default();
    for part in read(raw) {
        if part.name != "VCALENDAR" {
            continue;
        }
        let method = part.value("METHOD").map(str::to_uppercase);
        calendar.method = calendar.method.or(method.and_then(filled));
        let zones = part.parts.iter().filter(|part| part.name == "VTIMEZONE");
        let zones: Zones = zones
            .filter_map(|part| {
                let name = part.value("TZID")?.trim().to_owned();
                let known = TimeZone::get(&name).is_ok().then(|| name.clone());
                Some((name, known.or_else(|| described(part))))
            })
            .collect();
        let events = part.parts.iter().filter(|part| part.name == "VEVENT");
        let mut changes = Vec::new();
        for event in events {
            match event.property("RECURRENCE-ID") {
                Some(date) => changes.push((date, event)),
                None => calendar.events.extend(whole(event, &zones)),
            }
        }
        let mut known = HashMap::new();
        for (place, event) in calendar.events.iter().enumerate() {
            if let Some(uid) = event.uid.clone() {
                known.entry(uid).or_insert(place);
            }
        }
        for (date, event) in changes {
            let _ = change(date, event, &zones, &mut calendar.events, &mut known);
        }
    }
    calendar
}

struct Time {
    start: Moment,
    end: Moment,
}

fn time(event: &Component, zones: &Zones) -> Option<Time> {
    let get = |name| moments(event.property(name)?, zones).into_iter().next();
    let start = get("DTSTART")?;
    let length = event.value("DURATION");
    let length = length.and_then(|length| length.trim().parse::<Span>().ok());
    let end = get("DTEND").filter(|end| end.whole_day == start.whole_day);
    let end = end.or_else(|| {
        let at = start.at.checked_add(length?).ok()?;
        Some(Moment {
            at,
            ..start.clone()
        })
    });
    let mut end = end.unwrap_or_else(|| start.clone());
    if start.whole_day && end.at <= start.at {
        end.at = start.at.checked_add(1.day()).ok()?;
    }
    if end.instant()? < start.instant()? {
        end = start.clone();
    }
    Some(Time { start, end })
}

fn status(event: &Component) -> Status {
    match event.value("STATUS").map(|status| status.trim()) {
        Some(status) if status.eq_ignore_ascii_case("CANCELLED") => Status::Cancelled,
        Some(status) if status.eq_ignore_ascii_case("TENTATIVE") => Status::Tentative,
        _ => Status::Confirmed,
    }
}

fn whole(event: &Component, zones: &Zones) -> Option<Event> {
    let Time { start, end } = time(event, zones)?;
    let here = zone(start.zone.as_deref());
    let list = |name: &str| {
        let lists = event.properties.iter().filter(|list| list.name == name);
        let dates = lists.flat_map(|list| moments(list, zones));
        // A date alone means the event of that day.
        let on = |date: Moment| match date.whole_day {
            true => Some(date.at.date().to_datetime(start.at.time())),
            false => date.on(&here),
        };
        dates.filter_map(on).collect::<Vec<_>>()
    };
    let rule = event.value("RRULE");
    let known = rule.is_none_or(|rule| Rule::parse(rule).is_some());
    let extra = list("RDATE");
    let repeats = known && (rule.is_some() || !extra.is_empty());
    let (start_ms, end_ms) = (start.instant()?, end.instant()?);
    let sequence = event.value("SEQUENCE");
    Some(Event {
        uid: event.value("UID").map(str::to_owned).and_then(filled),
        sequence: sequence.and_then(|n| n.trim().parse().ok()).unwrap_or(0),
        title: event.text("SUMMARY"),
        description: event.text("DESCRIPTION"),
        location: event.text("LOCATION"),
        start: start_ms,
        end: end_ms,
        all_day: start.whole_day,
        status: status(event),
        organizer: event.property("ORGANIZER").and_then(Property::address),
        attendees: event
            .properties
            .iter()
            .filter(|property| property.name == "ATTENDEE")
            .filter_map(Property::address)
            .collect(),
        series: repeats.then(|| Series {
            start: Some(start.at),
            length: length(&start, &end, end_ms - start_ms),
            all_day: start.whole_day,
            zone: start.zone.clone(),
            rule: rule.map(str::to_owned),
            extra,
            excluded: list("EXDATE"),
            changed: Vec::new(),
            remind_before: None,
        }),
        one_date: false,
        first_only: !known,
    })
}

/// Days for whole days, else milliseconds.
fn length(start: &Moment, end: &Moment, milliseconds: i64) -> i64 {
    match start.whole_day {
        true => end.at.date().duration_since(start.at.date()).as_hours() / 24,
        false => milliseconds,
    }
}

/// One date of an event that repeats: a part of that event when the file has it, else an event
/// of its own.
fn change(
    date: &Property,
    event: &Component,
    zones: &Zones,
    events: &mut Vec<Event>,
    places: &mut HashMap<String, usize>,
) -> Option<()> {
    let date = moments(date, zones).into_iter().next()?;
    let alone = whole(event, zones)?;
    let place = alone.uid.as_ref().and_then(|uid| places.get(uid));
    if let Some(known) = place.and_then(|place| events.get_mut(*place)) {
        if let Some(series) = &mut known.series {
            let change = as_change(&alone, &date, series.zone.as_deref())?;
            series.set(change);
        }
        return Some(());
    }
    let zone = date.zone.clone();
    let change = as_change(&alone, &date, zone.as_deref())?;
    if let Some(uid) = alone.uid.clone() {
        places.insert(uid, events.len());
    }
    events.push(Event {
        series: Some(Series {
            all_day: date.whole_day,
            zone,
            changed: vec![change],
            ..Series::default()
        }),
        one_date: true,
        ..alone
    });
    Some(())
}

fn as_change(event: &Event, date: &Moment, zone_name: Option<&str>) -> Option<Change> {
    let zone = zone(zone_name);
    Some(Change {
        at: date.on(&zone)?,
        sequence: event.sequence,
        title: event.title.clone(),
        description: event.description.clone(),
        location: event.location.clone(),
        start: civil(event.start, &zone)?,
        end: civil(event.end, &zone)?,
        all_day: event.all_day,
        cancelled: event.status == Status::Cancelled,
        answer: None,
    })
}

/// An answer to an invitation.
pub struct Reply<'a> {
    pub uid: &'a str,
    pub sequence: i64,
    pub title: &'a str,
    pub start: i64,
    pub end: i64,
    pub all_day: bool,
    /// The date it is about, when it is not about all of them.
    pub date: Option<(DateTime, &'a Series)>,
    pub organizer: &'a Address,
    pub me: &'a Address,
    pub answer: Rsvp,
    pub now: i64,
}

impl Reply<'_> {
    pub fn write(&self) -> String {
        let answer = match self.answer {
            Rsvp::Accepted => "ACCEPTED",
            Rsvp::Tentative => "TENTATIVE",
            Rsvp::Declined => "DECLINED",
        };
        let date = self.date.map(|(date, series)| {
            let at = match series.all_day {
                true => day(date.date()),
                false => utc(instant(date, &zone(series.zone.as_deref())).unwrap_or(self.start)),
            };
            format!("RECURRENCE-ID{at}")
        });
        let at = |at| match self.all_day {
            true => day(civil(at, &TimeZone::system()).unwrap_or_default().date()),
            false => utc(at),
        };
        let lines = [
            "BEGIN:VCALENDAR".into(),
            "VERSION:2.0".into(),
            "PRODID:-//Nuvora//Calendar//EN".into(),
            "METHOD:REPLY".into(),
            "BEGIN:VEVENT".into(),
            format!("UID:{}", self.uid),
            format!("SEQUENCE:{}", self.sequence),
            format!("DTSTAMP{}", utc(self.now)),
            format!("DTSTART{}", at(self.start)),
            format!("DTEND{}", at(self.end)),
            format!("SUMMARY:{}", escape(self.title)),
            format!("ORGANIZER{}", person(self.organizer)),
            format!("ATTENDEE;PARTSTAT={answer}{}", person(self.me)),
            "END:VEVENT".into(),
            "END:VCALENDAR".into(),
        ];
        let mut file = String::new();
        for line in lines[..7].iter().chain(&date).chain(&lines[7..]) {
            fold(&mut file, line);
        }
        file
    }
}

/// An event of one date, as a file for a calendar.
pub struct NewEvent<'a> {
    pub uid: &'a str,
    pub title: &'a str,
    pub description: Option<&'a str>,
    pub location: Option<&'a str>,
    pub start: i64,
    pub end: i64,
    pub all_day: bool,
    /// In minutes.
    pub remind_before: Option<i64>,
    pub now: i64,
}

impl NewEvent<'_> {
    pub fn write(&self) -> String {
        let at = |at| match self.all_day {
            true => day(civil(at, &TimeZone::system()).unwrap_or_default().date()),
            false => utc(at),
        };
        let mut lines = vec![
            "BEGIN:VCALENDAR".into(),
            "VERSION:2.0".into(),
            "PRODID:-//Nuvora//Calendar//EN".into(),
            "BEGIN:VEVENT".into(),
            format!("UID:{}", self.uid),
            format!("DTSTAMP{}", utc(self.now)),
            format!("DTSTART{}", at(self.start)),
            format!("DTEND{}", at(self.end)),
            format!("SUMMARY:{}", escape(self.title)),
        ];
        let more = [
            ("DESCRIPTION", self.description),
            ("LOCATION", self.location),
        ];
        let more = more
            .into_iter()
            .filter_map(|(name, text)| Some((name, text?)));
        lines.extend(more.map(|(name, text)| format!("{name}:{}", escape(text))));
        if let Some(minutes) = self.remind_before {
            lines.extend([
                "BEGIN:VALARM".into(),
                "ACTION:DISPLAY".into(),
                format!("DESCRIPTION:{}", escape(self.title)),
                format!("TRIGGER:-PT{minutes}M"),
                "END:VALARM".into(),
            ]);
        }
        lines.extend(["END:VEVENT".into(), "END:VCALENDAR".into()]);
        let mut file = String::new();
        for line in &lines {
            fold(&mut file, line);
        }
        file
    }
}

fn utc(at: i64) -> String {
    let at = civil(at, &TimeZone::UTC).unwrap_or_default();
    format!(":{}", at.strftime("%Y%m%dT%H%M%SZ"))
}

fn day(date: Date) -> String {
    format!(";VALUE=DATE:{}", date.strftime("%Y%m%d"))
}

fn person(person: &Address) -> String {
    let mut text = String::new();
    // Nothing can stand for a quote inside a quoted name.
    let name = person.name.as_deref().unwrap_or_default();
    let name = name.replace(|c: char| c.is_control() || c == '"', " ");
    if !name.trim().is_empty() {
        let _ = write!(text, ";CN=\"{}\"", name.trim());
    }
    let _ = write!(text, ":mailto:{}", person.address);
    text
}
