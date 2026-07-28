import { describe, expect, it } from 'vitest'

import {
  formatDayHeading,
  formatEventTime,
  groupByDay,
  isPast,
  startOfDay
} from '../src/renderer/src/inbox/calendar'
import type { GoogleCalendarEvent } from '../src/shared/ipc'

// Calendar presentation (#45). A calendar's whole job is saying *when*, so these are decisions
// rather than styling — tested against fixed clocks, not whatever time the suite runs at.

const at = (y: number, m: number, d: number, h = 0, min = 0): number =>
  new Date(y, m - 1, d, h, min).getTime()

const event = (over: Partial<GoogleCalendarEvent> = {}): GoogleCalendarEvent => ({
  id: 'e1',
  summary: 'Standup',
  start: at(2026, 8, 3, 9),
  end: at(2026, 8, 3, 9, 30),
  allDay: false,
  location: null,
  calendar: null,
  htmlLink: null,
  ...over
})

describe('groupByDay', () => {
  it('groups by start day, days and events in order', () => {
    const days = groupByDay([
      event({ id: 'tue', start: at(2026, 8, 4, 10), end: at(2026, 8, 4, 11) }),
      event({ id: 'mon-late', start: at(2026, 8, 3, 15), end: at(2026, 8, 3, 16) }),
      event({ id: 'mon-early', start: at(2026, 8, 3, 9), end: at(2026, 8, 3, 10) })
    ])

    expect(days.map((d) => d.date)).toEqual([at(2026, 8, 3), at(2026, 8, 4)])
    expect(days[0].events.map((e) => e.id)).toEqual(['mon-early', 'mon-late'])
  })

  it('puts a multi-day event on its start day only', () => {
    // Repeating it across every day it spans would fill a week's list with one holiday; the
    // sidebar answers "what's next", not "what's in effect".
    const days = groupByDay([
      event({ id: 'trip', allDay: true, start: at(2026, 8, 3), end: at(2026, 8, 7) })
    ])

    expect(days).toHaveLength(1)
    expect(days[0].date).toBe(at(2026, 8, 3))
  })

  it('is empty for no events', () => {
    expect(groupByDay([])).toEqual([])
  })
})

describe('formatDayHeading', () => {
  const now = at(2026, 8, 3, 14)

  it('names today and tomorrow', () => {
    expect(formatDayHeading(at(2026, 8, 3), now)).toBe('Today')
    expect(formatDayHeading(at(2026, 8, 4), now)).toBe('Tomorrow')
  })

  it('uses a weekday and date further out', () => {
    expect(formatDayHeading(at(2026, 8, 6), now)).toBe('Thursday, 6 Aug')
  })

  it('compares calendar days, not elapsed hours', () => {
    // 23:00 → 01:00 is two hours out but a different day, and must read as Tomorrow.
    expect(formatDayHeading(at(2026, 8, 4, 1), at(2026, 8, 3, 23))).toBe('Tomorrow')
  })
})

describe('formatEventTime', () => {
  it('shows a range for a timed event', () => {
    expect(formatEventTime(event())).toBe('09:00 – 09:30')
  })

  it('shows a single time when there is no duration', () => {
    expect(formatEventTime(event({ end: at(2026, 8, 3, 9) }))).toBe('09:00')
  })

  it('says All day rather than a midnight range', () => {
    expect(
      formatEventTime(event({ allDay: true, start: at(2026, 8, 3), end: at(2026, 8, 4) }))
    ).toBe('All day')
  })
})

describe('isPast', () => {
  it('is past once a timed event has ended', () => {
    const e = event() // 09:00–09:30
    expect(isPast(e, at(2026, 8, 3, 9, 15))).toBe(false) // still running
    expect(isPast(e, at(2026, 8, 3, 10))).toBe(true)
  })

  it('keeps an all-day event current until its day is over', () => {
    const e = event({ allDay: true, start: at(2026, 8, 3), end: at(2026, 8, 4) })
    expect(isPast(e, at(2026, 8, 3, 23, 59))).toBe(false)
    expect(isPast(e, at(2026, 8, 4, 0, 1))).toBe(true)
  })
})

describe('startOfDay', () => {
  it('snaps to local midnight', () => {
    expect(startOfDay(at(2026, 8, 3, 23, 59))).toBe(at(2026, 8, 3))
  })
})
