import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import schema008 from '../src/main/db/migrations/008_gmail_labels.sql?raw'
import type { FetchMessageObject } from 'imapflow'
import { createDao, type Dao } from '../src/main/db/dao'
import { storeEnvelopes } from '../src/main/sync/messages'

// Same node:sqlite substitution as the other DAO/sync tests (better-sqlite3 can't load under
// Vitest). Schema is the shipped migration SQL so the test can't drift from production DDL.
// 005 brings messages.answered/deleted (storeEnvelopes writes them in the capture suite below).
let raw: DatabaseSync
let dao: Dao
let accountId: number
let folderId: number

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema005)
  raw.exec(schema008)
  dao = createDao(raw as unknown as Database)
  accountId = dao.accounts.create({ email: 'me@gmail.com', provider: 'gmail', auth_type: 'oauth2' })
  folderId = dao.folders.create({ account_id: accountId, name: 'INBOX' })
})

function makeMessage(uid = 1): number {
  return dao.messages.create({ account_id: accountId, folder_id: folderId, uid })
}

describe('dao.labels', () => {
  it('upserts a label idempotently and lists it by account', () => {
    const a = dao.labels.upsert(accountId, 'Work')
    const b = dao.labels.upsert(accountId, 'Work')
    expect(a).toBe(b) // same catalog row, no duplicate
    expect(dao.labels.listByAccount(accountId).map((l) => l.name)).toEqual(['Work'])
  })

  it('scopes labels per account and returns them name-ordered', () => {
    const other = dao.accounts.create({
      email: 'b@gmail.com',
      provider: 'gmail',
      auth_type: 'oauth2'
    })
    dao.labels.upsert(accountId, 'Work')
    dao.labels.upsert(accountId, 'Alpha')
    dao.labels.upsert(other, 'Work') // same name, different account → its own row
    expect(dao.labels.listByAccount(accountId).map((l) => l.name)).toEqual(['Alpha', 'Work'])
    expect(dao.labels.listByAccount(other).map((l) => l.name)).toEqual(['Work'])
  })
})

describe('dao.messageLabels', () => {
  it('replaces a message label set and groups it back by message, name-ordered', () => {
    const msg = makeMessage()
    const work = dao.labels.upsert(accountId, 'Work')
    const rcpt = dao.labels.upsert(accountId, 'Receipts')
    dao.messageLabels.replaceForMessage(msg, [work, rcpt])
    expect(dao.messageLabels.listForMessages([msg]).get(msg)).toEqual(['Receipts', 'Work'])

    // Replace with a strict subset — the dropped membership is gone.
    dao.messageLabels.replaceForMessage(msg, [work])
    expect(dao.messageLabels.listForMessages([msg]).get(msg)).toEqual(['Work'])
  })

  it('groups labels across several messages in one lookup', () => {
    const m1 = makeMessage(1)
    const m2 = makeMessage(2)
    const work = dao.labels.upsert(accountId, 'Work')
    const rcpt = dao.labels.upsert(accountId, 'Receipts')
    dao.messageLabels.replaceForMessage(m1, [work])
    dao.messageLabels.replaceForMessage(m2, [work, rcpt])
    const map = dao.messageLabels.listForMessages([m1, m2])
    expect(map.get(m1)).toEqual(['Work'])
    expect(map.get(m2)).toEqual(['Receipts', 'Work'])
  })

  it('cascades membership when the message is deleted', () => {
    const msg = makeMessage()
    dao.messageLabels.replaceForMessage(msg, [dao.labels.upsert(accountId, 'Work')])
    dao.messages.remove(msg)
    expect(dao.messageLabels.listForMessages([msg]).size).toBe(0)
  })

  it('returns an empty map for no ids (guards the empty IN () clause)', () => {
    expect(dao.messageLabels.listForMessages([]).size).toBe(0)
  })
})

/** A fetched envelope carrying a Gmail label set; only the fields the capture path reads. */
function fetched(uid: number, labels: string[]): FetchMessageObject {
  return {
    seq: uid,
    uid,
    size: 100,
    flags: new Set<string>(),
    labels: new Set(labels),
    envelope: { date: new Date(uid * 1000), subject: `S${uid}`, messageId: `<m${uid}@x>` }
  } as unknown as FetchMessageObject
}

describe('storeEnvelopes — Gmail label capture (#35)', () => {
  it('stores user labels and filters \\-prefixed system labels', () => {
    storeEnvelopes(dao, accountId, folderId, [
      fetched(1, ['Work', '\\Inbox', '\\Important', 'Receipts'])
    ])
    const msg = dao.messages.listByFolder(folderId)[0]
    expect(dao.messageLabels.listForMessages([msg.id]).get(msg.id)).toEqual(['Receipts', 'Work'])
    // The catalog is seeded from the same set — only the user labels.
    expect(dao.labels.listByAccount(accountId).map((l) => l.name)).toEqual(['Receipts', 'Work'])
  })

  it('removes a label locally when the next sync no longer reports it', () => {
    storeEnvelopes(dao, accountId, folderId, [fetched(1, ['Work', 'Receipts'])])
    storeEnvelopes(dao, accountId, folderId, [fetched(1, ['Work'])]) // Receipts removed in Gmail
    const msg = dao.messages.listByFolder(folderId)[0]
    expect(dao.messageLabels.listForMessages([msg.id]).get(msg.id)).toEqual(['Work'])
  })

  it('captures nothing for a non-Gmail message (labels absent)', () => {
    storeEnvelopes(dao, accountId, folderId, [
      {
        seq: 1,
        uid: 1,
        size: 10,
        flags: new Set(),
        envelope: { subject: 'x' }
      } as unknown as FetchMessageObject
    ])
    const msg = dao.messages.listByFolder(folderId)[0]
    expect(dao.messageLabels.listForMessages([msg.id]).size).toBe(0)
  })
})

describe('dao.messages.listByLabel (#35)', () => {
  it('lists the label’s messages newest-first, excluding deleted and unlabelled', () => {
    const work = dao.labels.upsert(accountId, 'Work')
    const older = dao.messages.create({ account_id: accountId, folder_id: folderId, uid: 1, date: 1, subject: 'older' }) // prettier-ignore
    const newer = dao.messages.create({ account_id: accountId, folder_id: folderId, uid: 2, date: 2, subject: 'newer' }) // prettier-ignore
    const gone = dao.messages.create({ account_id: accountId, folder_id: folderId, uid: 3, date: 3, subject: 'gone', deleted: 1 }) // prettier-ignore
    dao.messages.create({
      account_id: accountId,
      folder_id: folderId,
      uid: 4,
      date: 4,
      subject: 'unlabelled'
    })
    for (const id of [older, newer, gone]) dao.messageLabels.replaceForMessage(id, [work])

    expect(dao.messages.listByLabel(work).map((r) => r.subject)).toEqual(['newer', 'older'])
  })

  it('spans folders — a label groups its messages regardless of the folder they live in', () => {
    const work = dao.labels.upsert(accountId, 'Work')
    const archive = dao.folders.create({ account_id: accountId, name: 'Archive' })
    // Same uid in two folders is legal (UNIQUE is folder_id,uid) — the point is the label crosses both.
    const inInbox = dao.messages.create({ account_id: accountId, folder_id: folderId, uid: 1, date: 1, subject: 'inbox-one' }) // prettier-ignore
    const inArchive = dao.messages.create({ account_id: accountId, folder_id: archive, uid: 1, date: 2, subject: 'archive-one' }) // prettier-ignore
    dao.messageLabels.replaceForMessage(inInbox, [work])
    dao.messageLabels.replaceForMessage(inArchive, [work])

    expect(dao.messages.listByLabel(work).map((r) => r.subject)).toEqual([
      'archive-one',
      'inbox-one'
    ])
  })
})
