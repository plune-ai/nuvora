import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema003 from '../src/main/db/migrations/003_folder_sync_state.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import type { Account } from '../src/main/db/models'
import { syncFolder, type FolderClient, type MailboxView } from '../src/main/sync/folders'

// Same node:sqlite substitution as dao.test.ts (better-sqlite3 can't load under
// Vitest). Schema comes straight from the shipped migration SQL — 001 + the new
// 003 sync-state columns — so the test can't drift from production DDL.

let raw: DatabaseSync
let dao: Dao

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema003)
  dao = createDao(raw as unknown as Database)
})

function makeAccount(): Account {
  const id = dao.accounts.create({ email: 'a@x.com', provider: 'imap', auth_type: 'password' })
  return dao.accounts.get(id)!
}

/** A one-mailbox fake IMAP client that records how it was driven. */
function fakeClient(view: MailboxView): FolderClient & { opened: string[]; closed: number } {
  const state = {
    opened: [] as string[],
    closed: 0,
    async mailboxOpen(path: string): Promise<MailboxView> {
      state.opened.push(path)
      return view
    },
    async mailboxClose(): Promise<void> {
      state.closed += 1
    }
  }
  return state
}

describe('syncFolder', () => {
  it('creates the folder row and records sync points on first sight', async () => {
    const account = makeAccount()
    const client = fakeClient({ uidValidity: 100n, uidNext: 5, highestModseq: 42n, exists: 4 })

    const result = await syncFolder(client, dao, account, 'INBOX')

    expect(result).toEqual({ folderId: expect.any(Number), uidValidity: 100, needsResync: false })
    expect(client.opened).toEqual(['INBOX']) // opened read-only by name
    expect(client.closed).toBe(1) // always closed, even on the happy path

    expect(dao.folders.getByName(account.id, 'INBOX')).toMatchObject({
      uid_validity: 100,
      uid_next: 5,
      highest_modseq: '42', // 64-bit modseq persisted as TEXT
      needs_resync: 0
    })
  })

  it('updates the row in place without flagging resync when UIDVALIDITY is unchanged', async () => {
    const account = makeAccount()
    await syncFolder(
      fakeClient({ uidValidity: 100n, uidNext: 5, highestModseq: 42n, exists: 4 }),
      dao,
      account,
      'INBOX'
    )

    const result = await syncFolder(
      fakeClient({ uidValidity: 100n, uidNext: 9, highestModseq: 50n, exists: 8 }),
      dao,
      account,
      'INBOX'
    )

    expect(result.needsResync).toBe(false)
    const rows = dao.folders.listByAccount(account.id)
    expect(rows).toHaveLength(1) // updated in place, not duplicated
    expect(rows[0]).toMatchObject({
      uid_validity: 100,
      uid_next: 9,
      highest_modseq: '50',
      needs_resync: 0
    })
  })

  it('flags the folder for full resync when UIDVALIDITY changes', async () => {
    const account = makeAccount()
    await syncFolder(
      fakeClient({ uidValidity: 100n, uidNext: 5, highestModseq: 42n, exists: 4 }),
      dao,
      account,
      'INBOX'
    )

    const result = await syncFolder(
      fakeClient({ uidValidity: 200n, uidNext: 3, highestModseq: 7n, exists: 2 }),
      dao,
      account,
      'INBOX'
    )

    expect(result).toMatchObject({ uidValidity: 200, needsResync: true })
    expect(dao.folders.getByName(account.id, 'INBOX')).toMatchObject({
      uid_validity: 200,
      needs_resync: 1
    })
  })

  it('handles an empty folder', async () => {
    const account = makeAccount()
    const result = await syncFolder(
      fakeClient({ uidValidity: 1n, uidNext: 1, highestModseq: 1n, exists: 0 }),
      dao,
      account,
      'Archive'
    )
    expect(result.needsResync).toBe(false)
    expect(dao.folders.getByName(account.id, 'Archive')).toMatchObject({ uid_next: 1 })
  })

  it('stores NULL highest_modseq when the server lacks CONDSTORE', async () => {
    const account = makeAccount()
    await syncFolder(
      fakeClient({ uidValidity: 100n, uidNext: 5, exists: 4 }),
      dao,
      account,
      'INBOX'
    )
    expect(dao.folders.getByName(account.id, 'INBOX')?.highest_modseq).toBeNull()
  })
})

describe('folders.getByName', () => {
  it('returns undefined for an unknown folder', () => {
    const account = makeAccount()
    expect(dao.folders.getByName(account.id, 'Nope')).toBeUndefined()
  })
})
