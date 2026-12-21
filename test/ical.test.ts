import { describe, expect, it } from 'vitest'

import { buildReplyIcs, parseIcal } from '../src/main/calendar/ical'

// The iCal parser (#50) is the security- and correctness-relevant seam between
// arbitrary mail attachments and the calendar store, so the suite pins every
// date form RFC 5545 allows (UTC, zoned, floating, date-only), the participant
// shapes real invitations carry, and the refusal path for junk input.

/** Sep 10 2026, 10:00 local — the date the fixtures below anchor on. */
const LOCAL_START = new Date(2026, 8, 10, 10, 0, 0).getTime()
const UTC_1000 = Date.UTC(2026, 8, 10, 10, 0, 0)

describe('parseIcal — date forms', () => {
  it('parses a UTC DTSTART/DTEND (Z suffix)', () => {
    const { event } = parseIcal(
      [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'UID:u1@x.com',
        'DTSTART:20260910T100000Z',
        'DTEND:20260910T110000Z',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\r\n')
    )
    expect(event?.start).toBe(UTC_1000)
    expect(event?.end).toBe(Date.UTC(2026, 8, 10, 11, 0, 0))
    expect(event?.allDay).toBe(false)
  })

  it('converts a TZID zoned time through the IANA database', () => {
    // Europe/Kyiv is UTC+3 on Sep 10 2026 (still DST) — 10:00 wall time is 07:00Z.
    const summer = parseIcal(
      [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'DTSTART;TZID=Europe/Kyiv:20260910T100000',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\r\n')
    )
    expect(summer.event?.start).toBe(Date.UTC(2026, 8, 10, 7, 0, 0))

    // And UTC+2 in winter — the zone offset must move with the date.
    const winter = parseIcal(
      [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'DTSTART;TZID=Europe/Kyiv:20260110T100000',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\r\n')
    )
    expect(winter.event?.start).toBe(Date.UTC(2026, 0, 10, 8, 0, 0))
  })

  it('treats a floating (no-zone) time as the user’s local time', () => {
    const { event } = parseIcal(
      [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'DTSTART:20260910T100000',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\r\n')
    )
    // The only guess that doesn't move someone else's meeting: the machine's own zone.
    expect(event?.start).toBe(LOCAL_START)
  })

  it('parses VALUE=DATE as an all-day event with an exclusive end at the next midnight', () => {
    const { event } = parseIcal(
      [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'DTSTART;VALUE=DATE:20260910',
        'DTEND;VALUE=DATE:20260911',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\r\n')
    )
    expect(event?.allDay).toBe(true)
    expect(event?.start).toBe(new Date(2026, 8, 10).getTime())
    expect(event?.end).toBe(new Date(2026, 8, 11).getTime())
  })

  it('clamps a missing or backwards DTEND to the start', () => {
    const missing = parseIcal(
      [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'DTSTART:20260910T100000Z',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\r\n')
    )
    expect(missing.event?.end).toBe(missing.event?.start)

    const backwards = parseIcal(
      [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'DTSTART:20260910T100000Z',
        'DTEND:20260910T090000Z',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\r\n')
    )
    expect(backwards.event?.end).toBe(backwards.event?.start)
  })
})

describe('parseIcal — invitation facts', () => {
  const REQUEST = [
    'BEGIN:VCALENDAR',
    'PRODID:-//Test//EN',
    'VERSION:2.0',
    'METHOD:REQUEST',
    'BEGIN:VEVENT',
    'UID:team-sync-42@x.com',
    'SEQUENCE:2',
    'SUMMARY:Team sync',
    'DESCRIPTION:Weekly standup',
    'LOCATION:Room 4',
    'STATUS:TENTATIVE',
    'ORGANIZER;CN=Alice:mailto:alice@x.com',
    'ATTENDEE;CN="Doe, Jane";PARTSTAT=NEEDS-ACTION:mailto:jane@x.com',
    'ATTENDEE;PARTSTAT=ACCEPTED:mailto:bob@x.com',
    'DTSTART:20260910T100000Z',
    'DTEND:20260910T110000Z',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n')

  it('extracts the method, event facts, organizer and attendees', () => {
    const { method, event } = parseIcal(REQUEST)
    expect(method).toBe('REQUEST')
    expect(event?.uid).toBe('team-sync-42@x.com')
    expect(event?.sequence).toBe(2)
    expect(event?.title).toBe('Team sync')
    expect(event?.description).toBe('Weekly standup')
    expect(event?.location).toBe('Room 4')
    expect(event?.status).toBe('tentative')
    expect(event?.organizer).toEqual({ email: 'alice@x.com', name: 'Alice' })
    expect(event?.attendees).toEqual([
      { email: 'jane@x.com', name: 'Doe, Jane', partStat: 'needs-action' },
      { email: 'bob@x.com', name: null, partStat: 'accepted' }
    ])
  })

  it('unfolds RFC 5545 continuation lines', () => {
    // Folding inserts CRLF + one space; unfolding removes both, so 'road|map' rejoins mid-word.
    const folded = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'SUMMARY:Quarterly planning and road',
      ' map review with the whole team',
      'DTSTART:20260910T100000Z',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n')
    expect(parseIcal(folded).event?.title).toBe(
      'Quarterly planning and roadmap review with the whole team'
    )
  })

  it('reads CANCELLED invites and PUBLISH method', () => {
    const { method, event } = parseIcal(
      [
        'BEGIN:VCALENDAR',
        'METHOD:PUBLISH',
        'BEGIN:VEVENT',
        'STATUS:CANCELLED',
        'DTSTART:20260910T100000Z',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\r\n')
    )
    expect(method).toBe('PUBLISH')
    expect(event?.status).toBe('cancelled')
  })
})

describe('parseIcal — refusals', () => {
  it('yields no event for junk input instead of throwing', () => {
    const result = parseIcal('this is not an ics file at all')
    expect(result.method).toBeNull()
    expect(result.event).toBeNull()
  })

  it('yields no event when DTSTART is missing or malformed', () => {
    const noStart = parseIcal(
      ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'SUMMARY:Ghost', 'END:VEVENT', 'END:VCALENDAR'].join(
        '\r\n'
      )
    )
    expect(noStart.event).toBeNull()

    // Month 13 would roll into January under new Date(); the parser must refuse it.
    const badMonth = parseIcal(
      [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'DTSTART:20261301T100000Z',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\r\n')
    )
    expect(badMonth.event).toBeNull()
  })

  it('takes the first VEVENT and survives unknown properties', () => {
    const { event } = parseIcal(
      [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'UID:first',
        'RRULE:FREQ=WEEKLY',
        'DTSTART:20260910T100000Z',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:second',
        'DTSTART:20260911T100000Z',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\r\n')
    )
    expect(event?.uid).toBe('first') // recurrence is consciously not expanded (follow-up)
  })
})

describe('buildReplyIcs', () => {
  it('builds a METHOD:REPLY payload carrying UID, SEQUENCE and our PARTSTAT', () => {
    const ics = buildReplyIcs({
      uid: 'team-sync-42@x.com',
      sequence: 2,
      title: 'Team sync',
      start: Date.UTC(2026, 8, 10, 10, 0, 0),
      end: Date.UTC(2026, 8, 10, 11, 0, 0),
      allDay: false,
      organizerEmail: 'alice@x.com',
      organizerName: 'Alice',
      myEmail: 'jane@x.com',
      myName: 'Jane Doe',
      reply: 'accepted'
    })
    expect(ics).toContain('METHOD:REPLY')
    expect(ics).toContain('UID:team-sync-42@x.com')
    expect(ics).toContain('SEQUENCE:2')
    expect(ics).toContain('PARTSTAT=ACCEPTED')
    expect(ics).toContain('mailto:jane@x.com')
    expect(ics).toContain('mailto:alice@x.com')
    // Times re-serialize in UTC — the one form every client agrees on.
    expect(ics).toContain('DTSTART:20260910T100000Z')
  })

  it('serializes an all-day reply as VALUE=DATE-adjacent bare dates and escapes text', () => {
    const ics = buildReplyIcs({
      uid: 'day@x.com',
      sequence: 0,
      title: 'Offsite; Part 1, the beginning',
      start: new Date(2026, 8, 10).getTime(),
      end: new Date(2026, 8, 11).getTime(),
      allDay: true,
      organizerEmail: 'boss@x.com',
      organizerName: null,
      myEmail: 'me@x.com',
      myName: null,
      reply: 'declined'
    })
    expect(ics).toContain('PARTSTAT=DECLINED')
    expect(ics).toContain('DTSTART:20260910')
    expect(ics).toContain('DTEND:20260911')
    // RFC 5545 §3.3.11 TEXT escaping — a stray semicolon/comma must not split values.
    expect(ics).toContain('SUMMARY:Offsite\\; Part 1\\, the beginning')
  })
})
