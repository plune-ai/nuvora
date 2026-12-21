import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import type { NewMessage } from '../src/main/db/models'
import {
  groupMessages,
  normalizeSubject,
  parseReferences,
  rebuildThreads,
  stripMessageId,
  type ThreadInput
} from '../src/main/sync/threading'

// groupMessages is pure (no DB); rebuildThreads uses the node:sqlite harness — the same
// substitution as sync-messages/sync-bodies (better-sqlite3 can't load under Vitest).

const DAY = 24 * 60 * 60 * 1000

/** A ThreadInput with sane defaults; `over` replaces any field. */
function m(over: Partial<ThreadInput> & { id: number }): ThreadInput {
  return {
    message_id: null,
    in_reply_to: null,
    reference_ids: null,
    subject: null,
    date: null,
    seen: 0,
    ...over
  }
}

/** Sort components (and their ids) so assertions ignore ordering. */
function norm(components: number[][]): number[][] {
  return components.map((c) => [...c].sort((a, b) => a - b)).sort((a, b) => a[0] - b[0])
}

describe('normalizeSubject', () => {
  it('strips repeated reply/forward prefixes, numbered variants, case, whitespace', () => {
    expect(normalizeSubject('Re: Hello')).toBe('hello')
    expect(normalizeSubject('RE: Re: Fwd:  Weekly  Report')).toBe('weekly report')
    expect(normalizeSubject('Fw: [list] Ping')).toBe('[list] ping')
    expect(normalizeSubject('Re[2]: Aw: Sv: Deal')).toBe('deal')
  })
  it('is empty for null/blank', () => {
    expect(normalizeSubject(null)).toBe('')
    expect(normalizeSubject('   ')).toBe('')
  })
})

describe('stripMessageId / parseReferences', () => {
  it('strips angle brackets and whitespace', () => {
    expect(stripMessageId('  <a@b>  ')).toBe('a@b')
    expect(stripMessageId('<>')).toBeNull()
    expect(stripMessageId(null)).toBeNull()
  })
  it('splits a References value into normalized ids', () => {
    expect(parseReferences('<a@b>  <c@d>\n<e@f>')).toEqual(['a@b', 'c@d', 'e@f'])
    expect(parseReferences(null)).toEqual([])
  })
})

describe('groupMessages', () => {
  it('threads a reply chain by In-Reply-To', () => {
    const msgs = [
      m({ id: 1, message_id: '<a@x>' }),
      m({ id: 2, message_id: '<b@x>', in_reply_to: '<a@x>' }),
      m({ id: 3, message_id: '<c@x>', in_reply_to: '<b@x>' })
    ]
    expect(norm(groupMessages(msgs))).toEqual([[1, 2, 3]])
  })

  it('threads by References even when the intermediate message is missing (JWZ)', () => {
    // B is not stored; C references both A and B — C still joins A's thread.
    const msgs = [
      m({ id: 1, message_id: '<a@x>' }),
      m({ id: 3, message_id: '<c@x>', in_reply_to: '<b@x>', reference_ids: '<a@x> <b@x>' })
    ]
    expect(norm(groupMessages(msgs))).toEqual([[1, 3]])
  })

  it('keeps unrelated messages in separate threads', () => {
    const msgs = [m({ id: 1, message_id: '<a@x>' }), m({ id: 2, message_id: '<b@x>' })]
    expect(norm(groupMessages(msgs))).toEqual([[1], [2]])
  })

  it('falls back to a normalized subject within the time window', () => {
    const msgs = [
      m({ id: 1, subject: 'Lunch?', date: 0 }),
      m({ id: 2, subject: 'Re: Lunch?', date: 3 * DAY }),
      m({ id: 3, subject: 'Re: Lunch?', date: 30 * DAY }) // >7d after #2 → a new thread
    ]
    expect(norm(groupMessages(msgs))).toEqual([[1, 2], [3]])
  })

  it('does not subject-merge different subjects', () => {
    const msgs = [m({ id: 1, subject: 'Alpha', date: 0 }), m({ id: 2, subject: 'Beta', date: DAY })]
    expect(norm(groupMessages(msgs))).toEqual([[1], [2]])
  })

  it('unites the same Message-ID seen in two folders (cross-folder dup)', () => {
    const msgs = [
      m({ id: 1, message_id: '<dup@x>' }), // INBOX copy
      m({ id: 2, message_id: '<dup@x>' }) // All Mail copy
    ]
    expect(norm(groupMessages(msgs))).toEqual([[1, 2]])
  })

  it('leaves subjectless singletons unmerged', () => {
    expect(norm(groupMessages([m({ id: 1 }), m({ id: 2 })]))).toEqual([[1], [2]])
  })
})

describe('rebuildThreads', () => {
  let raw: DatabaseSync
  let dao: Dao
  let accountId: number
  let inbox: number
  let archive: number

  beforeEach(() => {
    raw = new DatabaseSync(':memory:')
    raw.exec('PRAGMA foreign_keys = ON')
    raw.exec(schema001)
    dao = createDao(raw as unknown as Database)
    accountId = dao.accounts.create({ email: 'a@x.com', provider: 'imap', auth_type: 'password' })
    inbox = dao.folders.create({ account_id: accountId, name: 'INBOX' })
    archive = dao.folders.create({ account_id: accountId, name: 'Archive' })
  })

  const add = (folder: number, over: Partial<NewMessage>): number =>
    dao.messages.create({ account_id: accountId, folder_id: folder, ...over })

  it('groups a cross-folder reply chain into one thread with counts', () => {
    const a = add(inbox, { message_id: '<a@x>', subject: 'Hi', date: 1000, seen: 1 })
    const b = add(archive, {
      message_id: '<b@x>',
      in_reply_to: '<a@x>',
      subject: 'Re: Hi',
      date: 2000,
      seen: 0
    })
    expect(rebuildThreads(dao, accountId)).toEqual({ threads: 1, messages: 2 })

    const threads = dao.threads.listByAccount(accountId)
    expect(threads).toHaveLength(1)
    expect(threads[0]).toMatchObject({
      subject: 'Hi', // earliest message's subject
      last_message_at: 2000,
      message_count: 2,
      unread_count: 1
    })
    const tid = threads[0].id
    expect(dao.messages.get(a)!.thread_id).toBe(tid)
    expect(dao.messages.get(b)!.thread_id).toBe(tid)
  })

  it('is idempotent — re-running does not duplicate threads', () => {
    add(inbox, { message_id: '<a@x>', subject: 'One', date: 1000 })
    add(inbox, { message_id: '<b@x>', in_reply_to: '<a@x>', subject: 'Re: One', date: 2000 })
    add(inbox, { message_id: '<c@x>', subject: 'Two', date: 3000 })

    const first = rebuildThreads(dao, accountId)
    const second = rebuildThreads(dao, accountId)
    expect(second).toEqual(first)
    expect(first).toEqual({ threads: 2, messages: 3 })
    expect(dao.threads.listByAccount(accountId)).toHaveLength(2)
    for (const id of [1, 2, 3]) expect(dao.messages.get(id)!.thread_id).not.toBeNull()
  })
})
