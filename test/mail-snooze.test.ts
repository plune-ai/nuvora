import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import schema009 from '../src/main/db/migrations/009_message_snooze.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { createMailSnooze, type MailSnooze } from '../src/main/mail/snooze'
import type { MailRemovedEvent, MailUnsnoozedEvent } from '../src/shared/ipc'

// The snooze service (#36) over a real node:sqlite DAO, with both pushes and the OS notification
// faked and the clock frozen — so "hide now, come back at T" is asserted without waiting on a
// timer. Snooze has no IMAP counterpart, so unlike flags/labels there is no outbox to fake here.

let raw: DatabaseSync
let dao: Dao
let accountId: number
let folderId: number
let removed: MailRemovedEvent[]
let unsnoozed: MailUnsnoozedEvent[]
let notifications: Array<{ title: string; body: string }>
let clock: number
let snooze: MailSnooze

const NOW = 1_700_000_000_000
const HOUR = 3_600_000

// UIDs are unique per folder, so hand out a fresh one per message.
let nextUid = 1
function makeMessage(subject = 'Invoice'): number {
  return dao.messages.create({
    account_id: accountId,
    folder_id: folderId,
    uid: nextUid++,
    subject,
    date: NOW
  })
}
const snoozeUntilOf = (id: number): number | null => dao.messages.get(id)?.snooze_until ?? null

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema005)
  raw.exec(schema009) // messages.snooze_until
  dao = createDao(raw as unknown as Database)
  accountId = dao.accounts.create({ email: 'me@x.com', provider: 'imap', auth_type: 'password' })
  folderId = dao.folders.create({ account_id: accountId, name: 'INBOX' })
  removed = []
  unsnoozed = []
  notifications = []
  clock = NOW
  nextUid = 1
  snooze = createMailSnooze({
    dao,
    emitRemoved: (event) => removed.push(event),
    emitUnsnoozed: (event) => unsnoozed.push(event),
    notify: (title, body) => notifications.push({ title, body }),
    now: () => clock
  })
})

describe('createMailSnooze.snooze', () => {
  it('stores the return time and pushes the row out of the feed', () => {
    const id = makeMessage()
    snooze.snooze(id, NOW + HOUR)

    expect(snoozeUntilOf(id)).toBe(NOW + HOUR)
    // The feed drops the row via the same push a delete/archive uses.
    expect(removed).toEqual([{ messageId: id }])
    expect(unsnoozed).toEqual([])
  })

  it('hides the message from the inbox feed and its unread badge', () => {
    const id = makeMessage()
    dao.messages.update(id, { seen: 0 })
    expect(dao.messages.listInbox()).toHaveLength(1)
    expect(dao.messages.inboxUnreadByAccount()).toEqual([{ id: accountId, unread: 1 }])

    snooze.snooze(id, NOW + HOUR)

    expect(dao.messages.listInbox()).toEqual([])
    expect(dao.messages.inboxUnreadByAccount()).toEqual([]) // out of sight, out of the badge
  })

  it('refuses a time in the past — it would hide mail that only a sweep brings back', () => {
    const id = makeMessage()
    snooze.snooze(id, NOW - 1)

    expect(snoozeUntilOf(id)).toBeNull()
    expect(removed).toEqual([])
  })

  it('refuses a non-finite time', () => {
    const id = makeMessage()
    snooze.snooze(id, Number.NaN)
    snooze.snooze(id, Number.POSITIVE_INFINITY)

    expect(snoozeUntilOf(id)).toBeNull()
    expect(removed).toEqual([])
  })

  it('is a no-op for an unknown message', () => {
    snooze.snooze(9999, NOW + HOUR)
    expect(removed).toEqual([])
  })
})

describe('createMailSnooze.unsnooze', () => {
  it('clears the return time and pushes the message back', () => {
    const id = makeMessage()
    snooze.snooze(id, NOW + HOUR)
    snooze.unsnooze(id)

    expect(snoozeUntilOf(id)).toBeNull()
    expect(unsnoozed).toEqual([{ messageIds: [id] }])
    expect(dao.messages.listInbox()).toHaveLength(1) // back in the feed
    expect(notifications).toEqual([]) // an explicit un-snooze needs no notification
  })

  it('is a no-op for a message that is not snoozed', () => {
    const id = makeMessage()
    snooze.unsnooze(id)
    expect(unsnoozed).toEqual([])
  })
})

describe('createMailSnooze.sweep', () => {
  it('returns nothing and stays silent while nothing is due', () => {
    const id = makeMessage()
    snooze.snooze(id, NOW + HOUR)

    expect(snooze.sweep()).toBe(0)
    expect(snoozeUntilOf(id)).toBe(NOW + HOUR)
    expect(unsnoozed).toEqual([])
    expect(notifications).toEqual([])
  })

  it('wakes a message once its time arrives: clears, pushes and notifies with the subject', () => {
    const id = makeMessage('Invoice for April')
    snooze.snooze(id, NOW + HOUR)

    clock = NOW + HOUR // exactly due — the boundary counts as due
    expect(snooze.sweep()).toBe(1)

    expect(snoozeUntilOf(id)).toBeNull()
    expect(dao.messages.listInbox()).toHaveLength(1)
    expect(unsnoozed).toEqual([{ messageIds: [id] }])
    expect(notifications).toEqual([{ title: 'Snoozed mail is back', body: 'Invoice for April' }])
  })

  it('wakes every due message in one push and one notification, leaving later ones alone', () => {
    const first = makeMessage('One')
    const second = makeMessage('Two')
    const later = makeMessage('Later')
    snooze.snooze(first, NOW + HOUR)
    snooze.snooze(second, NOW + 2 * HOUR)
    snooze.snooze(later, NOW + 10 * HOUR)

    clock = NOW + 3 * HOUR
    expect(snooze.sweep()).toBe(2)

    expect(unsnoozed).toEqual([{ messageIds: [first, second] }])
    expect(notifications).toEqual([
      { title: 'Snoozed mail is back', body: '2 messages are back in your inbox.' }
    ])
    expect(snoozeUntilOf(later)).toBe(NOW + 10 * HOUR)
  })

  it('catches up on everything overdue after the app was closed', () => {
    const id = makeMessage()
    snooze.snooze(id, NOW + HOUR)

    clock = NOW + 30 * 24 * HOUR // a month later — the first sweep on next launch
    expect(snooze.sweep()).toBe(1)
    expect(dao.messages.listInbox()).toHaveLength(1)
  })

  it('leaves a deleted message asleep — no resurrection, no notification', () => {
    const id = makeMessage()
    snooze.snooze(id, NOW + HOUR)
    dao.messages.update(id, { deleted: 1 })

    clock = NOW + 2 * HOUR
    expect(snooze.sweep()).toBe(0)
    expect(notifications).toEqual([])
  })

  it('falls back to a placeholder when the woken message has no subject', () => {
    const id = dao.messages.create({ account_id: accountId, folder_id: folderId, uid: nextUid++ })
    snooze.snooze(id, NOW + HOUR)

    clock = NOW + 2 * HOUR
    snooze.sweep()

    expect(notifications[0].body).toBe('(no subject)')
  })
})
