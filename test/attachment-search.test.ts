import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import schema006 from '../src/main/db/migrations/006_messages_fts.sql?raw'
import schema007 from '../src/main/db/migrations/007_attachments_fts.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { buildMatchQuery } from '../src/main/mail/search'

// Attachment FTS5 search (#34). Mirrors test/search.test.ts: node:sqlite ships FTS5, so the whole
// query path — MATCH over filename/mime_type, bm25 ranking, the message JOIN, the external-content
// triggers — runs against a real engine here (better-sqlite3 / Electron ABI is covered by
// scripts/db-smoke.mjs). buildMatchQuery is the same injection-safe sanitiser as #33.

let raw: DatabaseSync
let dao: Dao
let uid = 0

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema005) // messages.deleted — attachment search excludes deleted messages
  raw.exec(schema006) // messages_fts (production applies it before v7; harmless here)
  raw.exec(schema007) // attachments_fts virtual table + AI/AU/AD triggers
  dao = createDao(raw as unknown as Database)
  uid = 0
})

function seedAccount(email = 'a@x.com'): number {
  return dao.accounts.create({ email, provider: 'imap', auth_type: 'password' })
}
function seedFolder(accountId: number, name = 'INBOX'): number {
  return dao.folders.create({ account_id: accountId, name })
}
function seedMessage(
  accountId: number,
  folderId: number,
  extra: Record<string, unknown> = {}
): number {
  return dao.messages.create({ account_id: accountId, folder_id: folderId, uid: ++uid, ...extra })
}

const match = (q: string): string => {
  const m = buildMatchQuery(q)
  if (m == null) throw new Error('unexpected empty query in test')
  return m
}

describe('attachments.search', () => {
  it('finds an attachment by filename and returns its message context', () => {
    const acc = seedAccount()
    const folder = seedFolder(acc)
    const mid = seedMessage(acc, folder, { subject: 'Q3 numbers', from_name: 'Ann' })
    dao.attachments.create({
      message_id: mid,
      filename: 'quarterly-report.pdf',
      mime_type: 'application/pdf'
    })

    const [hit] = dao.attachments.search(match('report'))
    expect(hit).toMatchObject({
      message_id: mid,
      filename: 'quarterly-report.pdf',
      account_id: acc,
      subject: 'Q3 numbers',
      from_name: 'Ann'
    })
  })

  it('matches by MIME type', () => {
    const acc = seedAccount()
    const folder = seedFolder(acc)
    const mid = seedMessage(acc, folder)
    // No "png" in the filename — the hit comes from the MIME type tokenizing to image/png.
    dao.attachments.create({ message_id: mid, filename: 'photo', mime_type: 'image/png' })

    expect(dao.attachments.search(match('png'))).toHaveLength(1)
  })

  it('matches a filename prefix (partial word)', () => {
    const acc = seedAccount()
    const folder = seedFolder(acc)
    const mid = seedMessage(acc, folder)
    dao.attachments.create({
      message_id: mid,
      filename: 'invoice.pdf',
      mime_type: 'application/pdf'
    })

    expect(dao.attachments.search(match('inv'))).toHaveLength(1)
  })

  it('orders the newer message first on equal relevance (date tie-break)', () => {
    const acc = seedAccount()
    const folder = seedFolder(acc)
    const older = seedMessage(acc, folder, { date: 100 })
    const newer = seedMessage(acc, folder, { date: 200 })
    dao.attachments.create({ message_id: older, filename: 'contract.pdf' })
    dao.attachments.create({ message_id: newer, filename: 'contract.pdf' })

    expect(dao.attachments.search(match('contract')).map((r) => r.date)).toEqual([200, 100])
  })

  it('excludes unnamed inline parts (a cid signature logo)', () => {
    const acc = seedAccount()
    const folder = seedFolder(acc)
    const mid = seedMessage(acc, folder)
    // A named PNG attachment and an unnamed inline cid PNG — only the named one is a searchable file.
    dao.attachments.create({ message_id: mid, filename: 'diagram.png', mime_type: 'image/png' })
    dao.attachments.create({
      message_id: mid,
      filename: null,
      mime_type: 'image/png',
      content_id: 'logo@x'
    })

    const hits = dao.attachments.search(match('png'))
    expect(hits).toHaveLength(1)
    expect(hits[0].filename).toBe('diagram.png')
  })

  it('excludes attachments of locally-deleted messages', () => {
    const acc = seedAccount()
    const folder = seedFolder(acc)
    const mid = seedMessage(acc, folder, { deleted: 1 })
    dao.attachments.create({ message_id: mid, filename: 'gone.pdf' })

    expect(dao.attachments.search(match('gone'))).toHaveLength(0)
  })

  it('reports downloaded state via has_file', () => {
    const acc = seedAccount()
    const folder = seedFolder(acc)
    const mid = seedMessage(acc, folder)
    dao.attachments.create({
      message_id: mid,
      filename: 'saved.pdf',
      storage_path: '/tmp/saved.pdf'
    })
    dao.attachments.create({ message_id: mid, filename: 'pending.pdf', storage_path: null })

    const byName = Object.fromEntries(
      dao.attachments.search(match('pdf')).map((r) => [r.filename, r.has_file])
    )
    expect(byName['saved.pdf']).toBe(1)
    expect(byName['pending.pdf']).toBe(0)
  })

  it('treats a punctuation-only query as no match, never a syntax error (injection-safe)', () => {
    const acc = seedAccount()
    const folder = seedFolder(acc)
    const mid = seedMessage(acc, folder)
    dao.attachments.create({ message_id: mid, filename: 'real.pdf' })
    const m = buildMatchQuery('!@#$%')
    expect(m).not.toBeNull()
    expect(dao.attachments.search(m as string)).toEqual([])
  })

  describe('filters', () => {
    it('narrows to one account', () => {
      const a = seedAccount('a@x.com')
      const b = seedAccount('b@x.com')
      const fa = seedFolder(a)
      const fb = seedFolder(b)
      dao.attachments.create({ message_id: seedMessage(a, fa), filename: 'shared.pdf' })
      dao.attachments.create({ message_id: seedMessage(b, fb), filename: 'shared.pdf' })

      const hits = dao.attachments.search(match('shared'), { accountId: a })
      expect(hits).toHaveLength(1)
      expect(hits[0].account_id).toBe(a)
    })

    it('narrows to one folder', () => {
      const acc = seedAccount()
      const inbox = seedFolder(acc, 'INBOX')
      const archive = seedFolder(acc, 'Archive')
      dao.attachments.create({ message_id: seedMessage(acc, inbox), filename: 'topic.pdf' })
      dao.attachments.create({ message_id: seedMessage(acc, archive), filename: 'topic.pdf' })

      expect(dao.attachments.search(match('topic'), { folderId: archive })).toHaveLength(1)
    })

    it('narrows by an inclusive date range on the containing message', () => {
      const acc = seedAccount()
      const folder = seedFolder(acc)
      dao.attachments.create({
        message_id: seedMessage(acc, folder, { date: 100 }),
        filename: 'x.pdf'
      })
      dao.attachments.create({
        message_id: seedMessage(acc, folder, { date: 200 }),
        filename: 'x.pdf'
      })
      dao.attachments.create({
        message_id: seedMessage(acc, folder, { date: 300 }),
        filename: 'x.pdf'
      })

      const hits = dao.attachments.search(match('x'), { dateFrom: 150, dateTo: 250 })
      expect(hits.map((r) => r.date)).toEqual([200])
    })

    it('caps the result set at the given limit', () => {
      const acc = seedAccount()
      const folder = seedFolder(acc)
      for (let i = 0; i < 5; i++) {
        dao.attachments.create({ message_id: seedMessage(acc, folder), filename: `bulk-${i}.pdf` })
      }
      expect(dao.attachments.search(match('bulk'), {}, 3)).toHaveLength(3)
    })
  })

  describe('incremental indexing via the external-content triggers', () => {
    it('indexes a newly inserted attachment (AI trigger)', () => {
      const acc = seedAccount()
      const folder = seedFolder(acc)
      const mid = seedMessage(acc, folder)
      expect(dao.attachments.search(match('fresh'))).toHaveLength(0)
      dao.attachments.create({ message_id: mid, filename: 'fresh.pdf' })
      expect(dao.attachments.search(match('fresh'))).toHaveLength(1)
    })

    it('drops a deleted attachment from the index (AD trigger)', () => {
      const acc = seedAccount()
      const folder = seedFolder(acc)
      const mid = seedMessage(acc, folder)
      const aid = dao.attachments.create({ message_id: mid, filename: 'temp.pdf' })
      expect(dao.attachments.search(match('temp'))).toHaveLength(1)
      dao.attachments.remove(aid)
      expect(dao.attachments.search(match('temp'))).toHaveLength(0)
    })

    it('drops all of a message’s attachments on removeByMessage (the sweep’s replace path)', () => {
      const acc = seedAccount()
      const folder = seedFolder(acc)
      const mid = seedMessage(acc, folder)
      dao.attachments.create({ message_id: mid, filename: 'a.pdf' })
      dao.attachments.create({ message_id: mid, filename: 'b.pdf' })
      expect(dao.attachments.search(match('pdf'))).toHaveLength(2)
      dao.attachments.removeByMessage(mid)
      expect(dao.attachments.search(match('pdf'))).toHaveLength(0)
    })
  })
})
