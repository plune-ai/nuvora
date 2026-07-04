import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import type { Attachment, ParsedMail } from 'mailparser'
import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema003 from '../src/main/db/migrations/003_folder_sync_state.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import {
  createFsAttachmentStore,
  ensureBody,
  makeSnippet,
  matchAttachment,
  parsedToBodyPatch,
  storeBody,
  type AttachmentStore,
  type BodyClient
} from '../src/main/sync/bodies'

// node:sqlite substitution (better-sqlite3 can't load under Vitest); schema straight from
// the shipped migration SQL — the same harness as sync-messages.test.ts.

let raw: DatabaseSync
let dao: Dao
let accountId: number
let folderId: number

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema003)
  dao = createDao(raw as unknown as Database)
  accountId = dao.accounts.create({ email: 'a@x.com', provider: 'imap', auth_type: 'password' })
  folderId = dao.folders.create({ account_id: accountId, name: 'INBOX' })
})

/** A recording AttachmentStore: no fs, deterministic path per row. */
function fakeStore(): AttachmentStore & { saved: Array<{ id: number; bytes: Buffer }> } {
  const saved: Array<{ id: number; bytes: Buffer }> = []
  return {
    saved,
    save: (
      _accountId: number,
      messageId: number,
      attachmentId: number,
      content: Buffer
    ): string => {
      saved.push({ id: attachmentId, bytes: content })
      return `/store/${messageId}/${attachmentId}`
    }
  }
}

/** A parsed-mail stub with the required fields filled; `over` replaces any of them. */
function parsed(over: Partial<ParsedMail> = {}): ParsedMail {
  return {
    attachments: [],
    html: false,
    headers: new Map(),
    headerLines: [],
    ...over
  } as ParsedMail
}

/** A mailparser attachment stub with required fields filled; `over` replaces any of them. */
function att(over: Partial<Attachment>): Attachment {
  return {
    type: 'attachment',
    content: Buffer.from(''),
    contentType: 'application/octet-stream',
    contentDisposition: 'attachment',
    headers: new Map(),
    headerLines: [],
    checksum: '',
    size: 0,
    related: false,
    ...over
  } as Attachment
}

describe('makeSnippet', () => {
  it('collapses whitespace and clips to 200 chars', () => {
    expect(makeSnippet('  hello\n\t world  ')).toBe('hello world')
    expect(makeSnippet('x'.repeat(500))).toHaveLength(200)
  })
  it('returns null for empty or missing text', () => {
    expect(makeSnippet(undefined)).toBeNull()
    expect(makeSnippet('   ')).toBeNull()
  })
})

describe('parsedToBodyPatch', () => {
  it('maps text/html and marks body_fetched', () => {
    expect(parsedToBodyPatch(parsed({ text: 'Hi there', html: '<p>Hi</p>' }))).toEqual({
      body_text: 'Hi there',
      body_html: '<p>Hi</p>',
      snippet: 'Hi there',
      body_fetched: 1
    })
  })
  it('nulls an absent html body (mailparser returns false)', () => {
    expect(parsedToBodyPatch(parsed({ text: 'plain only', html: false }))).toMatchObject({
      body_html: null,
      body_text: 'plain only'
    })
  })
})

describe('matchAttachment', () => {
  it('matches by Content-ID, then filename (encoded/decoded size is ignored), else undefined', () => {
    const id = dao.messages.create({ account_id: accountId, folder_id: folderId, uid: 10 })
    dao.attachments.create({ message_id: id, content_id: '<logo@x>', part_id: '2', size: 10 })
    // #79 records the *encoded* size (6800); mailparser reports a smaller *decoded* size.
    dao.attachments.create({ message_id: id, filename: 'report.pdf', part_id: '3', size: 6800 })
    const rows = dao.attachments.listByMessage(id)

    expect(matchAttachment({ contentId: '<logo@x>', filename: undefined }, rows)?.content_id).toBe(
      '<logo@x>'
    )
    // Matched on filename despite the row's size differing from any decoded length.
    expect(matchAttachment({ contentId: undefined, filename: 'report.pdf' }, rows)?.part_id).toBe(
      '3'
    )
    expect(matchAttachment({ contentId: undefined, filename: 'nope.txt' }, rows)).toBeUndefined()
  })
})

describe('storeBody', () => {
  it('writes body columns and flips body_fetched', () => {
    const id = dao.messages.create({ account_id: accountId, folder_id: folderId, uid: 10 })
    storeBody(
      dao,
      fakeStore(),
      { id, account_id: accountId, uid: 10, body_fetched: 0 },
      parsed({ text: 'Hello', html: '<b>Hello</b>' })
    )

    expect(dao.messages.get(id)).toMatchObject({
      body_text: 'Hello',
      body_html: '<b>Hello</b>',
      snippet: 'Hello',
      body_fetched: 1
    })
  })

  it('saves a real attachment and records storage_path, skipping inline cid parts', () => {
    const id = dao.messages.create({ account_id: accountId, folder_id: folderId, uid: 10 })
    const cidRow = dao.attachments.create({
      message_id: id,
      content_id: '<logo@x>',
      part_id: '2',
      mime_type: 'image/png'
    })
    const pdfRow = dao.attachments.create({
      message_id: id,
      filename: 'report.pdf',
      part_id: '3',
      size: 5000
    })
    const store = fakeStore()

    storeBody(
      dao,
      store,
      { id, account_id: accountId, uid: 10, body_fetched: 0 },
      parsed({
        text: 'see attached',
        attachments: [
          att({ related: true, contentId: '<logo@x>', content: Buffer.from('PNG'), size: 3 }),
          att({ related: false, filename: 'report.pdf', content: Buffer.from('PDF'), size: 5000 })
        ]
      })
    )

    // Only the real attachment is written; the inline cid part is left null.
    expect(store.saved).toEqual([{ id: pdfRow, bytes: Buffer.from('PDF') }])
    expect(dao.attachments.get(pdfRow)!.storage_path).toBe(`/store/${id}/${pdfRow}`)
    expect(dao.attachments.get(cidRow)!.storage_path).toBeNull()
  })
})

describe('ensureBody', () => {
  it('skips the fetch when the body is already cached', async () => {
    let calls = 0
    const c: BodyClient = {
      fetchOne: async () => {
        calls++
        return false
      }
    }
    const done = await ensureBody(c, dao, fakeStore(), {
      id: 1,
      account_id: accountId,
      uid: 10,
      body_fetched: 1
    })
    expect(done).toBe(false)
    expect(calls).toBe(0)
  })

  it('skips when the message has no UID', async () => {
    let calls = 0
    const c: BodyClient = {
      fetchOne: async () => {
        calls++
        return false
      }
    }
    const done = await ensureBody(c, dao, fakeStore(), {
      id: 1,
      account_id: accountId,
      uid: null,
      body_fetched: 0
    })
    expect(done).toBe(false)
    expect(calls).toBe(0)
  })

  it('fetches, parses with mailparser, and caches body + attachment', async () => {
    const id = dao.messages.create({ account_id: accountId, folder_id: folderId, uid: 10 })
    const pdfRow = dao.attachments.create({ message_id: id, filename: 'report.pdf', part_id: '3' })
    const store = fakeStore()

    const rawEmail = [
      'From: Alice <alice@x.com>',
      'To: Bob <bob@x.com>',
      'Subject: Hello',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="BOUND"',
      '',
      '--BOUND',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Hello   world',
      '',
      '--BOUND',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>Hello <b>world</b></p>',
      '',
      '--BOUND',
      'Content-Type: application/pdf; name="report.pdf"',
      'Content-Disposition: attachment; filename="report.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('%PDF-1.4 fake').toString('base64'),
      '',
      '--BOUND--',
      ''
    ].join('\r\n')

    const client: BodyClient = { fetchOne: async () => ({ source: Buffer.from(rawEmail) }) }
    const done = await ensureBody(client, dao, store, {
      id,
      account_id: accountId,
      uid: 10,
      body_fetched: 0
    })

    expect(done).toBe(true)
    const row = dao.messages.get(id)!
    expect(row.body_fetched).toBe(1)
    expect(row.body_text).toContain('Hello')
    expect(row.body_html).toContain('<b>world</b>')
    expect(row.snippet).toContain('Hello')
    // The pdf bytes were written and linked back onto the #79 row.
    expect(store.saved).toHaveLength(1)
    expect(store.saved[0].bytes.toString()).toContain('%PDF-1.4 fake')
    expect(dao.attachments.get(pdfRow)!.storage_path).toBe(`/store/${id}/${pdfRow}`)
  })
})

describe('createFsAttachmentStore', () => {
  it('writes bytes under <baseDir>/attachments/<acct>/<msg>/<id> and returns the path', () => {
    const base = mkdtempSync(join(tmpdir(), 'nuvora-bodies-'))
    try {
      const store = createFsAttachmentStore(base)
      const path = store.save(7, 42, 99, Buffer.from('bytes-here'))
      expect(path).toBe(join(base, 'attachments', '7', '42', '99'))
      expect(readFileSync(path).toString()).toBe('bytes-here')
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
})
