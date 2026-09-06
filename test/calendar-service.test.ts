import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema015 from '../src/main/db/migrations/015_calendar_events.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import type { IcalEvent } from '../src/main/calendar/ical'
import { createCalendarReminders, reminderText } from '../src/main/calendar/reminders'
import { createCalendarService } from '../src/main/calendar/service'

// The calendar service (#50) runs against the real node:sqlite DAO seeded from the
// shipped migration SQL (same convention as dao.test.ts — better-sqlite3 can't load
// under Vitest). `sendReply` and `notify` are spies, so RSVP queueing and reminder
// firing are asserted without an outbox or an OS notification center.

let raw: DatabaseSync
let dao: Dao
let sendReply: ReturnType<typeof vi.fn>
let accountId: number
let messageId: number

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema015)
  dao = createDao(raw as unknown as Database)
  sendReply = vi.fn()
  accountId = dao.accounts.create({
    email: 'me@x.com',
    provider: 'imap',
    auth_type: 'password',
    display_name: 'Me'
  })
  // A real message row: imported invites reference the mail they came from, and
  // the FK must hold (message_id SET NULL on mail delete).
  const folderId = dao.folders.create({ account_id: accountId, name: 'INBOX' })
  messageId = dao.messages.create({
    account_id: accountId,
    folder_id: folderId,
    subject: 'Invitation'
  })
})

/** A minimal readable event, matching what the parser emits. */
function icalEvent(overrides: Partial<IcalEvent> = {}): IcalEvent {
  return {
    uid: 'uid-1@x.com',
    sequence: 0,
    title: 'Team sync',
    description: null,
    location: null,
    start: Date.UTC(2026, 8, 10, 10, 0, 0),
    end: Date.UTC(2026, 8, 10, 11, 0, 0),
    allDay: false,
    status: 'confirmed',
    organizer: { email: 'alice@x.com', name: 'Alice' },
    attendees: [{ email: 'me@x.com', name: null, partStat: 'needs-action' }],
    ...overrides
  }
}

describe('calendar service — create / update / delete', () => {
  it('creates an event, trimming the title', () => {
    const service = createCalendarService({ dao, sendReply })
    const result = service.create({
      accountId,
      title: '  Dentist  ',
      start: Date.UTC(2026, 8, 10, 9, 0, 0),
      end: Date.UTC(2026, 8, 10, 10, 0, 0)
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.event.title).toBe('Dentist')
      expect(result.event.account_id).toBe(accountId)
      expect(result.event.all_day).toBe(0)
    }
  })

  it('refuses a blank title or a backwards window as data, not throws', () => {
    const service = createCalendarService({ dao, sendReply })
    expect(service.create({ accountId, title: '   ', start: 1, end: 2 }).ok).toBe(false)
    const backwards = service.create({ accountId, title: 'X', start: 200, end: 100 })
    expect(backwards.ok).toBe(false)
  })

  it('patches only the fields present; null for an unknown id', () => {
    const service = createCalendarService({ dao, sendReply })
    const created = service.create({
      accountId,
      title: 'Focus',
      start: 1000,
      end: 2000,
      location: 'Home'
    })
    if (!created.ok) throw new Error('setup failed')

    const updated = service.update(created.event.id, { location: 'Office', end: 2500 })
    expect(updated?.location).toBe('Office')
    expect(updated?.title).toBe('Focus')
    expect(updated?.start_ms).toBe(1000)
    expect(updated?.end_ms).toBe(2500)

    expect(service.update(99999, { title: 'Ghost' })).toBeNull()
    expect(service.update(created.event.id, { title: '  ' })).toBeNull()
  })

  it('deletes and reports whether a row was removed', () => {
    const service = createCalendarService({ dao, sendReply })
    const created = service.create({ accountId, title: 'X', start: 1, end: 2 })
    if (!created.ok) throw new Error('setup failed')
    expect(service.remove(created.event.id)).toBe(true)
    expect(service.remove(created.event.id)).toBe(false)
  })

  it('lists events overlapping the window, soonest first', () => {
    const service = createCalendarService({ dao, sendReply })
    service.create({ accountId, title: 'early', start: 100, end: 200 })
    service.create({ accountId, title: 'spanning', start: 190, end: 400 })
    service.create({ accountId, title: 'late', start: 500, end: 600 })
    service.create({ accountId, title: 'ends-at-boundary', start: 0, end: 100 })

    // Half-open [from, to): 'early' ends exactly at 200 (excluded), 'late' starts inside.
    const inRange = service.listRange(200, 550)
    expect(inRange.map((e) => e.title)).toEqual(['spanning', 'late'])
  })
})

describe('calendar service — invite import', () => {
  it('imports an invite and re-imports the same UID as an update, preserving our state', () => {
    const service = createCalendarService({ dao, sendReply })
    const first = service.importInvite(icalEvent(), { accountId, messageId })
    expect(first.created).toBe(true)
    expect(dao.calendar.get(first.id)?.title).toBe('Team sync')
    expect(dao.calendar.get(first.id)?.message_id).toBe(messageId)

    // Our answer and reminder predate the organizer's update.
    dao.calendar.update(first.id, { my_rsvp: 'accepted', remind_at: 12345, reminded: 1 })

    const second = service.importInvite(
      icalEvent({ title: 'Team sync (moved)', sequence: 1, start: 999, end: 1500 }),
      { accountId, messageId: null }
    )
    expect(second.id).toBe(first.id)
    expect(second.created).toBe(false)
    const row = dao.calendar.get(first.id)
    expect(row?.title).toBe('Team sync (moved)')
    expect(row?.start_ms).toBe(999)
    expect(row?.my_rsvp).toBe('accepted') // the update must not erase what we answered
    expect(row?.remind_at).toBe(12345)
    expect(row?.reminded).toBe(1)
  })

  it('creates separate rows for UID-less imports', () => {
    const service = createCalendarService({ dao, sendReply })
    const a = service.importInvite(icalEvent({ uid: null }), { accountId, messageId: null })
    const b = service.importInvite(icalEvent({ uid: null }), { accountId, messageId: null })
    expect(a.created).toBe(true)
    expect(b.created).toBe(true)
    expect(a.id).not.toBe(b.id)
  })

  it('scopes dedup per account — the same UID under two accounts makes two events', () => {
    const service = createCalendarService({ dao, sendReply })
    const other = dao.accounts.create({
      email: 'other@x.com',
      provider: 'imap',
      auth_type: 'password'
    })
    const a = service.importInvite(icalEvent(), { accountId, messageId: null })
    const b = service.importInvite(icalEvent(), { accountId: other, messageId: null })
    expect(a.id).not.toBe(b.id)
  })
})

describe('calendar service — RSVP', () => {
  it('records the answer and queues an iTIP REPLY to the organizer', () => {
    const service = createCalendarService({ dao, sendReply })
    const imported = service.importInvite(icalEvent(), { accountId, messageId })

    const result = service.respond(imported.id, 'accepted')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.event.my_rsvp).toBe('accepted')
      expect(result.replied).toBe(true)
    }

    expect(sendReply).toHaveBeenCalledTimes(1)
    const [toAccountId, message] = sendReply.mock.calls[0] as [
      number,
      {
        to: string[]
        subject: string
        attachments: { filename: string; content: string }[]
      }
    ]
    expect(toAccountId).toBe(accountId)
    expect(message.to).toEqual(['alice@x.com'])
    expect(message.subject).toBe('Accepted: Team sync')
    const ics = message.attachments[0].content
    expect(ics).toContain('METHOD:REPLY')
    expect(ics).toContain('UID:uid-1@x.com')
    expect(ics).toContain('PARTSTAT=ACCEPTED')
  })

  it('records a local answer even when the invite carries no organizer', () => {
    const service = createCalendarService({ dao, sendReply })
    const imported = service.importInvite(icalEvent({ organizer: null }), {
      accountId,
      messageId: null
    })
    const result = service.respond(imported.id, 'declined')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.event.my_rsvp).toBe('declined')
      expect(result.replied).toBe(false) // nobody to send to — still success
    }
    expect(sendReply).not.toHaveBeenCalled()
  })

  it('refuses to answer your own event', () => {
    const service = createCalendarService({ dao, sendReply })
    const imported = service.importInvite(
      icalEvent({ organizer: { email: 'ME@x.com', name: 'Me' } }),
      { accountId, messageId: null }
    )
    const result = service.respond(imported.id, 'accepted')
    expect(result.ok).toBe(false)
    expect(sendReply).not.toHaveBeenCalled()
  })

  it('reports an unknown event as data', () => {
    const service = createCalendarService({ dao, sendReply })
    expect(service.respond(424242, 'accepted').ok).toBe(false)
  })
})

describe('calendar reminders sweep (#50)', () => {
  const NOW = Date.UTC(2026, 8, 10, 9, 55, 0)

  function makeServiceWithEvent(overrides: {
    remind_at?: number | null
    status?: string
    start_ms?: number
    end_ms?: number
  }): number {
    const id = dao.calendar.create({
      account_id: accountId,
      title: 'Standup',
      start_ms: overrides.start_ms ?? NOW + 5 * 60_000,
      end_ms: overrides.end_ms ?? NOW + 65 * 60_000,
      remind_at: 'remind_at' in overrides ? (overrides.remind_at ?? null) : NOW - 1000,
      status: overrides.status
    })
    return id
  }

  it('notifies once per due batch and marks reminders fired', () => {
    const notify = vi.fn()
    const reminders = createCalendarReminders({ dao, notify, now: () => NOW })
    makeServiceWithEvent({})
    makeServiceWithEvent({})

    expect(reminders.sweep()).toBe(2)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0][0]).toBe('Upcoming events')
    // A second sweep must be quiet: `reminded` guards repeats.
    expect(reminders.sweep()).toBe(0)
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('names the event when a single reminder is due', () => {
    const notify = vi.fn()
    const reminders = createCalendarReminders({ dao, notify, now: () => NOW })
    makeServiceWithEvent({})
    reminders.sweep()
    expect(notify.mock.calls[0][1]).toContain('Standup')
  })

  it('consumes reminders silently for cancelled or already-over events', () => {
    const notify = vi.fn()
    const reminders = createCalendarReminders({ dao, notify, now: () => NOW })
    makeServiceWithEvent({ status: 'cancelled' })
    makeServiceWithEvent({ start_ms: NOW - 3600_000, end_ms: NOW - 1800_000 })

    expect(reminders.sweep()).toBe(2)
    expect(notify).not.toHaveBeenCalled()
    expect(dao.calendar.dueReminders(NOW)).toHaveLength(0)
  })

  it('leaves future reminders alone', () => {
    const notify = vi.fn()
    const reminders = createCalendarReminders({ dao, notify, now: () => NOW })
    makeServiceWithEvent({ remind_at: NOW + 3600_000 })
    expect(reminders.sweep()).toBe(0)
    expect(notify).not.toHaveBeenCalled()
  })

  it('phrases an all-day reminder by day, not by clock', () => {
    const row = dao.calendar.create({
      account_id: accountId,
      title: 'Offsite',
      start_ms: NOW,
      end_ms: NOW + 86_400_000,
      all_day: 1
    })
    const stored = dao.calendar.get(row)
    expect(stored).toBeTruthy()
    // Same-day all-day: "today", not a clock time a wall calendar can't show.
    expect(reminderText(stored!, NOW)).toBe('Offsite — all day today')
  })
})
