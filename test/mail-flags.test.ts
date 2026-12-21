import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { createMailFlags, type MailFlags } from '../src/main/mail/flags'
import type { FlagChange } from '../src/main/mail/outbox'
import type { MailFlagsEvent } from '../src/shared/ipc'

// The read/star flag service (#32) over a real node:sqlite DAO, with the outbox enqueue and the
// `mail:flags` push both faked — so the three moves (optimistic local write → push → queued STORE)
// are asserted directly. The IMAP STORE itself lives on the sync manager (sync-manager.test.ts).

let raw: DatabaseSync
let dao: Dao
let accountId: number
let folderId: number
let enqueued: Array<{ accountId: number; change: FlagChange }>
let events: MailFlagsEvent[]
let flags: MailFlags

function makeMessage(fields: { seen?: number; flagged?: number; uid?: number | null }): number {
  return dao.messages.create({
    account_id: accountId,
    folder_id: folderId,
    uid: fields.uid === undefined ? 7 : fields.uid,
    seen: fields.seen ?? 0,
    flagged: fields.flagged ?? 0
  })
}

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema005) // adds the answered/deleted flag columns (#83)
  dao = createDao(raw as unknown as Database)
  accountId = dao.accounts.create({ email: 'me@x.com', provider: 'imap', auth_type: 'password' })
  folderId = dao.folders.create({ account_id: accountId, name: 'INBOX' })
  enqueued = []
  events = []
  flags = createMailFlags({
    dao,
    outbox: { enqueueFlag: (accountId, change) => enqueued.push({ accountId, change }) },
    emit: (event) => events.push(event)
  })
})

const seenOf = (id: number): number => dao.messages.get(id)!.seen
const flaggedOf = (id: number): number => dao.messages.get(id)!.flagged

describe('createMailFlags.setFlags', () => {
  it('marks read: local write + push + a \\Seen STORE against the pre-change state', () => {
    const id = makeMessage({ seen: 0 })
    flags.setFlags(id, { seen: true })

    expect(seenOf(id)).toBe(1) // optimistic local write
    expect(events).toEqual([{ messageId: id, seen: true, flagged: false }])
    expect(enqueued).toEqual([
      { accountId, change: { folder: 'INBOX', uid: 7, add: ['\\Seen'], remove: [] } }
    ])
  })

  it('stars a message: adds \\Flagged, leaving seen untouched', () => {
    const id = makeMessage({ seen: 1, flagged: 0 })
    flags.setFlags(id, { flagged: true })

    expect(flaggedOf(id)).toBe(1)
    expect(seenOf(id)).toBe(1) // untouched
    expect(events).toEqual([{ messageId: id, seen: true, flagged: true }])
    expect(enqueued[0].change).toEqual({ folder: 'INBOX', uid: 7, add: ['\\Flagged'], remove: [] })
  })

  it('marks unread: removes \\Seen', () => {
    const id = makeMessage({ seen: 1 })
    flags.setFlags(id, { seen: false })

    expect(seenOf(id)).toBe(0)
    expect(enqueued[0].change).toEqual({ folder: 'INBOX', uid: 7, add: [], remove: ['\\Seen'] })
  })

  it('unstars: removes \\Flagged', () => {
    const id = makeMessage({ flagged: 1 })
    flags.setFlags(id, { flagged: false })

    expect(flaggedOf(id)).toBe(0)
    expect(enqueued[0].change).toEqual({ folder: 'INBOX', uid: 7, add: [], remove: ['\\Flagged'] })
  })

  it('applies a combined read+star change as a single STORE', () => {
    const id = makeMessage({ seen: 0, flagged: 0 })
    flags.setFlags(id, { seen: true, flagged: true })

    expect(enqueued[0].change).toEqual({
      folder: 'INBOX',
      uid: 7,
      add: ['\\Seen', '\\Flagged'],
      remove: []
    })
  })

  it('is a no-op when the desired state already matches (idempotent)', () => {
    const id = makeMessage({ seen: 1, flagged: 0 })
    flags.setFlags(id, { seen: true }) // already read

    expect(events).toEqual([])
    expect(enqueued).toEqual([])
  })

  it('skips a UID-less message — a draft has no server read-state to track', () => {
    const id = makeMessage({ seen: 0, uid: null })
    flags.setFlags(id, { seen: true })

    expect(seenOf(id)).toBe(0) // not touched
    expect(events).toEqual([])
    expect(enqueued).toEqual([])
  })

  it('is a no-op for an unknown message', () => {
    flags.setFlags(999, { seen: true })
    expect(events).toEqual([])
    expect(enqueued).toEqual([])
  })
})
