//! Which days a repeating event falls on: the part of RFC 5545 `RRULE` that calendars write.

use jiff::{
    Span, ToSpan,
    civil::{Date, DateTime, Weekday},
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Every {
    Day,
    Week,
    Month,
    Year,
}

#[derive(Clone, Debug)]
pub(crate) struct Rule {
    every: Every,
    interval: i32,
    count: Option<usize>,
    /// The value as it is written: what it means depends on the zone of the event.
    pub until: Option<String>,
    /// `2MO` is the second Monday, `-1FR` the last Friday, and 0 means each.
    days: Vec<(i8, Weekday)>,
    month_days: Vec<i8>,
    months: Vec<i8>,
    positions: Vec<i32>,
    week_start: Weekday,
}

fn weekday(name: &str) -> Option<Weekday> {
    Some(match name {
        "MO" => Weekday::Monday,
        "TU" => Weekday::Tuesday,
        "WE" => Weekday::Wednesday,
        "TH" => Weekday::Thursday,
        "FR" => Weekday::Friday,
        "SA" => Weekday::Saturday,
        "SU" => Weekday::Sunday,
        _ => return None,
    })
}

fn list<T>(value: &str, read: impl Fn(&str) -> Option<T>) -> Option<Vec<T>> {
    value.split(',').map(|part| read(part.trim())).collect()
}

/// `count` from the start of the month, or from its end when negative.
fn within<T: std::str::FromStr + Into<i64> + Copy>(text: &str, most: i64) -> Option<T> {
    let number: T = text.parse().ok()?;
    let size = number.into().abs();
    (1..=most).contains(&size).then_some(number)
}

impl Rule {
    /// `None` when the rule has a part that is not known here. Leaving that part out would show
    /// days that nobody has planned.
    pub fn parse(text: &str) -> Option<Self> {
        let text = text.trim().to_uppercase();
        let mut every = None;
        let mut rule = Self {
            every: Every::Day,
            interval: 1,
            count: None,
            until: None,
            days: Vec::new(),
            month_days: Vec::new(),
            months: Vec::new(),
            positions: Vec::new(),
            week_start: Weekday::Monday,
        };
        for part in text.split(';').filter(|part| !part.is_empty()) {
            let (name, value) = part.split_once('=')?;
            match name.trim() {
                "FREQ" => {
                    every = Some(match value {
                        "DAILY" => Every::Day,
                        "WEEKLY" => Every::Week,
                        "MONTHLY" => Every::Month,
                        "YEARLY" => Every::Year,
                        _ => return None,
                    });
                }
                "INTERVAL" => {
                    rule.interval = value.parse().ok().filter(|n| (1..=1000).contains(n))?;
                }
                "COUNT" => rule.count = Some(value.parse().ok().filter(|n| *n > 0)?),
                "UNTIL" => rule.until = Some(value.to_owned()),
                "WKST" => rule.week_start = weekday(value)?,
                "BYDAY" => {
                    rule.days = list(value, |day| {
                        let (nth, name) = day.split_at_checked(day.len().checked_sub(2)?)?;
                        let nth = match nth {
                            "" => 0,
                            nth => within(nth, 5)?,
                        };
                        Some((nth, weekday(name)?))
                    })?;
                }
                "BYMONTHDAY" => rule.month_days = list(value, |day| within(day, 31))?,
                "BYMONTH" => {
                    rule.months = list(value, |month| within(month, 12).filter(|m| *m > 0))?;
                }
                "BYSETPOS" => rule.positions = list(value, |nth| within(nth, 366))?,
                _ => return None,
            }
        }
        rule.every = every?;
        let counted = rule.days.iter().any(|(nth, _)| *nth != 0);
        let unclear = match rule.every {
            Every::Day | Every::Week => counted,
            Every::Month => false,
            // Then a counted day is counted from the start of the year.
            Every::Year => {
                !rule.days.is_empty() && rule.months.is_empty() && rule.month_days.is_empty()
            }
        };
        (!unclear).then_some(rule)
    }

    /// All starts up to `last`, the first one included. `until` is the end the rule gives itself.
    pub fn starts(
        &self,
        first: DateTime,
        until: Option<DateTime>,
        last: DateTime,
    ) -> Vec<DateTime> {
        let last = until.map_or(last, |until| until.min(last));
        let most = self.count.unwrap_or(usize::MAX);
        let mut starts = Vec::new();
        if first <= last {
            starts.push(first);
        }
        for step in 0_i32.. {
            let period = step
                .checked_mul(self.interval)
                .and_then(|steps| self.period(first.date(), steps));
            let Some((begin, mut days)) = period.filter(|(begin, _)| *begin <= last.date()) else {
                break;
            };
            debug_assert!(days.is_sorted(), "{begin}");
            if !self.positions.is_empty() {
                days = self.at_positions(&days);
            }
            for day in days {
                let start = day.to_datetime(first.time());
                if start > last || starts.len() >= most {
                    return starts;
                }
                if start > first {
                    starts.push(start);
                }
            }
        }
        starts
    }

    /// The first day of a period and the days of the rule in it.
    fn period(&self, first: Date, steps: i32) -> Option<(Date, Vec<Date>)> {
        let after = |date: Date, span: Span| date.checked_add(span).ok();
        match self.every {
            Every::Day => {
                let day = after(first, steps.days())?;
                let fits = self.in_month(day) && self.on_month_day(day) && self.on_weekday(day);
                Some((day, fits.then_some(day).into_iter().collect()))
            }
            Every::Week => {
                let into = first.weekday().since(self.week_start);
                let begin = after(first, (-into).days())?;
                let begin = after(begin, steps.checked_mul(7)?.days())?;
                let week = (0..7).filter_map(|day| after(begin, day.days()));
                let fits = |day: &Date| {
                    self.in_month(*day)
                        && self.on_month_day(*day)
                        && match self.days.is_empty() {
                            true => day.weekday() == first.weekday(),
                            false => self.on_weekday(*day),
                        }
                };
                Some((begin, week.filter(fits).collect()))
            }
            Every::Month => {
                let month = after(first.first_of_month(), steps.months())?;
                let days = match self.in_month(month) {
                    true => self.of_month(month, first.day()),
                    false => Vec::new(),
                };
                Some((month, days))
            }
            Every::Year => {
                let year = after(first.first_of_year(), steps.years())?;
                let months = (0..12).filter_map(|month| after(year, month.months()));
                let whole = self.months.is_empty() && !self.month_days.is_empty();
                let fits = |month: &Date| match self.months.is_empty() {
                    true => whole || month.month() == first.month(),
                    false => self.in_month(*month),
                };
                let days = months.filter(fits);
                let days = days.flat_map(|month| self.of_month(month, first.day()));
                Some((year, days.collect()))
            }
        }
    }

    fn of_month(&self, month: Date, day_of_first: i8) -> Vec<Date> {
        let days = (0..month.days_in_month()).filter_map(|day| {
            let day = month.checked_add(i32::from(day).days());
            day.ok()
        });
        let any = self.days.is_empty() && self.month_days.is_empty();
        days.filter(|day| match any {
            true => day.day() == day_of_first,
            false => self.on_month_day(*day) && self.on_weekday(*day),
        })
        .collect()
    }

    fn in_month(&self, day: Date) -> bool {
        self.months.is_empty() || self.months.contains(&day.month())
    }

    fn on_month_day(&self, day: Date) -> bool {
        let from_end = day.day() - day.days_in_month() - 1;
        self.month_days.is_empty()
            || self.month_days.contains(&day.day())
            || self.month_days.contains(&from_end)
    }

    fn on_weekday(&self, day: Date) -> bool {
        let nth = (day.day() - 1) / 7 + 1;
        let from_end = -((day.days_in_month() - day.day()) / 7 + 1);
        self.days.is_empty()
            || self.days.iter().any(|(wanted, weekday)| {
                *weekday == day.weekday() && [0, nth, from_end].contains(wanted)
            })
    }

    fn at_positions(&self, days: &[Date]) -> Vec<Date> {
        let mut chosen: Vec<_> = self
            .positions
            .iter()
            .filter_map(|position| {
                let index = match usize::try_from(*position) {
                    Ok(position) => position.checked_sub(1),
                    Err(_) => days.len().checked_sub(position.unsigned_abs() as usize),
                };
                days.get(index?).copied()
            })
            .collect();
        chosen.sort_unstable();
        chosen.dedup();
        chosen
    }

    /// The month, the week (5 is the last) and the day, when the rule is one such day a year.
    pub fn yearly(&self) -> Option<(i8, i8, Weekday)> {
        let ([month], [(week, weekday)]) = (&self.months[..], &self.days[..]) else {
            return None;
        };
        let week = match week {
            -1 => 5,
            1..=4 => *week,
            _ => return None,
        };
        let plain = self.every == Every::Year && self.month_days.is_empty();
        plain.then_some((*month, week, *weekday))
    }

    /// How often, in words.
    pub fn describe(&self) -> String {
        let unit = match self.every {
            Every::Day => "day",
            Every::Week => "week",
            Every::Month => "month",
            Every::Year => "year",
        };
        match self.interval {
            1 => format!("Every {unit}"),
            many => format!("Every {many} {unit}s"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jiff::civil::date;

    /// The days of a rule, as RFC 5545 lists them in section 3.8.5.3 for the same start.
    fn days(rule: &str, start: Date, last: Date) -> Vec<String> {
        let rule = Rule::parse(rule).unwrap();
        let starts = rule.starts(start.at(9, 0, 0, 0), None, last.at(23, 0, 0, 0));
        assert!(starts.iter().all(|start| start.hour() == 9));
        starts
            .iter()
            .map(|start| start.strftime("%m-%d").to_string())
            .collect()
    }

    #[test]
    fn rules_give_the_days_of_the_standard() {
        let (start, end) = (date(1997, 9, 2), date(1997, 12, 31));
        for (rule, expected) in [
            ("FREQ=DAILY;COUNT=3", "09-02 09-03 09-04"),
            (
                "FREQ=DAILY;INTERVAL=10;COUNT=5",
                "09-02 09-12 09-22 10-02 10-12",
            ),
            (
                "FREQ=WEEKLY;COUNT=10;WKST=SU;BYDAY=TU,TH",
                "09-02 09-04 09-09 09-11 09-16 09-18 09-23 09-25 09-30 10-02",
            ),
            (
                "FREQ=WEEKLY;INTERVAL=2;COUNT=8;WKST=SU;BYDAY=TU,TH",
                "09-02 09-04 09-16 09-18 09-30 10-02 10-14 10-16",
            ),
            (
                "FREQ=MONTHLY;COUNT=10;BYMONTHDAY=2,15",
                "09-02 09-15 10-02 10-15 11-02 11-15 12-02 12-15",
            ),
            (
                "FREQ=MONTHLY;COUNT=4;BYDAY=TU,WE,TH;BYSETPOS=3",
                "09-02 09-04 10-07 11-06",
            ),
            (
                "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-2;COUNT=5",
                "09-02 09-29 10-30 11-27 12-30",
            ),
            ("FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13", "09-02"),
        ] {
            assert_eq!(days(rule, start, end).join(" "), expected, "{rule}");
        }
        let first_friday = "FREQ=MONTHLY;COUNT=10;BYDAY=1FR";
        assert_eq!(
            days(first_friday, date(1997, 9, 5), end),
            ["09-05", "10-03", "11-07", "12-05"]
        );
        let last_monday = "FREQ=MONTHLY;COUNT=6;BYDAY=-2MO";
        assert_eq!(
            days(last_monday, date(1997, 9, 22), end),
            ["09-22", "10-20", "11-17", "12-22"]
        );
        // The start of the week decides which weeks are left out.
        let weeks = |week_start: &str| {
            let rule = format!("FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST={week_start}");
            days(&rule, date(1997, 8, 5), end).join(" ")
        };
        assert_eq!(weeks("MO"), "08-05 08-10 08-19 08-24");
        assert_eq!(weeks("SU"), "08-05 08-17 08-19 08-31");
    }

    #[test]
    fn a_day_that_a_month_lacks_is_left_out() {
        let end = date(2028, 12, 31);
        let month = "FREQ=MONTHLY";
        let all = days(month, date(2027, 1, 31), date(2027, 6, 30));
        assert_eq!(all, ["01-31", "03-31", "05-31"]);
        let leap = Rule::parse("FREQ=YEARLY").unwrap();
        let first = date(2024, 2, 29).at(0, 0, 0, 0);
        let starts = leap.starts(first, None, end.at(0, 0, 0, 0));
        let years: Vec<_> = starts.iter().map(|start| start.year()).collect();
        assert_eq!(years, [2024, 2028]);
        let elections = "FREQ=YEARLY;INTERVAL=4;BYMONTH=11;BYDAY=TU;BYMONTHDAY=2,3,4,5,6,7,8";
        let elections = Rule::parse(elections).unwrap();
        let first = date(1996, 11, 5).at(9, 0, 0, 0);
        let starts = elections.starts(first, None, date(2005, 1, 1).at(0, 0, 0, 0));
        let starts: Vec<_> = starts.iter().map(|day| day.date().to_string()).collect();
        assert_eq!(starts, ["1996-11-05", "2000-11-07", "2004-11-02"]);
        // Nothing ever matches, and the search still ends.
        let never = Rule::parse("FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30").unwrap();
        assert_eq!(never.starts(first, None, end.at(0, 0, 0, 0)), [first]);
    }

    #[test]
    fn a_rule_that_is_not_understood_is_refused() {
        for rule in [
            "",
            "FREQ=HOURLY",
            "FREQ=DAILY;BYHOUR=9",
            "FREQ=YEARLY;BYWEEKNO=20",
            "FREQ=YEARLY;BYDAY=20MO",
            "FREQ=YEARLY;BYDAY=2MO",
            "FREQ=WEEKLY;BYDAY=2MO",
            "FREQ=WEEKLY;BYDAY=é",
            "FREQ=DAILY;INTERVAL=0",
            "FREQ=DAILY;COUNT=0",
            "FREQ=MONTHLY;BYMONTHDAY=0",
            "INTERVAL=2",
        ] {
            assert!(Rule::parse(rule).is_none(), "{rule}");
        }
        assert_eq!(
            Rule::parse("freq=weekly;interval=2").unwrap().describe(),
            "Every 2 weeks"
        );
    }
}
