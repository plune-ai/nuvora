import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import type { FetchMessageObject, MessageStructureObject } from 'imapflow'
import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema003 from '../src/main/db/migrations/003_folder_sync_state.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import {
  collectAttachments,
  parseReferencesHeader,
  storeEnvelopes
} from '../src/main/sync/messages'

// Same node:sqlite substitution as sync-folders.test.ts (better-sqlite3 can't load
// under Vitest). Schema comes straight from the shipped migration SQL so the test
// can't drift from production DDL. A fixed account + INBOX folder is the context
// every case upserts into.

let raw: DatabaseSync
let dao: Dao
let accountId: number
let folderId: number

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema003)
  raw.exec(schema005) // #83: messages.answered / messages.deleted
  dao = createDao(raw as unknown as Database)
  accountId = dao.accounts.create({ email: 'a@x.com', provider: 'imap', auth_type: 'password' })
  folderId = dao.folders.create({ account_id: accountId, name: 'INBOX' })
})

/** A fetched envelope with sensible defaults; `over` replaces any top-level field. */
function msg(uid: number, over: Partial<FetchMessageObject> = {}): FetchMessageObject {
  return {
    seq: uid,
    uid,
    size: 1000,
    flags: new Set<string>(),
    envelope: {
      date: new Date('2026-01-02T03:04:05Z'),
      subject: `Subject ${uid}`,
      messageId: `<msg-${uid}@x.com>`,
      inReplyTo: undefined,
      from: [{ name: 'Alice', address: 'alice@x.com' }],
      to: [{ name: 'Bob', address: 'bob@x.com' }]
    },
    ...over
  } as FetchMessageObject
}

describe('storeEnvelopes', () => {
  it('parses an envelope into a message row', () => {
    const res = storeEnvelopes(dao, accountId, folderId, [msg(10, { flags: new Set(['\\Seen']) })])

    // #38: `ids` carries the stored rows so the rule engine can act on arriving mail.
    expect(res).toMatchObject({ upserted: 1, attachments: 0 })
    expect(res.ids).toHaveLength(1)
    expect(dao.messages.get(res.ids[0])?.uid).toBe(10)
    const rows = dao.messages.listByFolder(folderId)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      account_id: accountId,
      folder_id: folderId,
      uid: 10,
      message_id: '<msg-10@x.com>',
      subject: 'Subject 10',
      from_name: 'Alice',
      from_address: 'alice@x.com',
      seen: 1,
      flagged: 0,
      answered: 0,
      deleted: 0,
      has_attachments: 0,
      size: 1000
    })
    expect(rows[0].date).toBe(new Date('2026-01-02T03:04:05Z').getTime())
    expect(JSON.parse(rows[0].to_addresses!)).toEqual([{ name: 'Bob', address: 'bob@x.com' }])
  })

  it('populates reference_ids from the References header, unfolding continuations (#143)', () => {
    storeEnvelopes(dao, accountId, folderId, [
      msg(10, { headers: Buffer.from('References: <a@x.com>\r\n <b@x.com> <c@x.com>\r\n\r\n') })
    ])
    // The folded header collapses to one space-separated list; threading's parseReferences
    // does the <>-stripping and splitting from there.
    expect(dao.messages.listByFolder(folderId)[0].reference_ids).toBe(
      '<a@x.com> <b@x.com> <c@x.com>'
    )
  })

  it('leaves reference_ids NULL when no References header is fetched', () => {
    storeEnvelopes(dao, accountId, folderId, [msg(10)]) // msg() sets no headers
    expect(dao.messages.listByFolder(folderId)[0].reference_ids).toBeNull()
  })

  it('mirrors all four IMAP flags into their columns (#83)', () => {
    storeEnvelopes(dao, accountId, folderId, [
      msg(10, { flags: new Set(['\\Seen', '\\Flagged', '\\Answered', '\\Deleted']) })
    ])
    expect(dao.messages.listByFolder(folderId)[0]).toMatchObject({
      seen: 1,
      flagged: 1,
      answered: 1,
      deleted: 1
    })
  })

  it('upserts by (folder, uid): re-storing updates in place, not duplicating', () => {
    storeEnvelopes(dao, accountId, folderId, [msg(10, { flags: new Set() })])
    storeEnvelopes(dao, accountId, folderId, [msg(10, { flags: new Set(['\\Seen', '\\Flagged']) })])

    const rows = dao.messages.listByFolder(folderId)
    expect(rows).toHaveLength(1) // one row, updated in place
    expect(rows[0]).toMatchObject({ seen: 1, flagged: 1 })
  })

  it('keeps a per-(folder,uid) row even when message_id repeats (threading is #81)', () => {
    // The same message in two mailbox slots is two legitimate rows; message_id is
    // stored/indexed for #81 to thread on, not collapsed here.
    storeEnvelopes(dao, accountId, folderId, [
      msg(10, { envelope: { messageId: '<dup@x.com>' } }),
      msg(11, { envelope: { messageId: '<dup@x.com>' } })
    ])

    const rows = dao.messages.listByFolder(folderId)
    expect(rows).toHaveLength(2)
    expect(rows.every((r) => r.message_id === '<dup@x.com>')).toBe(true)
  })

  it('links attachments from BODYSTRUCTURE without downloading bodies', () => {
    const bodyStructure: MessageStructureObject = {
      type: 'multipart/mixed',
      childNodes: [
        { part: '1', type: 'text/plain', size: 100 },
        {
          part: '2',
          type: 'application/pdf',
          size: 5000,
          disposition: 'attachment',
          dispositionParameters: { filename: 'report.pdf' }
        }
      ]
    }
    const res = storeEnvelopes(dao, accountId, folderId, [msg(10, { bodyStructure })])

    expect(res.attachments).toBe(1)
    const mid = dao.messages.listByFolder(folderId)[0].id
    expect(dao.messages.get(mid)!.has_attachments).toBe(1)
    const atts = dao.attachments.listByMessage(mid)
    expect(atts).toHaveLength(1)
    expect(atts[0]).toMatchObject({
      filename: 'report.pdf',
      mime_type: 'application/pdf',
      size: 5000,
      part_id: '2',
      storage_path: null // body not downloaded yet (#80)
    })
  })

  it('records no attachments for a text/html alternative body', () => {
    const bodyStructure: MessageStructureObject = {
      type: 'multipart/alternative',
      childNodes: [
        { part: '1', type: 'text/plain', size: 100 },
        { part: '2', type: 'text/html', size: 200 }
      ]
    }
    storeEnvelopes(dao, accountId, folderId, [msg(10, { bodyStructure })])

    const mid = dao.messages.listByFolder(folderId)[0].id
    expect(dao.messages.get(mid)!.has_attachments).toBe(0)
    expect(dao.attachments.listByMessage(mid)).toEqual([])
  })

  it('does not duplicate attachments when an envelope is re-stored', () => {
    const bodyStructure: MessageStructureObject = {
      type: 'multipart/mixed',
      childNodes: [
        { part: '1', type: 'text/plain', size: 100 },
        {
          part: '2',
          type: 'image/png',
          size: 900,
          disposition: 'attachment',
          dispositionParameters: { filename: 'a.png' }
        }
      ]
    }
    storeEnvelopes(dao, accountId, folderId, [msg(10, { bodyStructure })])
    storeEnvelopes(dao, accountId, folderId, [msg(10, { bodyStructure })])

    const mid = dao.messages.listByFolder(folderId)[0].id
    expect(dao.attachments.listByMessage(mid)).toHaveLength(1)
  })

  it('preserves a downloaded storage_path across a re-store (survives re-sync)', () => {
    const bodyStructure: MessageStructureObject = {
      type: 'multipart/mixed',
      childNodes: [
        { part: '1', type: 'text/plain', size: 100 },
        {
          part: '2',
          type: 'application/pdf',
          size: 900,
          disposition: 'attachment',
          dispositionParameters: { filename: 'a.pdf' }
        }
      ]
    }
    storeEnvelopes(dao, accountId, folderId, [msg(10, { bodyStructure })])
    const mid = dao.messages.listByFolder(folderId)[0].id
    // Simulate #80 downloading the part and recording where it landed.
    dao.attachments.update(dao.attachments.listByMessage(mid)[0].id, {
      storage_path: '/store/a.pdf'
    })

    // Re-sync the same envelope: the row is replaced, but the path must carry over by part_id.
    storeEnvelopes(dao, accountId, folderId, [msg(10, { bodyStructure })])
    const after = dao.attachments.listByMessage(mid)
    expect(after).toHaveLength(1)
    expect(after[0]).toMatchObject({ part_id: '2', storage_path: '/store/a.pdf' })
  })

  it('captures an inline part with a Content-ID as an attachment', () => {
    const bodyStructure: MessageStructureObject = {
      type: 'multipart/related',
      childNodes: [
        { part: '1', type: 'text/html', size: 100 },
        { part: '2', type: 'image/png', size: 400, id: '<logo@x>', disposition: 'inline' }
      ]
    }
    storeEnvelopes(dao, accountId, folderId, [msg(10, { bodyStructure })])

    const mid = dao.messages.listByFolder(folderId)[0].id
    const atts = dao.attachments.listByMessage(mid)
    expect(atts).toHaveLength(1) // stored so the renderer can resolve cid:
    expect(atts[0]).toMatchObject({ content_id: '<logo@x>', part_id: '2', mime_type: 'image/png' })
    expect(dao.messages.get(mid)!.has_attachments).toBe(0) // inline-only ≠ paperclip
  })

  it('falls back to internalDate when the envelope carries no Date header', () => {
    const internalDate = new Date('2025-12-31T00:00:00Z')
    storeEnvelopes(dao, accountId, folderId, [
      msg(10, { envelope: { subject: 'no date' }, internalDate })
    ])

    expect(dao.messages.listByFolder(folderId)[0].date).toBe(internalDate.getTime())
  })

  it('stores an empty page without error', () => {
    expect(storeEnvelopes(dao, accountId, folderId, [])).toEqual({
      upserted: 0,
      attachments: 0,
      ids: []
    })
    expect(dao.messages.listByFolder(folderId)).toEqual([])
  })
})

describe('collectAttachments', () => {
  it('returns nothing for a simple single-part text body', () => {
    expect(collectAttachments({ part: '1', type: 'text/plain', size: 10 })).toEqual({
      rows: [],
      hasRealAttachment: false
    })
  })

  it('ignores undefined body structure', () => {
    expect(collectAttachments(undefined)).toEqual({ rows: [], hasRealAttachment: false })
  })

  it('flags a real attachment but not an inline-only cid image', () => {
    const real = collectAttachments({
      part: '2',
      type: 'application/pdf',
      disposition: 'attachment',
      dispositionParameters: { filename: 'a.pdf' }
    })
    expect(real.hasRealAttachment).toBe(true)

    const inlineOnly = collectAttachments({
      part: '2',
      type: 'image/png',
      id: '<cid@x>',
      disposition: 'inline'
    })
    expect(inlineOnly.rows).toHaveLength(1) // still stored
    expect(inlineOnly.hasRealAttachment).toBe(false) // but no paperclip
  })
})

describe('parseReferencesHeader', () => {
  it('returns null for undefined or empty headers', () => {
    expect(parseReferencesHeader(undefined)).toBeNull()
    expect(parseReferencesHeader(Buffer.from(''))).toBeNull()
  })

  it('returns null when the header block carries no References field', () => {
    expect(parseReferencesHeader(Buffer.from('\r\n'))).toBeNull()
  })

  it('reads a single-line References value', () => {
    expect(parseReferencesHeader(Buffer.from('References: <a@x> <b@x>\r\n\r\n'))).toBe(
      '<a@x> <b@x>'
    )
  })

  it('unfolds a References value wrapped across lines (space- and tab-indented)', () => {
    const folded = Buffer.from('References: <a@x>\r\n <b@x>\r\n\t<c@x>\r\n\r\n')
    expect(parseReferencesHeader(folded)).toBe('<a@x> <b@x> <c@x>')
  })

  it('matches the field name case-insensitively', () => {
    expect(parseReferencesHeader(Buffer.from('REFERENCES: <a@x>\r\n'))).toBe('<a@x>')
  })
})

describe('contact auto-collection (#40)', () => {
  it('collects the sender and the To: recipients of every stored envelope', () => {
    storeEnvelopes(dao, accountId, folderId, [msg(10)])

    expect(dao.contacts.listByAccount(accountId).map((c) => [c.email, c.name])).toEqual([
      ['alice@x.com', 'Alice'],
      ['bob@x.com', 'Bob']
    ])
  })

  it('lower-cases addresses so one person is one contact', () => {
    storeEnvelopes(dao, accountId, folderId, [
      msg(10, { envelope: { ...msg(10).envelope, from: [{ address: 'Alice@X.com' }] } as never })
    ])

    expect(dao.contacts.listByAccount(accountId).map((c) => c.email)).toContain('alice@x.com')
  })

  it('is idempotent across a re-sync of the same message', () => {
    storeEnvelopes(dao, accountId, folderId, [msg(10)])
    storeEnvelopes(dao, accountId, folderId, [msg(10)])

    // UNIQUE(account_id, email) plus an upsert — a re-sync can't duplicate a contact.
    expect(dao.contacts.listByAccount(accountId)).toHaveLength(2)
  })

  it('skips an address-less entry (an undisclosed-recipients group)', () => {
    storeEnvelopes(dao, accountId, folderId, [
      msg(10, {
        envelope: { ...msg(10).envelope, to: [{ name: 'undisclosed-recipients' }] } as never
      })
    ])

    expect(dao.contacts.listByAccount(accountId).map((c) => c.email)).toEqual(['alice@x.com'])
  })

  it('does not fail a page with no envelope at all', () => {
    expect(() =>
      storeEnvelopes(dao, accountId, folderId, [msg(10, { envelope: undefined })])
    ).not.toThrow()
  })
})
