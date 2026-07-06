import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import schema006 from '../src/main/db/migrations/006_messages_fts.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { buildMatchQuery } from '../src/main/mail/search'

// FTS5 search (#33). node:sqlite ships FTS5 (proven at import time by the CREATE VIRTUAL
// TABLE in schema006 not throwing), so the whole query path — MATCH, bm25 ranking, snippet
// highlight, the external-content triggers — runs against a real engine here. better-sqlite3
// (Electron ABI) is covered separately by scripts/db-smoke.mjs. buildMatchQuery is pure and
// tested directly. Schema comes from the shipped .sql so tests can't drift from production DDL.

let raw: DatabaseSync
let dao: Dao

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema005) // messages.answered / messages.deleted — search excludes deleted rows
  raw.exec(schema006) // messages_fts virtual table + AI/AU/AD triggers
  dao = createDao(raw as unknown as Database)
})

function seedAccount(email = 'a@x.com'): number {
  return dao.accounts.create({ email, provider: 'imap', auth_type: 'password' })
}
function seedFolder(accountId: number, name = 'INBOX'): number {
  return dao.folders.create({ account_id: accountId, name })
}

describe('buildMatchQuery', () => {
  it('quotes each whitespace-separated term as a prefix query and ANDs them', () => {
    expect(buildMatchQuery('hello world')).toBe('"hello"* "world"*')
    expect(buildMatchQuery('  spaced   out  ')).toBe('"spaced"* "out"*')
  })

  it('returns null when there is no searchable term', () => {
    expect(buildMatchQuery('')).toBeNull()
    expect(buildMatchQuery('   ')).toBeNull()
  })

  it('escapes embedded double quotes so the term stays a literal', () => {
    expect(buildMatchQuery('a"b')).toBe('"a""b"*')
  })

  it('neutralises FTS5 operators — they become literal terms, not syntax', () => {
    // Without quoting, `OR`/`NEAR`/`*` would change the query shape or raise a syntax error.
    expect(buildMatchQuery('foo OR bar')).toBe('"foo"* "OR"* "bar"*')
    expect(buildMatchQuery('a* b:c')).toBe('"a*"* "b:c"*')
  })
})

describe('messages.search', () => {
  const match = (q: string): string => {
    const m = buildMatchQuery(q)
    if (m == null) throw new Error('unexpected empty query in test')
    return m
  }

  it('finds messages by subject and body, ranking more-relevant hits first (bm25)', () => {
    const acc = seedAccount()
    const folder = seedFolder(acc)
    // Same date so bm25 (not the date tie-break) decides order. m1 matches 3×, m2 once.
    const m1 = dao.messages.create({
      account_id: acc,
      folder_id: folder,
      uid: 1,
      date: 1000,
      subject: 'alpha alpha',
      body_text: 'alpha figures'
    })
    const m2 = dao.messages.create({
      account_id: acc,
      folder_id: folder,
      uid: 2,
      date: 1000,
      subject: 'unrelated',
      body_text: 'one alpha mention'
    })

    const results = dao.messages.search(match('alpha'))
    expect(results.map((r) => r.id)).toEqual([m1, m2])
  })

  it('returns a <mark>-highlighted snippet for each hit', () => {
    const acc = seedAccount()
    const folder = seedFolder(acc)
    dao.messages.create({
      account_id: acc,
      folder_id: folder,
      uid: 1,
      subject: 'Quarterly invoice',
      body_text: 'payment due'
    })

    const [hit] = dao.messages.search(match('invoice'))
    expect(hit.highlight).toContain('<mark>')
    expect(hit.highlight.toLowerCase()).toContain('invoice')
  })

  it('matches a prefix (partial word)', () => {
    const acc = seedAccount()
    const folder = seedFolder(acc)
    dao.messages.create({
      account_id: acc,
      folder_id: folder,
      uid: 1,
      subject: 'Meeting notes',
      body_text: 'agenda'
    })
    expect(dao.messages.search(match('meet'))).toHaveLength(1)
  })

  it('treats a punctuation-only query as no match, never a syntax error (injection-safe)', () => {
    const acc = seedAccount()
    const folder = seedFolder(acc)
    dao.messages.create({ account_id: acc, folder_id: folder, uid: 1, subject: 'real content' })
    // '!@#$%' has no word tokens; buildMatchQuery still yields a well-formed MATCH that FTS5
    // resolves to zero rows rather than throwing — so it can't surface to the renderer as an error.
    const m = buildMatchQuery('!@#$%')
    expect(m).not.toBeNull()
    expect(dao.messages.search(m as string)).toEqual([])
  })

  describe('filters', () => {
    it('narrows to one account', () => {
      const a = seedAccount('a@x.com')
      const b = seedAccount('b@x.com')
      const fa = seedFolder(a)
      const fb = seedFolder(b)
      dao.messages.create({ account_id: a, folder_id: fa, uid: 1, subject: 'shared topic' })
      dao.messages.create({ account_id: b, folder_id: fb, uid: 1, subject: 'shared topic' })

      const results = dao.messages.search(match('shared'), { accountId: a })
      expect(results).toHaveLength(1)
      expect(results[0].account_id).toBe(a)
    })

    it('narrows to one folder', () => {
      const acc = seedAccount()
      const inbox = seedFolder(acc, 'INBOX')
      const archive = seedFolder(acc, 'Archive')
      dao.messages.create({ account_id: acc, folder_id: inbox, uid: 1, subject: 'topic here' })
      dao.messages.create({ account_id: acc, folder_id: archive, uid: 1, subject: 'topic here' })

      const results = dao.messages.search(match('topic'), { folderId: archive })
      expect(results.map((r) => r.id)).toHaveLength(1)
    })

    it('narrows by an inclusive date range', () => {
      const acc = seedAccount()
      const folder = seedFolder(acc)
      dao.messages.create({
        account_id: acc,
        folder_id: folder,
        uid: 1,
        date: 100,
        subject: 'ping'
      })
      dao.messages.create({
        account_id: acc,
        folder_id: folder,
        uid: 2,
        date: 200,
        subject: 'ping'
      })
      dao.messages.create({
        account_id: acc,
        folder_id: folder,
        uid: 3,
        date: 300,
        subject: 'ping'
      })

      const results = dao.messages.search(match('ping'), { dateFrom: 150, dateTo: 250 })
      expect(results.map((r) => r.date)).toEqual([200])
    })

    it('narrows to messages with attachments', () => {
      const acc = seedAccount()
      const folder = seedFolder(acc)
      dao.messages.create({
        account_id: acc,
        folder_id: folder,
        uid: 1,
        subject: 'report',
        has_attachments: 1
      })
      dao.messages.create({ account_id: acc, folder_id: folder, uid: 2, subject: 'report' })

      const results = dao.messages.search(match('report'), { hasAttachments: true })
      expect(results).toHaveLength(1)
      expect(results[0].has_attachments).toBe(1)
    })

    it('excludes locally-deleted messages', () => {
      const acc = seedAccount()
      const folder = seedFolder(acc)
      dao.messages.create({
        account_id: acc,
        folder_id: folder,
        uid: 1,
        subject: 'gone',
        deleted: 1
      })
      expect(dao.messages.search(match('gone'))).toHaveLength(0)
    })

    it('caps the result set at the given limit', () => {
      const acc = seedAccount()
      const folder = seedFolder(acc)
      for (let i = 0; i < 5; i++) {
        dao.messages.create({
          account_id: acc,
          folder_id: folder,
          uid: i + 1,
          subject: 'bulk item'
        })
      }
      expect(dao.messages.search(match('bulk'), {}, 3)).toHaveLength(3)
    })
  })

  describe('incremental indexing via the external-content triggers', () => {
    it('indexes a newly inserted message (AI trigger)', () => {
      const acc = seedAccount()
      const folder = seedFolder(acc)
      expect(dao.messages.search(match('fresh'))).toHaveLength(0)
      dao.messages.create({ account_id: acc, folder_id: folder, uid: 1, subject: 'fresh arrival' })
      expect(dao.messages.search(match('fresh'))).toHaveLength(1)
    })

    it('re-indexes when an indexed column changes (AU trigger), e.g. the lazy body fetch', () => {
      const acc = seedAccount()
      const folder = seedFolder(acc)
      const id = dao.messages.create({
        account_id: acc,
        folder_id: folder,
        uid: 1,
        subject: 'ticket',
        body_text: 'placeholder'
      })
      expect(dao.messages.search(match('placeholder'))).toHaveLength(1)

      dao.messages.update(id, { body_text: 'the resolved answer' })
      expect(dao.messages.search(match('placeholder'))).toHaveLength(0)
      expect(dao.messages.search(match('resolved'))).toHaveLength(1)
    })

    it('leaves the index untouched on a flag-only update (no re-index churn)', () => {
      const acc = seedAccount()
      const folder = seedFolder(acc)
      const id = dao.messages.create({
        account_id: acc,
        folder_id: folder,
        uid: 1,
        subject: 'keeper'
      })
      dao.messages.update(id, { seen: 1 }) // not an indexed column — must not disturb the match
      expect(dao.messages.search(match('keeper'))).toHaveLength(1)
    })

    it('drops a deleted message from the index (AD trigger)', () => {
      const acc = seedAccount()
      const folder = seedFolder(acc)
      const id = dao.messages.create({
        account_id: acc,
        folder_id: folder,
        uid: 1,
        subject: 'temporary'
      })
      expect(dao.messages.search(match('temporary'))).toHaveLength(1)
      dao.messages.remove(id)
      expect(dao.messages.search(match('temporary'))).toHaveLength(0)
    })
  })
})
