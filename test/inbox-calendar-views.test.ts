import { describe, expect, it } from 'vitest'

import {
  combineLocal,
  dateInputToMidnight,
  dayAdd,
  eventsOnDay,
  formatRangeLabel,
  inMonth,
  monthGrid,
  overlaps,
  reminderLabel,
  reminderOptionFor,
  startOfWeek,
  toDisplayEvents,
  toLocalDateInput,
  toLocalTimeInput,
  viewBounds,
  weekdayLabels,
  type DisplayEvent
} from '../src/renderer/src/inbox/calendar-views'

// The calendar view math (#50): what a day/week/month grid decides about time,
// pinned against fixed clocks. Local midnight is the unit, so DST days (23 or
// 25 hours) fall out of Date's own normalization — June 2026 has no transition
// in any tested zone, keeping the expectations honest.

/** Mon Sep 7 2026, 12:00 local — the anchor the fixtures share. */
const ANCHOR = new Date(2026, 8, 7, 12, 0, 0).getTime()
const SUNDAY_BEFORE = new Date(2026, 8, 6).getTime()
const NOW = ANCHOR

function displayEvent(overrides: Partial<DisplayEvent> & { key: string }): DisplayEvent {
  return {
    title: 'Event',
    start: 0,
    end: 0,
    allDay: false,
    location: null,
    status: 'confirmed',
    myRsvp: null,
    source: 'local',
    eventId: 1,
    sourceLabel: null,
    remindAt: null,
    ...overrides
  }
}

describe('grid math', () => {
  it('startOfWeek lands on Sunday; weekDays returns the seven midnights in order', () => {
    expect(startOfWeek(ANCHOR)).toBe(SUNDAY_BEFORE) // Sep 7 2026 is a Monday
    const days = Array.from({ length: 7 }, (_, i) => dayAdd(SUNDAY_BEFORE, i))
    expect(days[0]).toBe(SUNDAY_BEFORE)
    expect(days[6]).toBe(new Date(2026, 8, 12).getTime()) // Saturday
  })

  it('monthGrid is a fixed 6×7 starting on Sunday and containing the month', () => {
    const grid = monthGrid(ANCHOR)
    expect(grid).toHaveLength(6)
    expect(grid[0]).toHaveLength(7)
    // September 1 2026 is a Tuesday, so the grid leads with Sunday Aug 30.
    expect(grid[0][0]).toBe(new Date(2026, 7, 30).getTime())
    const first = new Date(2026, 8, 1).getTime()
    const flat = grid.flat()
    expect(flat).toContain(first)
    // Every cell is a local midnight.
    for (const cell of flat) expect(cell).toBe(new Date(cell).setHours(0, 0, 0, 0))
  })

  it('inMonth separates real days from leading/trailing filler', () => {
    expect(inMonth(ANCHOR, new Date(2026, 8, 15).getTime())).toBe(true)
    expect(inMonth(ANCHOR, new Date(2026, 7, 31).getTime())).toBe(false)
  })

  it('viewBounds covers the day, the week, and the whole rendered month grid', () => {
    const day = viewBounds('day', ANCHOR)
    expect(day.from).toBe(new Date(2026, 8, 7).getTime())
    expect(day.to).toBe(new Date(2026, 8, 8).getTime())

    const week = viewBounds('week', ANCHOR)
    expect(week.from).toBe(SUNDAY_BEFORE)
    expect(week.to).toBe(new Date(2026, 8, 13).getTime())

    const month = viewBounds('month', ANCHOR)
    const grid = monthGrid(ANCHOR)
    expect(month.from).toBe(grid[0][0])
    // Every day of September sits inside the month window.
    for (let d = 1; d <= 30; d++) {
      const dayMs = new Date(2026, 8, d).getTime()
      expect(dayMs >= month.from && dayMs < month.to).toBe(true)
    }
  })

  it('weekdayLabels are Sunday-first', () => {
    expect(weekdayLabels()[0]).toBe('Sun')
    expect(weekdayLabels()).toHaveLength(7)
  })
})

describe('event windows', () => {
  it('overlaps is half-open — an event ending exactly at `from` is not in the window', () => {
    expect(overlaps({ start: 0, end: 100 }, 100, 200)).toBe(false)
    expect(overlaps({ start: 50, end: 150 }, 100, 200)).toBe(true)
    expect(overlaps({ start: 150, end: 250 }, 100, 200)).toBe(true)
    expect(overlaps({ start: 200, end: 300 }, 100, 200)).toBe(false)
  })

  it('eventsOnDay picks the events touching that day, soonest first', () => {
    const noon = new Date(2026, 8, 7, 12).getTime()
    const nine = new Date(2026, 8, 7, 9).getTime()
    const nextDay = new Date(2026, 8, 8, 9).getTime()
    const events = [
      displayEvent({ key: 'a', start: noon, end: noon }),
      displayEvent({ key: 'b', start: nine, end: nine }),
      displayEvent({ key: 'c', start: nextDay, end: nextDay })
    ]
    expect(eventsOnDay(events, new Date(2026, 8, 7).getTime()).map((e) => e.key)).toEqual([
      'b',
      'a'
    ])
  })
})

describe('merging local and Google events', () => {
  it('folds both sources into one sorted display list', () => {
    const local = [
      {
        id: 11,
        accountId: 1,
        uid: 'u1',
        title: 'Local later',
        description: null,
        location: null,
        start: 300,
        end: 400,
        allDay: false,
        status: 'confirmed' as const,
        organizerEmail: null,
        organizerName: null,
        attendees: [],
        myRsvp: null,
        remindAt: 250,
        messageId: null
      }
    ]
    const google = [
      {
        event: { summary: 'Google earlier', start: 100, end: 200, allDay: false, location: null },
        accountEmail: 'g@x.com'
      }
    ]
    const merged = toDisplayEvents(local, google)
    expect(merged.map((e) => e.title)).toEqual(['Google earlier', 'Local later'])
    expect(merged[0].source).toBe('google')
    expect(merged[0].sourceLabel).toBe('g@x.com')
    expect(merged[0].eventId).toBeNull() // Google events don't open the local editor
    expect(merged[0].remindAt).toBeNull() // and carry no reminder of ours to show
    expect(merged[1].eventId).toBe(11)
    expect(merged[1].remindAt).toBe(250) // the bell marker's input
  })

  it('leaves a cancelled event its own title — the view strikes it through', () => {
    const merged = toDisplayEvents(
      [
        {
          id: 1,
          accountId: 1,
          uid: null,
          title: 'Party',
          description: null,
          location: null,
          start: 1,
          end: 2,
          allDay: false,
          status: 'cancelled' as const,
          organizerEmail: null,
          organizerName: null,
          attendees: [],
          myRsvp: null,
          remindAt: null,
          messageId: null
        }
      ],
      []
    )
    expect(merged[0].title).toBe('Party')
    expect(merged[0].status).toBe('cancelled')
  })
})

describe('labels and input round trips', () => {
  it('labels: month name+year, a week range, and Today for the current day', () => {
    expect(formatRangeLabel('month', ANCHOR, NOW)).toBe('September 2026')
    expect(formatRangeLabel('week', ANCHOR, NOW)).toBe('Sep 6 – 12, 2026')
    expect(formatRangeLabel('day', ANCHOR, NOW)).toBe('Today')
    expect(formatRangeLabel('day', new Date(2026, 8, 8).getTime(), NOW)).toBe('Tuesday, Sep 8')
  })

  it('round-trips a date+time through the native input formats', () => {
    const at = new Date(2026, 8, 7, 14, 30).getTime()
    expect(toLocalDateInput(at)).toBe('2026-09-07')
    expect(toLocalTimeInput(at)).toBe('14:30')
    expect(combineLocal('2026-09-07', '14:30')).toBe(at)
  })

  it('refuses malformed input values instead of guessing', () => {
    expect(combineLocal('2026-09-07', '25:00')).toBeNull()
    expect(combineLocal('not a date', '10:00')).toBeNull()
    expect(dateInputToMidnight('2026-13-01')).toBeNull()
    expect(dateInputToMidnight('2026-09-07')).toBe(new Date(2026, 8, 7).getTime())
  })

  it('maps remindAt back to its option; unknown offsets fall back to None', () => {
    const start = 1000
    expect(reminderOptionFor(start, null)).toBe(0)
    expect(reminderOptionFor(start, start)).toBe(1) // At start
    expect(reminderOptionFor(start, start - 5 * 60_000)).toBe(2) // 5 minutes before
    expect(reminderOptionFor(start, start - 1234)).toBe(0) // not an offered offset
  })
})

describe('reminderLabel', () => {
  const start = new Date(2026, 8, 7, 10).getTime()

  it('is null without a reminder — that is what hides the bell', () => {
    expect(reminderLabel(start, null)).toBeNull()
  })

  it('names the offsets the editor writes', () => {
    expect(reminderLabel(start, start)).toBe('At start')
    expect(reminderLabel(start, start - 5 * 60_000)).toBe('5 min before')
    expect(reminderLabel(start, start - 30 * 60_000)).toBe('30 min before')
    expect(reminderLabel(start, start - 3_600_000)).toBe('1 hour before')
    expect(reminderLabel(start, start - 2 * 3_600_000)).toBe('2 hours before')
  })

  it('keeps an odd imported offset in minutes rather than rounding it to an hour', () => {
    expect(reminderLabel(start, start - 90 * 60_000)).toBe('90 min before')
  })

  it('reads a reminder at or after the start as At start', () => {
    expect(reminderLabel(start, start + 60_000)).toBe('At start')
  })
})
