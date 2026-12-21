import { describe, expect, it } from 'vitest'

import { snoozePresets } from '../src/renderer/src/inbox/snooze'
import {
  formatFutureTime,
  parseFutureLocalTime,
  toDateTimeLocal
} from '../src/renderer/src/inbox/util'

// Pure snooze helpers (#36). Every function takes an injected `now`, so these assert against
// fixed local wall-clock moments rather than whatever time the suite happens to run at.
// Local time is deliberate: "tonight" means what the wall clock says, not UTC.

/** A local-time moment, built the way the helpers read one. */
const at = (y: number, m: number, d: number, h = 0, min = 0): number =>
  new Date(y, m - 1, d, h, min, 0, 0).getTime()

describe('snoozePresets', () => {
  it('offers tonight at 18:00, tomorrow at 08:00 and next Monday at 08:00', () => {
    // Wednesday 2026-07-29, 09:00 local.
    const presets = snoozePresets(at(2026, 7, 29, 9))

    expect(presets.map((p) => p.key)).toEqual(['tonight', 'tomorrow', 'nextWeek'])
    expect(presets[0].at).toBe(at(2026, 7, 29, 18))
    expect(presets[1].at).toBe(at(2026, 7, 30, 8))
    expect(presets[2].at).toBe(at(2026, 8, 3, 8)) // the following Monday
  })

  it('drops "tonight" once the evening has passed', () => {
    const presets = snoozePresets(at(2026, 7, 29, 20)) // 20:00 — 18:00 is behind us
    expect(presets.map((p) => p.key)).toEqual(['tomorrow', 'nextWeek'])
  })

  it('never offers a past moment, so every preset survives the service’s guard', () => {
    const now = at(2026, 7, 29, 23, 59)
    for (const preset of snoozePresets(now)) expect(preset.at).toBeGreaterThan(now)
  })

  it('sends "next week" a full week out when today is already Monday', () => {
    const monday = at(2026, 8, 3, 9)
    const nextWeek = snoozePresets(monday).find((p) => p.key === 'nextWeek')
    expect(nextWeek?.at).toBe(at(2026, 8, 10, 8)) // never "today at 08:00"
  })

  it('crosses a month boundary without drifting', () => {
    const presets = snoozePresets(at(2026, 7, 31, 9)) // Friday, last day of July
    expect(presets.find((p) => p.key === 'tomorrow')?.at).toBe(at(2026, 8, 1, 8))
  })
})

describe('parseFutureLocalTime', () => {
  const now = at(2026, 7, 29, 9)

  it('reads a datetime-local value as local time', () => {
    expect(parseFutureLocalTime('2026-07-29T14:30', now)).toBe(at(2026, 7, 29, 14, 30))
  })

  it('rejects a blank, unparseable or past value', () => {
    expect(parseFutureLocalTime('', now)).toBeNull()
    expect(parseFutureLocalTime('not a date', now)).toBeNull()
    expect(parseFutureLocalTime('2026-07-29T08:00', now)).toBeNull() // an hour ago
    expect(parseFutureLocalTime('2026-07-29T09:00', now)).toBeNull() // exactly now
  })
})

describe('toDateTimeLocal', () => {
  it('formats to the input element’s expected shape, zero-padded', () => {
    expect(toDateTimeLocal(at(2026, 7, 5, 8, 7))).toBe('2026-07-05T08:07')
  })

  it('round-trips through parseFutureLocalTime', () => {
    const moment = at(2026, 12, 31, 23, 45)
    expect(parseFutureLocalTime(toDateTimeLocal(moment), moment - 1000)).toBe(moment)
  })
})

describe('formatFutureTime', () => {
  const now = at(2026, 7, 29, 9) // Wednesday

  it('names today and tomorrow by calendar day, not elapsed hours', () => {
    expect(formatFutureTime(at(2026, 7, 29, 18), now)).toBe('Today 18:00')
    // Two hours out, but it lands on the next calendar day → "Tomorrow", not "Today".
    expect(formatFutureTime(at(2026, 7, 30, 1), at(2026, 7, 29, 23))).toBe('Tomorrow 01:00')
  })

  it('uses the weekday within the coming week, then a date', () => {
    expect(formatFutureTime(at(2026, 8, 1, 8), now)).toBe('Sat 08:00') // 3 days out
    expect(formatFutureTime(at(2026, 8, 12, 8), now)).toBe('12 Aug 08:00') // beyond a week
  })

  it('shows an overdue time (not yet swept) as today rather than a negative day', () => {
    expect(formatFutureTime(at(2026, 7, 28, 8), now)).toBe('Today 08:00')
  })
})
