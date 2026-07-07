import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { createMailFolders, type FolderManager, type MailFolders } from '../src/main/mail/folders'

// The folder CRUD service (#35) over a real node:sqlite DAO, with the sync manager's three IMAP
// executors faked — so the server-first-then-local-mirror ordering, the name guard, and the delete
// cascade are asserted directly. The IMAP mailbox commands themselves live on the manager.

let raw: DatabaseSync
let dao: Dao
let accountId: number
let workId: number
let managerCalls: string[]
let throwOnOp: 'create' | 'rename' | 'delete' | null
let folders: MailFolders

// Records each executor call and, when armed, throws — standing in for a server rejection
// (ALREADYEXISTS on create, "can't delete INBOX" on delete, …).
const fakeManager: FolderManager = {
  async createFolder(accountId, name) {
    managerCalls.push(`create:${accountId}:${name}`)
    if (throwOnOp === 'create') throw new Error('ALREADYEXISTS')
  },
  async renameFolder(accountId, path, newPath) {
    managerCalls.push(`rename:${accountId}:${path}->${newPath}`)
    if (throwOnOp === 'rename') throw new Error('rename refused')
  },
  async deleteFolder(accountId, name) {
    managerCalls.push(`delete:${accountId}:${name}`)
    if (throwOnOp === 'delete') throw new Error('cannot delete INBOX')
  }
}

function makeMessage(folderId: number): number {
  return dao.messages.create({
    account_id: accountId,
    folder_id: folderId,
    uid: 7,
    seen: 1,
    flagged: 0
  })
}

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON') // the delete-cascade under test needs FK enforcement on
  raw.exec(schema001)
  raw.exec(schema005)
  dao = createDao(raw as unknown as Database)
  accountId = dao.accounts.create({ email: 'me@x.com', provider: 'imap', auth_type: 'password' })
  workId = dao.folders.create({ account_id: accountId, name: 'Work' })
  managerCalls = []
  throwOnOp = null
  folders = createMailFolders({ dao, manager: fakeManager })
})

describe('createMailFolders.createFolder', () => {
  it('creates the mailbox on the server, then records the local row (name trimmed)', async () => {
    await folders.createFolder(accountId, '  Receipts  ')

    expect(managerCalls).toEqual([`create:${accountId}:Receipts`]) // server first, trimmed
    expect(dao.folders.getByName(accountId, 'Receipts')).toBeDefined() // local mirror after
  })

  it('rejects an empty / whitespace name without touching the server or the DAO', async () => {
    await expect(folders.createFolder(accountId, '   ')).rejects.toThrow(/empty/)

    expect(managerCalls).toEqual([])
    expect(dao.folders.listByAccount(accountId)).toHaveLength(1) // only the seeded 'Work'
  })

  it('leaves no local row when the server rejects the create', async () => {
    throwOnOp = 'create'
    await expect(folders.createFolder(accountId, 'Receipts')).rejects.toThrow('ALREADYEXISTS')

    expect(dao.folders.getByName(accountId, 'Receipts')).toBeUndefined() // server-first → no phantom
  })

  it('stays idempotent when a local row for the name already exists (stale, unpruned)', async () => {
    // A row left by a server-deleted-but-not-yet-pruned folder (#4): the server CREATE succeeds (it's
    // gone server-side) but 'Work' is still local — the mirror must not duplicate it or throw on UNIQUE.
    await folders.createFolder(accountId, 'Work')

    expect(managerCalls).toEqual([`create:${accountId}:Work`]) // the server op still runs
    expect(dao.folders.listByAccount(accountId)).toHaveLength(1) // no duplicate 'Work' row
  })
})

describe('createMailFolders.renameFolder', () => {
  it('renames on the server (old→new), then updates the local row name', async () => {
    await folders.renameFolder(workId, '  Projects ')

    expect(managerCalls).toEqual([`rename:${accountId}:Work->Projects`])
    expect(dao.folders.get(workId)?.name).toBe('Projects')
  })

  it('no-ops for an unknown folder id (stale renderer)', async () => {
    await folders.renameFolder(9999, 'Projects')
    expect(managerCalls).toEqual([])
  })

  it('no-ops a rename to the same name — no server round-trip', async () => {
    await folders.renameFolder(workId, 'Work')

    expect(managerCalls).toEqual([])
    expect(dao.folders.get(workId)?.name).toBe('Work')
  })

  it('rejects an empty new name and leaves the row unchanged', async () => {
    await expect(folders.renameFolder(workId, '   ')).rejects.toThrow(/empty/)

    expect(managerCalls).toEqual([])
    expect(dao.folders.get(workId)?.name).toBe('Work')
  })
})

describe('createMailFolders.deleteFolder', () => {
  it('deletes on the server, then drops the local row and cascades its mail', async () => {
    const msgId = makeMessage(workId)
    await folders.deleteFolder(workId)

    expect(managerCalls).toEqual([`delete:${accountId}:Work`])
    expect(dao.folders.get(workId)).toBeUndefined()
    expect(dao.messages.get(msgId)).toBeUndefined() // FK ON DELETE CASCADE reaped the message
  })

  it('no-ops for an unknown folder id (stale renderer)', async () => {
    await folders.deleteFolder(9999)
    expect(managerCalls).toEqual([])
  })

  it('keeps the local row and its mail when the server rejects the delete', async () => {
    throwOnOp = 'delete'
    const msgId = makeMessage(workId)
    await expect(folders.deleteFolder(workId)).rejects.toThrow(/INBOX/)

    expect(dao.folders.get(workId)).toBeDefined() // server-first → the row (and its mail) survive
    expect(dao.messages.get(msgId)).toBeDefined()
  })
})
