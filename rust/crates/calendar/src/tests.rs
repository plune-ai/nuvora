use super::*;
use jiff::{Timestamp, civil::date};

fn file(method: &str, body: &str) -> Calendar {
    let file = format!("BEGIN:VCALENDAR\nVERSION:2.0\nMETHOD:{method}\n{body}\nEND:VCALENDAR");
    parse(file.replace('\n', "\r\n").as_bytes())
}

fn event(body: &str) -> Event {
    let body = format!("BEGIN:VEVENT\nUID:one\n{body}\nEND:VEVENT");
    file("REQUEST", &body).events.remove(0)
}

fn at(text: &str) -> i64 {
    text.parse::<Timestamp>().unwrap().as_millisecond()
}

fn utc(at: i64) -> String {
    let at = Timestamp::from_millisecond(at).unwrap();
    at.strftime("%m-%d %H:%M").to_string()
}

fn starts(series: &Series, from: &str, to: &str) -> Vec<String> {
    let dates = series.between(at(from), at(to));
    dates.iter().map(|date| utc(date.start)).collect()
}

/// Outlook names its zones in its own way and describes them.
const OUTLOOK: &str = "BEGIN:VTIMEZONE\nTZID:FLE Standard Time\n\
    BEGIN:STANDARD\nDTSTART:16010101T040000\nTZOFFSETFROM:+0300\nTZOFFSETTO:+0200\n\
    RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10\nEND:STANDARD\n\
    BEGIN:DAYLIGHT\nDTSTART:16010101T030000\nTZOFFSETFROM:+0200\nTZOFFSETTO:+0300\n\
    RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3\nEND:DAYLIGHT\nEND:VTIMEZONE\n";

#[test]
fn an_extra_date_can_be_a_period() {
    let event = event(
        "DTSTART:20261224T090000Z\nDTEND:20261224T100000Z\n\
         RDATE;VALUE=PERIOD:20261226T090000Z/PT1H,20261228T080000Z/20261228T090000Z\n\
         RDATE:20261230T090000Z\nEXDATE:20261224T090000Z",
    );
    let series = event.series.unwrap();
    assert_eq!(
        starts(&series, "2026-12-01T00:00:00Z", "2027-01-31T00:00:00Z"),
        ["12-26 09:00", "12-28 08:00", "12-30 09:00"]
    );
}

#[test]
fn an_invitation_is_read_with_its_people() {
    let calendar = file(
        "REQUEST",
        "BEGIN:VEVENT\nUID:abc@example.test\nSEQUENCE:2\nSUMMARY:Plan\\, part 1\n\
         DESCRIPTION:First line\\nsecond \n line\nLOCATION:Room 1\n\
         DTSTART:20261224T090000Z\nDTEND:20261224T100000Z\nSTATUS:TENTATIVE\n\
         ORGANIZER;CN=\"Doe; Ann: boss\":MAILTO:ann@example.test\n\
         ATTENDEE;PARTSTAT=NEEDS-ACTION;CN=Bob:mailto:bob@example.test\n\
         ATTENDEE:mailto:not an address\n\
         BEGIN:VALARM\nDESCRIPTION:Reminder\nTRIGGER:-PT15M\nEND:VALARM\nEND:VEVENT",
    );
    assert_eq!(calendar.method.as_deref(), Some("REQUEST"));
    let [event] = &calendar.events[..] else {
        panic!("{calendar:?}");
    };
    assert_eq!(event.uid.as_deref(), Some("abc@example.test"));
    assert_eq!(event.sequence, 2);
    assert_eq!(event.title.as_deref(), Some("Plan, part 1"));
    assert_eq!(
        event.description.as_deref(),
        Some("First line\nsecond line")
    );
    assert_eq!(event.location.as_deref(), Some("Room 1"));
    assert_eq!(event.status, Status::Tentative);
    assert_eq!(
        (event.start, event.end),
        (at("2026-12-24T09:00Z"), at("2026-12-24T10:00Z"))
    );
    let organizer = event.organizer.as_ref().unwrap();
    assert_eq!(organizer.name.as_deref(), Some("Doe; Ann: boss"));
    assert_eq!(organizer.address, "ann@example.test");
    assert_eq!(event.attendees.len(), 1);
    assert!(event.series.is_none() && !event.first_only);
}

#[test]
fn a_time_is_on_the_clock_that_the_file_names() {
    let start = |time: &str| event(time).start;
    assert_eq!(
        start("DTSTART;TZID=Europe/Kyiv:20260701T090000"),
        at("2026-07-01T06:00Z")
    );
    assert_eq!(
        start("DTSTART;TZID=\"Europe/Kyiv\":20261201T090000"),
        at("2026-12-01T07:00Z")
    );
    // Skipped by the clocks in March, there twice in October.
    assert_eq!(
        start("DTSTART;TZID=Europe/Kyiv:20260329T033000"),
        at("2026-03-29T01:30Z")
    );
    assert_eq!(
        start("DTSTART;TZID=Europe/Kyiv:20261025T033000"),
        at("2026-10-25T00:30Z")
    );
    let here = |text: DateTime| instant(text, &TimeZone::system()).unwrap();
    let nine = date(2026, 7, 1).at(9, 0, 0, 0);
    assert_eq!(start("DTSTART:20260701T090000"), here(nine));
    assert_eq!(
        start("DTSTART;TZID=Nowhere/Known:20260701T090000"),
        here(nine)
    );

    for (day, expected) in [("20260701", "07-01 06:00"), ("20261201", "12-01 07:00")] {
        let body = format!(
            "{OUTLOOK}BEGIN:VEVENT\nDTSTART;TZID=FLE Standard Time:{day}T090000\nEND:VEVENT"
        );
        assert_eq!(utc(file("REQUEST", &body).events[0].start), expected);
    }
    // The same without rules: the change of one year is all there is.
    let once = OUTLOOK
        .replace("RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10\n", "")
        .replace("RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3\n", "")
        .replace("16010101T04", "20261025T04")
        .replace("16010101T03", "20260329T03");
    let body =
        format!("{once}BEGIN:VEVENT\nDTSTART;TZID=FLE Standard Time:20270701T090000\nEND:VEVENT");
    assert_eq!(utc(file("REQUEST", &body).events[0].start), "07-01 06:00");
}

#[test]
fn a_person_can_have_the_address_in_a_parameter() {
    let event = event(
        "DTSTART:20261224T090000Z\n\
         ORGANIZER;CN=Ann;EMAIL=ann@example.test:urn:uuid:1\n\
         ATTENDEE;CN=Bob;EMAIL=bob@example.test:urn:uuid:2\n\
         ATTENDEE;EMAIL=other@example.test:mailto:cy@example.test\n\
         ATTENDEE;EMAIL=\"a b@example.test\":urn:uuid:3",
    );
    assert_eq!(event.organizer.unwrap().address, "ann@example.test");
    let people: Vec<_> = event.attendees.iter().map(|one| &*one.address).collect();
    assert_eq!(people, ["bob@example.test", "cy@example.test"]);
    assert_eq!(event.attendees[0].name.as_deref(), Some("Bob"));
}

#[test]
fn whole_days_end_at_the_midnight_after_them() {
    let midnight = |day| instant(date(2026, 12, day).at(0, 0, 0, 0), &TimeZone::system()).unwrap();
    for (time, last) in [
        ("DTSTART;VALUE=DATE:20261224\nDTEND;VALUE=DATE:20261227", 27),
        ("DTSTART;VALUE=DATE:20261224", 25),
        ("DTSTART;VALUE=DATE:20261224\nDTEND;VALUE=DATE:20261224", 25),
        ("DTSTART;VALUE=DATE:20261224\nDURATION:P2D", 26),
    ] {
        let event = event(time);
        assert!(event.all_day);
        assert_eq!(
            (event.start, event.end),
            (midnight(24), midnight(last)),
            "{time}"
        );
    }
    let length = |end: &str| {
        let event = event(&format!("DTSTART:20261224T090000Z{end}"));
        event.end - event.start
    };
    assert_eq!(length("\nDURATION:PT1H30M"), 90 * 60_000);
    assert_eq!(length(""), 0);
    assert_eq!(length("\nDTEND:20261224T080000Z"), 0);
}

#[test]
fn a_meeting_stays_at_nine_when_the_clocks_change() {
    let series = event(
        "DTSTART;TZID=Europe/Kyiv:20261012T090000\nDTEND;TZID=Europe/Kyiv:20261012T100000\n\
         RRULE:FREQ=WEEKLY;UNTIL=20261109T070000Z\n\
         EXDATE;TZID=Europe/Kyiv:20261019T090000",
    )
    .series
    .unwrap();
    let all = ["10-12 06:00", "10-26 07:00", "11-02 07:00", "11-09 07:00"];
    assert_eq!(
        starts(&series, "2026-10-01T00:00Z", "2027-01-01T00:00Z"),
        all
    );
    // A window in the middle finds a date that has started before it.
    assert_eq!(
        starts(&series, "2026-10-26T07:30Z", "2026-11-02T07:00Z"),
        all[1..2]
    );
    assert_eq!(series.describe().as_deref(), Some("Every week"));
    assert_eq!(Series::read(&series.write()), Some(series.clone()));
    let next = |now, before| series.next_after(at(now), before);
    assert_eq!(next("2026-10-12T05:00Z", 0), Some(at("2026-10-12T06:00Z")));
    assert_eq!(
        next("2026-10-12T05:00Z", 3_600_000),
        Some(at("2026-10-26T07:00Z"))
    );
    assert_eq!(next("2026-11-09T07:00Z", 0), None);
    let leap = event("DTSTART:20240229T000000Z\nRRULE:FREQ=YEARLY")
        .series
        .unwrap();
    assert_eq!(
        leap.next_after(at("2024-03-01T00:00Z"), 0),
        Some(at("2028-02-29T00:00Z"))
    );
}

#[test]
fn whole_days_repeat_on_the_calendar_and_not_every_24_hours() {
    let series = event(
        "DTSTART;VALUE=DATE:20260328\nRRULE:FREQ=DAILY;UNTIL=20260331\nEXDATE;VALUE=DATE:20260330",
    )
    .series
    .unwrap();
    let here = TimeZone::system();
    let midnight = |day| instant(date(2026, 3, day).at(0, 0, 0, 0), &here).unwrap();
    let dates = series.between(midnight(1), midnight(31) + 5 * DAY);
    let dates: Vec<_> = dates.iter().map(|date| (date.start, date.end)).collect();
    let last = instant(date(2026, 4, 1).at(0, 0, 0, 0), &here).unwrap();
    assert_eq!(
        dates,
        [
            (midnight(28), midnight(29)),
            (midnight(29), midnight(30)),
            (midnight(31), last)
        ]
    );
}

const WEEKLY: &str = "BEGIN:VEVENT\nUID:w\nSUMMARY:Weekly\nDTSTART;TZID=Europe/Kyiv:20261201T090000\n\
    DTEND;TZID=Europe/Kyiv:20261201T100000\nRRULE:FREQ=WEEKLY;COUNT=3\nEND:VEVENT\n";

fn moved(sequence: i64, hour: i64) -> String {
    format!(
        "BEGIN:VEVENT\nUID:w\nSEQUENCE:{sequence}\nSUMMARY:Moved\nRECURRENCE-ID:20261208T070000Z\n\
         DTSTART:20261209T{hour:02}0000Z\nDTEND:20261209T{:02}0000Z\nEND:VEVENT",
        hour + 1
    )
}

#[test]
fn one_date_can_change_with_the_series_or_after_it() {
    let (from, to) = ("2026-12-01T00:00Z", "2027-01-01T00:00Z");
    let all = ["12-01 07:00", "12-09 12:00", "12-15 07:00"];
    let calendar = file("REQUEST", &format!("{}\n{WEEKLY}", moved(1, 12)));
    let [event] = &calendar.events[..] else {
        panic!("{calendar:?}");
    };
    assert!(!event.one_date);
    let mut series = event.series.clone().unwrap();
    assert_eq!(starts(&series, from, to), all);
    let title = |series: &Series| {
        let dates = series.between(at(from), at(to));
        dates[1].change.unwrap().title.clone().unwrap()
    };
    assert_eq!(title(&series), "Moved");

    // Alone, it waits for the series, and an answer to it survives a newer version.
    let alone = file("REQUEST", &moved(1, 12)).events.remove(0);
    assert!(alone.one_date);
    let mut known = alone.series.unwrap();
    assert_eq!(starts(&known, from, to), all[1..2]);
    assert_eq!(known.describe(), None);
    let change = known.change_at(at("2026-12-09T12:00Z")).unwrap();
    change.answer = Some(Rsvp::Accepted);
    let mut whole = file("REQUEST", WEEKLY).events.remove(0).series.unwrap();
    whole.replaces(&known);
    assert_eq!(starts(&whole, from, to), all);
    let update = file("REQUEST", &moved(2, 14))
        .events
        .remove(0)
        .series
        .unwrap();
    whole.take(&update);
    whole.take(
        &file("REQUEST", &moved(1, 12)).events[0]
            .series
            .clone()
            .unwrap(),
    );
    assert_eq!(starts(&whole, from, to)[1], "12-09 14:00");
    assert_eq!(whole.changed.len(), 1);
    assert_eq!(whole.changed[0].answer, Some(Rsvp::Accepted));

    // The series itself moved: the old change means nothing any more.
    let later = WEEKLY.replace("T09", "T11").replace("T10", "T12");
    series = file("REQUEST", &later).events.remove(0).series.unwrap();
    series.replaces(&whole);
    assert_eq!(
        starts(&series, from, to),
        ["12-01 09:00", "12-08 09:00", "12-15 09:00"]
    );
}

#[test]
fn a_rule_that_is_not_known_leaves_the_first_date() {
    let event = event("DTSTART:20261224T090000Z\nRRULE:FREQ=HOURLY");
    assert!(event.first_only && event.series.is_none());
}

#[test]
fn an_answer_is_read_again_with_the_same_meeting() {
    let organizer = Address {
        name: Some("Ann \"Boss\"\r\nX:1, Олена Коваль з дуже довгим ім'ям і прізвищем".into()),
        address: "ann@example.test".into(),
    };
    let me = Address {
        name: None,
        address: "bob@example.test".into(),
    };
    let series = file("REQUEST", WEEKLY).events.remove(0).series.unwrap();
    let mut reply = Reply {
        uid: "w",
        sequence: 3,
        title: "Plan; a\nBEGIN:VEVENT",
        start: at("2026-12-08T07:00Z"),
        end: at("2026-12-08T08:00Z"),
        all_day: false,
        date: Some((date(2026, 12, 8).at(9, 0, 0, 0), &series)),
        organizer: &organizer,
        me: &me,
        answer: Rsvp::Tentative,
        now: at("2026-12-01T00:00Z"),
    };
    let text = reply.write();
    assert!(text.split("\r\n").all(|line| line.len() <= 75), "{text}");
    assert!(!text.replace("\r\n", "").contains(['\r', '\n']));
    assert!(text.contains("METHOD:REPLY\r\n") && text.contains("PARTSTAT=TENTATIVE"));
    assert!(text.contains("RECURRENCE-ID:20261208T070000Z\r\n"));
    let read = parse(text.as_bytes());
    let [event] = &read.events[..] else {
        panic!("{text}");
    };
    assert_eq!((event.uid.as_deref(), event.sequence), (Some("w"), 3));
    assert_eq!(event.title.as_deref(), Some("Plan; a\nBEGIN:VEVENT"));
    assert_eq!((event.start, event.end), (reply.start, reply.end));
    assert_eq!(event.attendees, std::slice::from_ref(&me));
    let name = event.organizer.as_ref().unwrap().name.clone().unwrap();
    assert!(
        name.starts_with("Ann  Boss") && name.ends_with("прізвищем"),
        "{name}"
    );

    let here = TimeZone::system();
    reply.date = None;
    reply.all_day = true;
    reply.start = instant(date(2026, 12, 8).at(0, 0, 0, 0), &here).unwrap();
    reply.end = instant(date(2026, 12, 9).at(0, 0, 0, 0), &here).unwrap();
    let text = reply.write();
    assert!(text.contains("DTSTART;VALUE=DATE:20261208\r\nDTEND;VALUE=DATE:20261209\r\n"));
}

#[test]
fn damaged_and_hostile_files_do_no_harm() {
    for text in [
        "",
        "BEGIN:VCALENDAR",
        "BEGIN:VCALENDAR\nBEGIN:VEVENT\nEND:VCALENDAR",
        "BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART:20261301T000000\nEND:VEVENT\nEND:VCALENDAR",
        "BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART:00010101T000000\nEND:VEVENT\nEND:VCALENDAR",
        "BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:x\nEND:VEVENT\nEND:VCALENDAR",
        "\u{feff}END:VCALENDAR\n:\n;=\n=:",
    ] {
        assert!(parse(text.as_bytes()).events.is_empty(), "{text}");
    }
    parse("BEGIN:VCALENDAR\n".repeat(200_000).as_bytes());
    let long = event("DTSTART:19000101T000000Z\nRRULE:FREQ=DAILY")
        .series
        .unwrap();
    assert_eq!(
        starts(&long, "2199-12-31T00:00Z", "2200-01-01T00:00Z").len(),
        1
    );
}

/// Nothing may panic, whatever the bytes are.
#[test]
fn a_file_with_wrong_bytes_does_no_harm() {
    let moved = moved(1, 12);
    let whole = format!(
        "BEGIN:VCALENDAR\nMETHOD:REQUEST\n{OUTLOOK}{WEEKLY}\n{moved}\nBEGIN:VEVENT\nUID:z\n\
         DTSTART;TZID=FLE Standard Time:20261224T090000\nDURATION:P1DT2H\n\
         RRULE:FREQ=MONTHLY;INTERVAL=2;BYDAY=-1FR,2MO;BYSETPOS=-1;COUNT=9;UNTIL=20290101T000000Z\n\
         RDATE;VALUE=PERIOD:20261226T090000Z/PT1H\nEXDATE:20261224\n\
         ORGANIZER;CN=\"Ann\":mailto:ann@example.test\nEND:VEVENT\nEND:VCALENDAR"
    );
    let good = b"0123456789-+;:=,/TZPDWHM\"\n\\ \xff\xd0";
    let mut state = 0x2545_F491_4F6C_DD1D_u64;
    let mut read = 0;
    for _ in 0..3000 {
        let mut bytes = whole.clone().into_bytes();
        for _ in 0..4 {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            let place = state as usize % bytes.len();
            // Letters that mean something here get deeper than any byte.
            bytes[place] = good[(state >> 32) as usize % good.len()];
        }
        for event in parse(&bytes).events {
            let Some(mut series) = event.series else {
                continue;
            };
            read += 1;
            let known = Series::read(&series.write()).unwrap();
            assert_eq!(known, series);
            series.replaces(&known);
            series.between(at("2026-12-01T00:00Z"), at("2027-03-01T00:00Z"));
            series.next_after(at("2026-12-01T00:00Z"), 0);
            series.describe();
        }
    }
    assert!(read > 1000, "{read}");
}

/// One letter can carry such a file. Each of these took from several seconds to minutes.
#[test]
fn a_file_cannot_keep_the_computer_busy() {
    let day = |n: i32| {
        let day = date(1950, 1, 1).checked_add(n.days()).unwrap();
        day.strftime("%Y%m%dT090000").to_string()
    };
    let start = std::time::Instant::now();
    let daily = "BEGIN:VEVENT\nUID:w\nDTSTART:19500101T090000\nRRULE:FREQ=DAILY\n";
    let excluded: String = (0..20_000)
        .map(|n| format!("EXDATE:{}\n", day(n)))
        .collect();
    // The last date comes first, so each one has to go in front of the others.
    let changed = (0..20_000).rev().map(|n| {
        let day = day(n);
        format!("BEGIN:VEVENT\nUID:w\nRECURRENCE-ID:{day}\nDTSTART:{day}\nEND:VEVENT\n")
    });
    let changed: String = changed.collect();
    let single = changed.replace("UID:w", "UID:");
    let single: String = (single.split("UID:").enumerate())
        .map(|(n, part)| format!("{part}UID:{n}"))
        .collect();
    let calendar = file(
        "REQUEST",
        &format!("{daily}{excluded}END:VEVENT\n{changed}{single}"),
    );
    assert_eq!(calendar.events.len(), 20_001);
    let series = calendar.events[0].series.clone().unwrap();
    assert_eq!(series.changed.len(), MOST_CHANGES);
    series.clone().replaces(&series);
    series.between(at("2026-12-01T00:00Z"), at("2026-12-09T00:00Z"));
    assert!(start.elapsed().as_secs() < 30, "{:?}", start.elapsed());
}

#[test]
fn a_reminder_says_when() {
    let here = TimeZone::system();
    let at = |day, hour| instant(date(2026, 12, day).at(hour, 5, 0, 0), &here).unwrap();
    assert_eq!(
        reminder("Plan", at(22, 9), false, at(22, 8)),
        "Plan — 09:05"
    );
    assert_eq!(
        reminder("Plan", at(23, 9), false, at(22, 8)),
        "Plan — 23 Dec, 09:05"
    );
    assert_eq!(
        reminder("Plan", at(22, 0), true, at(22, 8)),
        "Plan — all day today"
    );
    assert_eq!(
        reminder("Plan", at(23, 0), true, at(22, 8)),
        "Plan — 23 Dec"
    );
}

#[test]
fn a_zone_that_gave_up_summer_time_has_none() {
    let zone = "BEGIN:VTIMEZONE\nTZID:/example.test/Moscow\n\
        BEGIN:DAYLIGHT\nDTSTART:19930328T020000\nTZOFFSETFROM:+0300\nTZOFFSETTO:+0400\n\
        RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3;UNTIL=20100327T230000Z\nEND:DAYLIGHT\n\
        BEGIN:STANDARD\nDTSTART:20141026T020000\nTZOFFSETFROM:+0400\nTZOFFSETTO:+0300\n\
        END:STANDARD\nEND:VTIMEZONE\n";
    let event =
        "BEGIN:VEVENT\nUID:a\nDTSTART;TZID=/example.test/Moscow:20260701T120000\nEND:VEVENT";
    let calendar = file("PUBLISH", &format!("{zone}{event}"));
    assert_eq!(utc(calendar.events[0].start), "07-01 09:00");
}
