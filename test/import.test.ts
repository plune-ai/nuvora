import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { createFsAttachmentStore } from '../src/main/sync/bodies'
import { IMPORT_FOLDER_NAME, importEmlFiles } from '../src/main/mail/import'

// The .eml import (#95/#234) exercises the whole write path against real fixtures:
// node:sqlite seeded from the shipped migrations, a real temp attachment store, and
// mailparser parsing actual .eml text. Only the parser's async nature is real-world;
// everything is offline and deterministic.

const EML_BASE = [
  'From: Alice <alice@x.com>',
  'To: Bob <bob@y.com>',
  'Subject: Project kickoff',
  'Date: Thu, 10 Sep 2026 10:00:00 +0000',
  'Message-ID: <m1@x.com>',
  '',
  'Hi Bob, kickoff on Friday.'
].join('\r\n')

const EML_REPLY = [
  'From: Bob <bob@y.com>',
  'To: Alice <alice@x.com>',
  'Subject: Re: Project kickoff',
  'Date: Thu, 10 Sep 2026 11:00:00 +0000',
  'Message-ID: <m2@y.com>',
  'In-Reply-To: <m1@x.com>',
  'References: <m1@x.com>',
  '',
  'See you Friday.'
].join('\r\n')

const EML_WITH_ATTACHMENT = [
  'From: Alice <alice@x.com>',
  'To: Bob <bob@y.com>',
  'Subject: Deck attached',
  'Date: Thu, 10 Sep 2026 12:00:00 +0000',
  'Message-ID: <m3@x.com>',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="BOUND"',
  '',
  '--BOUND',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'Deck is attached.',
  '--BOUND',
  'Content-Type: application/pdf; name="deck.pdf"',
  'Content-Disposition: attachment; filename="deck.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  'ZGVlayBieXRlcw==', // "deck bytes"
  '--BOUND--'
].join('\r\n')

let raw: DatabaseSync
let dao: Dao
let userData: string

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema005) // messages.deleted — the folder feed filters on it
  dao = createDao(raw as unknown as Database)
  userData = mkdtempSync(join(tmpdir(), 'nuvora-import-'))
})

afterEach(() => {
  // rmSync: the callback-flavoured `rm` from node:fs without a callback throws
  // asynchronously — an uncaught exception after the summary that turns CI red
  // even with every test passing (#235 follow-up).
  rmSync(userData, { recursive: true, force: true })
})

const deps = (): {
  dao: Dao
  attachmentStore: ReturnType<typeof createFsAttachmentStore>
} => ({ dao, attachmentStore: createFsAttachmentStore(userData) })

describe('importEmlFiles (#95/#234)', () => {
  it('creates an Imported folder and stores each file as a readable message', async () => {
    const acc = dao.accounts.create({ email: 'me@x.com', provider: 'imap', auth_type: 'password' })

    const result = await importEmlFiles(deps(), acc, [
      { name: 'a.eml', bytes: Buffer.from(EML_BASE) },
      { name: 'b.eml', bytes: Buffer.from(EML_REPLY) }
    ])

    expect(result.ok).toBe(true)
    expect(result.imported).toBe(2)
    expect(result.skipped).toBe(0)

    const folder = dao.folders.getByName(acc, IMPORT_FOLDER_NAME)
    expect(folder).toBeTruthy()
    expect(result.folderId).toBe(folder!.id)

    const rows = dao.messages.listFolder(folder!.id)
    expect(rows).toHaveLength(2)
    expect(rows[0].subject).toBe('Re: Project kickoff') // newest first
    const stored = dao.messages.get(rows[0].id)
    expect(stored?.body_text).toBe('See you Friday.')
    expect(stored?.from_address).toBe('bob@y.com')
  })

  it('threads a reply chain from two .eml files into one thread', async () => {
    const acc = dao.accounts.create({ email: 'me@x.com', provider: 'imap', auth_type: 'password' })
    const result = await importEmlFiles(deps(), acc, [
      { name: 'a.eml', bytes: Buffer.from(EML_BASE) },
      { name: 'b.eml', bytes: Buffer.from(EML_REPLY) }
    ])
    const rows = dao.messages.listFolder(result.folderId)
    const threadIds = new Set(rows.map((r) => r.thread_id))
    expect(threadIds.size).toBe(1) // In-Reply-To/References put them together
    expect(threadIds.has(null)).toBe(false)
  })

  it('stores real attachments for a message that carries them', async () => {
    const acc = dao.accounts.create({ email: 'me@x.com', provider: 'imap', auth_type: 'password' })
    const result = await importEmlFiles(deps(), acc, [
      { name: 'deck.eml', bytes: Buffer.from(EML_WITH_ATTACHMENT) }
    ])
    const rows = dao.messages.listFolder(result.folderId)
    const atts = dao.attachments.listByMessage(rows[0].id)
    expect(atts).toHaveLength(1)
    expect(atts[0].filename).toBe('deck.pdf')
    expect(atts[0].storage_path).toBeTruthy()
    expect(existsSync(atts[0].storage_path!)).toBe(true)
  })

  it('skips a re-imported Message-ID instead of duplicating it', async () => {
    const acc = dao.accounts.create({ email: 'me@x.com', provider: 'imap', auth_type: 'password' })
    await importEmlFiles(deps(), acc, [{ name: 'a.eml', bytes: Buffer.from(EML_BASE) }])
    const second = await importEmlFiles(deps(), acc, [
      { name: 'a.eml', bytes: Buffer.from(EML_BASE) }
    ])
    expect(second.imported).toBe(0)
    expect(second.skipped).toBe(1)
    expect(dao.messages.listFolder(second.folderId)).toHaveLength(1)
  })

  it('counts a malformed file as skipped and still imports the rest', async () => {
    const acc = dao.accounts.create({ email: 'me@x.com', provider: 'imap', auth_type: 'password' })
    const result = await importEmlFiles(deps(), acc, [
      { name: 'garbage.eml', bytes: Buffer.from('\x00\x01 not an email at all') },
      { name: 'a.eml', bytes: Buffer.from(EML_BASE) }
    ])
    expect(result.imported).toBe(1)
    expect(result.skipped).toBe(1)
  })
})
