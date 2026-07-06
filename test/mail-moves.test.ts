import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { createMailMoves, type MailMoves } from '../src/main/mail/moves'
import type { MoveChange } from '../src/main/mail/outbox'
import type { MailRemovedEvent } from '../src/shared/ipc'

// The delete/archive move service (#32) over a real node:sqlite DAO, with the outbox enqueue and the
// `mail:removed` push both faked — so the three moves (optimistic local remove → push → queued MOVE)
// are asserted directly. The IMAP MOVE itself lives on the sync manager (sync-manager.test.ts).

let raw: DatabaseSync
let dao: Dao
let accountId: number
let inboxId: number
let trashId: number
let archiveId: number
let otherAccountId: number
let otherInboxId: number
let enqueued: Array<{ accountId: number; change: MoveChange }>
let events: MailRemovedEvent[]
let moves: MailMoves

function makeMessage(folderId: number, uid: number | null = 7): number {
  return dao.messages.create({
    account_id: accountId,
    folder_id: folderId,
    uid,
    seen: 1,
    flagged: 0
  })
}

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema005)
  dao = createDao(raw as unknown as Database)
  accountId = dao.accounts.create({ email: 'me@x.com', provider: 'imap', auth_type: 'password' })
  inboxId = dao.folders.create({ account_id: accountId, name: 'INBOX' })
  trashId = dao.folders.create({ account_id: accountId, name: '[Gmail]/Trash', role: 'trash' })
  archiveId = dao.folders.create({ account_id: accountId, name: 'Archive', role: 'archive' })
  // A second account with its own INBOX — the destination for the cross-account move tests.
  otherAccountId = dao.accounts.create({
    email: 'me@y.com',
    provider: 'imap',
    auth_type: 'password'
  })
  otherInboxId = dao.folders.create({ account_id: otherAccountId, name: 'INBOX' })
  enqueued = []
  events = []
  moves = createMailMoves({
    dao,
    outbox: { enqueueMove: (accountId, change) => enqueued.push({ accountId, change }) },
    emit: (event) => events.push(event)
  })
})

const exists = (id: number): boolean => dao.messages.get(id) !== undefined

describe('createMailMoves.moveToRole', () => {
  it('delete: drops the local row, pushes removal, queues a MOVE to Trash', () => {
    const id = makeMessage(inboxId)
    moves.moveToRole(id, 'trash')

    expect(exists(id)).toBe(false) // optimistic local remove
    expect(events).toEqual([{ messageId: id }])
    expect(enqueued).toEqual([
      { accountId, change: { sourceFolder: 'INBOX', uid: 7, targetFolder: '[Gmail]/Trash' } }
    ])
  })

  it('archive: queues a MOVE to the Archive folder', () => {
    const id = makeMessage(inboxId)
    moves.moveToRole(id, 'archive')

    expect(exists(id)).toBe(false)
    expect(enqueued[0].change).toEqual({ sourceFolder: 'INBOX', uid: 7, targetFolder: 'Archive' })
  })

  it('no-ops (keeps the row, no push/queue) when the account has no folder for that role', () => {
    dao.folders.remove(trashId) // 'trash' now unresolvable
    const id = makeMessage(inboxId)
    moves.moveToRole(id, 'trash')

    expect(exists(id)).toBe(true) // untouched — never lose a message to a missing target
    expect(events).toEqual([])
    expect(enqueued).toEqual([])
  })

  it('no-ops when the message is already in the target folder', () => {
    const id = makeMessage(trashId) // already in Trash
    moves.moveToRole(id, 'trash')

    expect(exists(id)).toBe(true)
    expect(events).toEqual([])
    expect(enqueued).toEqual([])
  })

  it('skips a UID-less message — a local draft has no server copy to move', () => {
    const id = makeMessage(inboxId, null)
    moves.moveToRole(id, 'trash')

    expect(exists(id)).toBe(true)
    expect(enqueued).toEqual([])
  })

  it('is a no-op for an unknown message', () => {
    moves.moveToRole(999, 'trash')
    expect(events).toEqual([])
    expect(enqueued).toEqual([])
  })
})

describe('createMailMoves.moveToFolder', () => {
  it('same-account: queues a plain MOVE with no targetAccountId', () => {
    const id = makeMessage(inboxId)
    moves.moveToFolder(id, archiveId)

    expect(exists(id)).toBe(false) // optimistic local remove
    expect(events).toEqual([{ messageId: id }])
    // No targetAccountId — the executor takes the in-account atomic-MOVE path.
    expect(enqueued).toEqual([
      { accountId, change: { sourceFolder: 'INBOX', uid: 7, targetFolder: 'Archive' } }
    ])
    expect(enqueued[0].change.targetAccountId).toBeUndefined()
  })

  it('cross-account: tags the change with the destination account id', () => {
    const id = makeMessage(inboxId)
    moves.moveToFolder(id, otherInboxId)

    expect(exists(id)).toBe(false)
    // enqueued on the SOURCE account; targetAccountId names the other account → copy-then-delete path.
    expect(enqueued).toEqual([
      {
        accountId,
        change: {
          sourceFolder: 'INBOX',
          uid: 7,
          targetFolder: 'INBOX',
          targetAccountId: otherAccountId
        }
      }
    ])
  })

  it('no-ops when the message is already in the target folder', () => {
    const id = makeMessage(archiveId)
    moves.moveToFolder(id, archiveId)

    expect(exists(id)).toBe(true)
    expect(enqueued).toEqual([])
  })

  it('no-ops for an unknown target folder (stale renderer)', () => {
    const id = makeMessage(inboxId)
    moves.moveToFolder(id, 9999)

    expect(exists(id)).toBe(true) // never drop a row for a target we can't resolve
    expect(events).toEqual([])
    expect(enqueued).toEqual([])
  })

  it('skips a UID-less message — a local draft has no server copy to move', () => {
    const id = makeMessage(inboxId, null)
    moves.moveToFolder(id, archiveId)

    expect(exists(id)).toBe(true)
    expect(enqueued).toEqual([])
  })
})
