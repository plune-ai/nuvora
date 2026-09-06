import { describe, expect, it } from 'vitest'

import { fetchEvents, parseEvents } from '../src/main/google/calendar'

// Calendar mapping (#45). The HTTP call is a thin wrapper; what's worth testing is the mapping —
// Calendar models all-day events differently from timed ones, and getting that wrong shows the
// user the wrong day.

/** Local-midnight epoch for a Y-M-D, which is what an all-day event must parse to. */
const localMidnight = (y: number, m: number, d: number): number => new Date(y, m - 1, d).getTime()

describe('parseEvents', () => {
  it('maps a timed event', () => {
    const events = parseEvents({
      items: [
        {
          id: 'e1',
          summary: 'Standup',
          location: 'Room 2',
          htmlLink: 'https://calendar.google.com/e1',
          organizer: { displayName: 'Team' },
          start: { dateTime: '2026-08-03T09:00:00Z' },
          end: { dateTime: '2026-08-03T09:15:00Z' }
        }
      ]
    })

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      id: 'e1',
      summary: 'Standup',
      allDay: false,
      location: 'Room 2',
      calendar: 'Team',
      start: Date.parse('2026-08-03T09:00:00Z'),
      end: Date.parse('2026-08-03T09:15:00Z')
    })
  })

  it('reads an all-day date as LOCAL midnight, not UTC', () => {
    // `new Date('2026-08-03')` is UTC midnight, which shows a day early west of Greenwich —
    // the whole reason all-day boundaries are parsed by hand.
    const events = parseEvents({
      items: [
        { id: 'e1', summary: 'Holiday', start: { date: '2026-08-03' }, end: { date: '2026-08-04' } }
      ]
    })

    expect(events[0].allDay).toBe(true)
    expect(events[0].start).toBe(localMidnight(2026, 8, 3))
    expect(events[0].end).toBe(localMidnight(2026, 8, 4))
  })

  it('skips cancelled events — singleEvents expansion still returns them', () => {
    const events = parseEvents({
      items: [
        { id: 'gone', status: 'cancelled', start: { dateTime: '2026-08-03T09:00:00Z' } },
        { id: 'live', start: { dateTime: '2026-08-03T10:00:00Z' } }
      ]
    })

    expect(events.map((e) => e.id)).toEqual(['live'])
  })

  it('drops an event with no usable start rather than defaulting one', () => {
    // A wrong time on a calendar is a missed meeting.
    const events = parseEvents({
      items: [
        { id: 'nostart', summary: 'When?' },
        { id: 'bad', start: { dateTime: 'not a date' } },
        { id: 'ok', start: { dateTime: '2026-08-03T09:00:00Z' } }
      ]
    })

    expect(events.map((e) => e.id)).toEqual(['ok'])
  })

  it('drops an event with no id — there would be nothing to key it by', () => {
    expect(parseEvents({ items: [{ start: { dateTime: '2026-08-03T09:00:00Z' } }] })).toEqual([])
  })

  it('treats a missing end as an instant, not as forever', () => {
    const events = parseEvents({
      items: [{ id: 'e1', start: { dateTime: '2026-08-03T09:00:00Z' } }]
    })
    expect(events[0].end).toBe(events[0].start)
  })

  it('falls back for a missing title and organizer', () => {
    const events = parseEvents({
      items: [{ id: 'e1', summary: '   ', start: { dateTime: '2026-08-03T09:00:00Z' } }]
    })
    expect(events[0]).toMatchObject({ summary: '(no title)', calendar: null, location: null })
  })

  it('uses the organizer email when there is no display name', () => {
    const events = parseEvents({
      items: [
        {
          id: 'e1',
          organizer: { email: 'team@example.com' },
          start: { dateTime: '2026-08-03T09:00:00Z' }
        }
      ]
    })
    expect(events[0].calendar).toBe('team@example.com')
  })

  it('sorts by start time', () => {
    const events = parseEvents({
      items: [
        { id: 'late', start: { dateTime: '2026-08-03T15:00:00Z' } },
        { id: 'early', start: { dateTime: '2026-08-03T08:00:00Z' } }
      ]
    })
    expect(events.map((e) => e.id)).toEqual(['early', 'late'])
  })

  it('survives a payload that is not a list at all', () => {
    expect(parseEvents({})).toEqual([])
    expect(parseEvents({ items: 'nope' })).toEqual([])
    expect(parseEvents(null)).toEqual([])
  })
})

describe('fetchEvents', () => {
  const ok = (body: unknown): Response =>
    ({ ok: true, status: 200, json: async () => body }) as Response

  it('sends the bearer token and an expanded, ordered window', async () => {
    let seen: { url: string; init?: RequestInit } | null = null
    const events = await fetchEvents(
      {
        accessToken: 'tok',
        timeMin: Date.parse('2026-08-03T00:00:00Z'),
        timeMax: Date.parse('2026-08-10T00:00:00Z')
      },
      (async (url: string, init?: RequestInit) => {
        seen = { url, init }
        return ok({ items: [{ id: 'e1', start: { dateTime: '2026-08-03T09:00:00Z' } }] })
      }) as never
    )

    expect(events).toHaveLength(1)
    const url = new URL(seen!.url)
    // singleEvents expands recurrence — without it a weekly standup arrives once, as a rule the
    // client would have to evaluate itself.
    expect(url.searchParams.get('singleEvents')).toBe('true')
    expect(url.searchParams.get('orderBy')).toBe('startTime')
    expect(url.searchParams.get('timeMin')).toBe('2026-08-03T00:00:00.000Z')
    expect((seen!.init?.headers as Record<string, string>).Authorization).toBe('Bearer tok')
  })

  it('throws with the status when the request fails', async () => {
    await expect(
      fetchEvents({ accessToken: 'tok', timeMin: 0, timeMax: 1 }, (async () => ({
        ok: false,
        status: 403
      })) as never)
    ).rejects.toThrow('403')
  })

  it('carries Google’s own error message into the thrown error (#210)', async () => {
    // The body names the actual cause — a disabled API, a blocked account — which is the
    // difference between "fix the project config" and "try again later".
    const fail = (body: unknown): Response =>
      ({ ok: false, status: 403, json: async () => body }) as Response
    await expect(
      fetchEvents({ accessToken: 'tok', timeMin: 0, timeMax: 1 }, (async () =>
        fail({
          error: {
            code: 403,
            message:
              'Google Calendar API has not been used in project 123 before or it is disabled.'
          }
        })) as never)
    ).rejects.toThrow('Google Calendar API has not been used in project')
  })

  it('survives an unreadable error body and still reports the status (#210)', async () => {
    await expect(
      fetchEvents({ accessToken: 'tok', timeMin: 0, timeMax: 1 }, (async () => ({
        ok: false,
        status: 500,
        json: () => Promise.reject(new Error('not json'))
      })) as never)
    ).rejects.toThrow('Calendar request failed (500)')
  })
})
