import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { createFsAttachmentStore } from '../src/main/sync/bodies'
import { uidlHash, pop3SyncAccount } from '../src/main/pop3/sync'
import type { Pop3Client } from '../src/main/pop3/client'
import type { Account } from '../src/main/db/models'

// The POP3 sync (#91) against the real node:sqlite DAO and a fake client whose RETR
// payloads go through the real mailparser — same convention as the IMAP sync tests.

const MSG_A = [
  'From: Alice <alice@x.com>',
  'To: me@x.com',
  'Subject: Invoice',
  'Date: Thu, 10 Sep 2026 10:00:00 +0000',
  'Message-ID: <p1@x.com>',
  'Content-Type: multipart/mixed; boundary="BB"',
  '',
  '--BB',
  'Content-Type: text/plain',
  '',
  'Invoice attached.',
  '--BB',
  'Content-Type: application/pdf; name="inv.pdf"',
  'Content-Disposition: attachment; filename="inv.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  'aW52IGJ5dGVz',
  '--BB--'
].join('\r\n')

const MSG_B = [
  'From: Bob <bob@y.com>',
  'To: me@x.com',
  'Subject: Re: Invoice',
  'Date: Thu, 10 Sep 2026 11:00:00 +0000',
  'Message-ID: <p2@y.com>',
  'In-Reply-To: <p1@x.com>',
  '',
  'Got it, thanks.'
].join('\r\n')

let raw: DatabaseSync
let dao: Dao
let userData: string
let account: Account

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema005)
  dao = createDao(raw as unknown as Database)
  userData = mkdtempSync(join(tmpdir(), 'nuvora-pop3-'))
  const id = dao.accounts.create({
    email: 'me@x.com',
    provider: 'pop3',
    auth_type: 'password'
  })
  account = dao.accounts.get(id)!
})

afterEach(() => {
  rmSync(userData, { recursive: true, force: true })
})

/** A fake client whose mailbox is the given (uidl, raw) pairs. */
function fakeClient(mailbox: { id: string; raw: string }[]): Pop3Client {
  return {
    stat: async () => ({ count: mailbox.length, octets: 0 }),
    uidl: async () => mailbox.map((m, i) => ({ n: i + 1, id: m.id })),
    retr: async (n) => ({ status: '+OK', lines: mailbox[n - 1]!.raw.split('\r\n') }),
    top: async () => ({ status: '+OK', lines: [] }),
    dele: async () => {},
    noop: async () => {},
    rset: async () => {},
    quit: async () => {},
    close: () => {}
  }
}

const deps = (): {
  dao: Dao
  attachmentStore: ReturnType<typeof createFsAttachmentStore>
  connect: ReturnType<typeof vi.fn>
} => ({
  dao,
  attachmentStore: createFsAttachmentStore(userData),
  connect: vi.fn()
})

describe('pop3SyncAccount (#91)', () => {
  it('downloads new mail into a synthetic INBOX with bodies and attachments', async () => {
    const d = deps()
    d.connect.mockResolvedValue(fakeClient([{ id: 'uid-1', raw: MSG_A }]))
    const stored = await pop3SyncAccount(d, account)

    expect(stored).toBe(1)
    expect(d.connect).toHaveBeenCalledWith(account)

    const folder = dao.folders.getByName(account.id, 'INBOX')
    expect(folder?.role).toBe('inbox')
    const rows = dao.messages.listFolder(folder!.id)
    expect(rows).toHaveLength(1)
    expect(rows[0].subject).toBe('Invoice')
    // The lean feed projection carries no uid — read the full row.
    expect(dao.messages.get(rows[0].id)?.uid).toBe(uidlHash('uid-1'))
    expect(rows[0].seen).toBe(0)

    const stored_row = dao.messages.get(rows[0].id)
    expect(stored_row?.body_text).toContain('Invoice attached.')
    const atts = dao.attachments.listByMessage(rows[0].id)
    expect(atts).toHaveLength(1)
    expect(atts[0].filename).toBe('inv.pdf')
    expect(existsSync(atts[0].storage_path!)).toBe(true)
  })

  it('is idempotent — a second pass fetches nothing', async () => {
    const d = deps()
    const client = fakeClient([
      { id: 'uid-1', raw: MSG_A },
      { id: 'uid-2', raw: MSG_B }
    ])
    d.connect.mockResolvedValue(client)
    await pop3SyncAccount(d, account)
    const retrSpy = vi.spyOn(client, 'retr')
    const second = await pop3SyncAccount(d, account)

    expect(second).toBe(0)
    expect(retrSpy).not.toHaveBeenCalled()
    const folder = dao.folders.getByName(account.id, 'INBOX')!
    expect(dao.messages.listFolder(folder.id)).toHaveLength(2)
  })

  it('fetches only NEW uidls on a later pass', async () => {
    const d = deps()
    d.connect.mockResolvedValue(fakeClient([{ id: 'uid-1', raw: MSG_A }]))
    await pop3SyncAccount(d, account)

    const d2 = deps()
    d2.connect.mockResolvedValue(
      fakeClient([
        { id: 'uid-1', raw: MSG_A },
        { id: 'uid-2', raw: MSG_B }
      ])
    )
    const added = await pop3SyncAccount(d2, account)
    expect(added).toBe(1)
    const folder = dao.folders.getByName(account.id, 'INBOX')!
    expect(dao.messages.listFolder(folder.id)).toHaveLength(2)
  })

  it('threads a reply chain within the downloaded set', async () => {
    const d = deps()
    d.connect.mockResolvedValue(
      fakeClient([
        { id: 'uid-1', raw: MSG_A },
        { id: 'uid-2', raw: MSG_B }
      ])
    )
    await pop3SyncAccount(d, account)
    const folder = dao.folders.getByName(account.id, 'INBOX')!
    const rows = dao.messages.listFolder(folder.id)
    const threads = new Set(rows.map((r) => r.thread_id))
    expect(threads.size).toBe(1) // In-Reply-To joins them
  })

  it('always quits without DELE — mail stays on the server', async () => {
    const d = deps()
    const client = fakeClient([{ id: 'uid-1', raw: MSG_A }])
    const deleSpy = vi.spyOn(client, 'dele')
    const quitSpy = vi.spyOn(client, 'quit')
    d.connect.mockResolvedValue(client)
    await pop3SyncAccount(d, account)

    expect(deleSpy).not.toHaveBeenCalled()
    expect(quitSpy).toHaveBeenCalledTimes(1)
  })

  it('hashes UIDLs deterministically in the unsigned 32-bit space', () => {
    for (const id of ['uid-1', '0000019c4a1f2e3d', 'GmailId-1']) {
      const h = uidlHash(id)
      expect(h).toBe(uidlHash(id))
      expect(h).toBeGreaterThan(0)
      expect(h).toBeLessThanOrEqual(0xffffffff)
    }
    expect(uidlHash('uid-1')).not.toBe(uidlHash('uid-2'))
  })
})
