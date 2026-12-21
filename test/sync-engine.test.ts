import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import type { FetchMessageObject } from 'imapflow'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema003 from '../src/main/db/migrations/003_folder_sync_state.sql?raw'
import schema004 from '../src/main/db/migrations/004_sync_checkpoint.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import type { Account } from '../src/main/db/models'
import type { SyncProgressEvent } from '@shared/ipc'
import type { MailboxView } from '../src/main/sync/folders'
import {
  defaultListFolders,
  folderRole,
  syncAccount,
  SyncCancelledError,
  type MailboxListEntry,
  type SyncClient
} from '../src/main/sync/engine'

// Same node:sqlite substitution as the other sync tests (better-sqlite3 can't load under
// Vitest). Schema is the shipped migration SQL — 001 + 003 sync-state + 004 checkpoint +
// 005 flag columns — so the test can't drift from production DDL. The IMAP side is a fake
// SyncClient driven entirely from per-folder fixtures.

let raw: DatabaseSync
let dao: Dao

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema003)
  raw.exec(schema004)
  raw.exec(schema005)
  dao = createDao(raw as unknown as Database)
})

function makeAccount(): Account {
  const id = dao.accounts.create({ email: 'a@x.com', provider: 'imap', auth_type: 'password' })
  return dao.accounts.get(id)!
}

/** A fetched envelope with sensible, per-UID-distinct defaults (so threading keeps them apart). */
function msg(uid: number): FetchMessageObject {
  return {
    seq: uid,
    uid,
    size: 1000,
    flags: new Set<string>(),
    envelope: {
      date: new Date(uid * 1000),
      subject: `Subject ${uid}`,
      messageId: `<msg-${uid}@x.com>`,
      inReplyTo: undefined,
      from: [{ name: 'Alice', address: 'alice@x.com' }],
      to: [{ name: 'Bob', address: 'bob@x.com' }]
    }
  } as FetchMessageObject
}

interface FolderFixture {
  view: MailboxView
  messages: FetchMessageObject[]
}

/** A folder fixture from a list of UIDs; `view` overrides let a case flip UIDVALIDITY. */
function fx(uids: number[], view: Partial<MailboxView> = {}): FolderFixture {
  return {
    view: { uidValidity: 100n, uidNext: Math.max(0, ...uids) + 1, exists: uids.length, ...view },
    messages: uids.map(msg)
  }
}

/**
 * A multi-mailbox fake IMAP client. `search`/`fetch` operate on whichever mailbox is
 * currently open (tracked here) — exactly how ImapFlow's stateful selection works, and
 * the reason the orchestrator must re-open a folder before fetching it.
 */
function fakeClient(
  folders: Array<{ path: string; flags?: Set<string>; fixture: FolderFixture }>
): SyncClient {
  const byPath = new Map(folders.map((f) => [f.path, f.fixture]))
  let open: string | null = null

  return {
    async list(): Promise<MailboxListEntry[]> {
      return folders.map((f) => ({ path: f.path, flags: f.flags ?? new Set<string>() }))
    },
    async mailboxOpen(path: string): Promise<MailboxView> {
      const fixture = byPath.get(path)
      if (!fixture) throw new Error(`open of unknown mailbox: ${path}`)
      open = path
      return fixture.view
    },
    async mailboxClose(): Promise<void> {
      open = null
    },
    async search(): Promise<number[]> {
      if (!open) throw new Error('search with no mailbox open')
      return byPath.get(open)!.messages.map((m) => m.uid)
    },
    async *fetch(range: number[] | string): AsyncGenerator<FetchMessageObject> {
      if (!open) throw new Error('fetch with no mailbox open')
      const msgs = byPath.get(open)!.messages
      // '1:*' (the incremental flag sweep, #83) → every message in the open mailbox. This
      // fixture reports no HIGHESTMODSEQ, so the incremental pass takes its fallback path.
      if (typeof range === 'string') {
        for (const m of msgs) yield m
        return
      }
      for (const uid of range) {
        const m = msgs.find((x) => x.uid === uid)
        if (m) yield m
      }
    }
  }
}

describe('syncAccount', () => {
  it('sweeps every folder, stores envelopes, emits progress, and threads', async () => {
    const account = makeAccount()
    const client = fakeClient([
      { path: 'INBOX', fixture: fx([2, 1]) },
      { path: 'Archive', fixture: fx([3]) }
    ])
    const events: SyncProgressEvent[] = []

    await syncAccount(client, dao, account, { onProgress: (e) => events.push(e) })

    // Every envelope from both folders landed.
    expect(dao.messages.listByAccount(account.id)).toHaveLength(3)
    // Distinct subjects/message-ids → one thread each (#81 ran at the end).
    expect(dao.threads.listByAccount(account.id)).toHaveLength(3)

    // Both folders finished: done flag set, resume floor cleared.
    for (const name of ['INBOX', 'Archive']) {
      expect(dao.folders.getByName(account.id, name)).toMatchObject({
        initial_synced: 1,
        sync_cursor: null
      })
    }

    // Progress: per-folder events name the folder and carry the 2-folder total; the last
    // event is the terminal `done` with no folder.
    expect(events.some((e) => e.folder === 'INBOX')).toBe(true)
    expect(events.some((e) => e.folder === 'Archive')).toBe(true)
    expect(events.every((e) => e.folderCount === 2)).toBe(true)
    expect(events.at(-1)).toMatchObject({
      done: true,
      folder: null,
      folderIndex: 2,
      folderCount: 2
    })
  })

  it('checkpoints after each page and stops cleanly when aborted mid-sweep', async () => {
    const account = makeAccount()
    const client = fakeClient([{ path: 'INBOX', fixture: fx([3, 2, 1]) }])
    const controller = new AbortController()

    // pageSize 1 → one page per UID, newest-first (3, 2, 1). Abort the moment the first
    // page commits; the next page-boundary check throws.
    const run = syncAccount(client, dao, account, {
      signal: controller.signal,
      pageSize: 1,
      onProgress: () => controller.abort()
    })
    await expect(run).rejects.toBeInstanceOf(SyncCancelledError)

    const folderId = dao.folders.getByName(account.id, 'INBOX')!.id
    // Exactly the first (newest) page was persisted…
    expect(dao.messages.listByFolder(folderId).map((r) => r.uid)).toEqual([3])
    // …and the checkpoint sits at that page's floor, folder NOT marked done → resumable.
    expect(dao.folders.get(folderId)).toMatchObject({ sync_cursor: 3, initial_synced: 0 })
  })

  it('incrementally catches a synced folder up with new mail (#83)', async () => {
    const account = makeAccount()
    await syncAccount(fakeClient([{ path: 'INBOX', fixture: fx([1]) }]), dao, account)
    expect(dao.messages.listByAccount(account.id)).toHaveLength(1)

    // INBOX now has a newer UID (2). The folder is initial_synced, so the second sweep runs
    // an incremental pass (#83): UID 2 is at/above the stored UIDNEXT → fetched and stored,
    // rather than the folder being skipped wholesale as initial sync did.
    await syncAccount(fakeClient([{ path: 'INBOX', fixture: fx([2, 1]) }]), dao, account)
    expect(
      dao.messages
        .listByAccount(account.id)
        .map((r) => r.uid)
        .sort((a, b) => a - b)
    ).toEqual([1, 2])
  })

  it('skips the thread rebuild on a flag-only incremental sweep (no id churn)', async () => {
    const account = makeAccount()
    await syncAccount(fakeClient([{ path: 'INBOX', fixture: fx([1]) }]), dao, account)

    // Mark the thread with a sentinel a full rebuild would overwrite (it recomputes the
    // subject from the earliest message). The threads PK reuses ids, so the subject — not the
    // id — is the reliable tell of whether a rebuild ran.
    const thread = dao.threads.listByAccount(account.id)[0]
    dao.threads.update(thread.id, { subject: 'SENTINEL' })

    // Re-sweep the same UIDs: an incremental flag-only pass, no new mail → the rebuild is
    // skipped, so the sentinel survives (a rebuild would have reset it to 'Subject 1').
    await syncAccount(fakeClient([{ path: 'INBOX', fixture: fx([1]) }]), dao, account)
    expect(dao.threads.listByAccount(account.id)[0].subject).toBe('SENTINEL')
  })

  it('resumes from a folder checkpoint, fetching only UIDs below the cursor', async () => {
    const account = makeAccount()
    // A prior run stored the newest UID (5) and checkpointed there, then stopped.
    const folderId = dao.folders.create({
      account_id: account.id,
      name: 'INBOX',
      uid_validity: 100
    })
    dao.folders.update(folderId, { sync_cursor: 5 })

    await syncAccount(fakeClient([{ path: 'INBOX', fixture: fx([5, 4, 3]) }]), dao, account)

    // Only UIDs strictly below the cursor (4, 3); UID 5 was assumed already stored.
    expect(
      dao.messages
        .listByFolder(folderId)
        .map((r) => r.uid)
        .sort((a, b) => a - b)
    ).toEqual([3, 4])
    expect(dao.folders.get(folderId)).toMatchObject({ initial_synced: 1, sync_cursor: null })
  })

  it('restarts a folder from the top when UIDVALIDITY changed (resync overrides done)', async () => {
    const account = makeAccount()
    // Folder was fully synced under an old UIDVALIDITY (done=1, cursor left set).
    const folderId = dao.folders.create({
      account_id: account.id,
      name: 'INBOX',
      uid_validity: 999
    })
    dao.folders.update(folderId, { sync_cursor: 2, initial_synced: 1 })

    // Server now reports a new UIDVALIDITY → every cached UID is void → full re-fetch,
    // even though the folder was marked done.
    await syncAccount(
      fakeClient([{ path: 'INBOX', fixture: fx([2, 1], { uidValidity: 100n }) }]),
      dao,
      account
    )

    expect(
      dao.messages
        .listByFolder(folderId)
        .map((r) => r.uid)
        .sort((a, b) => a - b)
    ).toEqual([1, 2])
    expect(dao.folders.get(folderId)).toMatchObject({ initial_synced: 1, sync_cursor: null })
  })

  it('throws without touching the store when the signal is already aborted', async () => {
    const account = makeAccount()
    const controller = new AbortController()
    controller.abort()

    const run = syncAccount(fakeClient([{ path: 'INBOX', fixture: fx([1]) }]), dao, account, {
      signal: controller.signal
    })
    await expect(run).rejects.toBeInstanceOf(SyncCancelledError)
    expect(dao.messages.listByAccount(account.id)).toHaveLength(0)
  })
})

describe('folderRole', () => {
  it('maps a SPECIAL-USE flag to a role, and null for an ordinary or flag-less mailbox', () => {
    expect(folderRole(new Set(['\\Drafts']))).toBe('drafts')
    expect(folderRole(new Set(['\\Sent']))).toBe('sent')
    expect(folderRole(new Set(['\\HasNoChildren', '\\Trash']))).toBe('trash')
    expect(folderRole(new Set(['\\HasChildren']))).toBeNull()
    expect(folderRole(undefined)).toBeNull()
  })
})

describe('defaultListFolders', () => {
  it('lists selectable mailboxes with their role and drops \\Noselect containers', async () => {
    const client = fakeClient([
      { path: 'INBOX', fixture: fx([]) },
      { path: '[Gmail]', flags: new Set(['\\Noselect']), fixture: fx([]) },
      { path: '[Gmail]/Drafts', flags: new Set(['\\Drafts']), fixture: fx([]) }
    ])
    expect(await defaultListFolders(client)).toEqual([
      { name: 'INBOX', role: null },
      { name: '[Gmail]/Drafts', role: 'drafts' }
    ])
  })
})

describe('syncAccount — folder roles (#159)', () => {
  it('persists a mailbox SPECIAL-USE role onto its folder row', async () => {
    const account = makeAccount()
    const client = fakeClient([
      { path: 'INBOX', fixture: fx([1]) },
      { path: 'Drafts', flags: new Set(['\\Drafts']), fixture: fx([2]) }
    ])
    await syncAccount(client, dao, account)
    expect(dao.folders.getByRole(account.id, 'drafts')?.name).toBe('Drafts')
    expect(dao.folders.getByName(account.id, 'INBOX')?.role).toBeNull()
  })

  it('backfills the role on a re-sweep of a folder synced before role tracking', async () => {
    const account = makeAccount()
    // Simulate a folder swept by an older version: a row with no role, already initial_synced.
    const folderId = dao.folders.create({
      account_id: account.id,
      name: 'Drafts',
      uid_validity: 100
    })
    dao.folders.update(folderId, { initial_synced: 1 })
    expect(dao.folders.get(folderId)?.role).toBeNull()

    const client = fakeClient([{ path: 'Drafts', flags: new Set(['\\Drafts']), fixture: fx([]) }])
    await syncAccount(client, dao, account)
    expect(dao.folders.get(folderId)?.role).toBe('drafts')
  })
})

describe('syncAccount — folder structure reconcile (#35)', () => {
  it('prunes a folder the server no longer lists, cascading its mail', async () => {
    const account = makeAccount()
    // First sweep sees INBOX + Work; both finish (initial_synced), Work holds a message.
    await syncAccount(
      fakeClient([
        { path: 'INBOX', fixture: fx([1]) },
        { path: 'Work', fixture: fx([2]) }
      ]),
      dao,
      account
    )
    const work = dao.folders.getByName(account.id, 'Work')!
    const workMsgId = dao.messages.listByFolder(work.id)[0].id

    // Work is deleted server-side → the next LIST omits it. The reconcile drops the local row…
    await syncAccount(fakeClient([{ path: 'INBOX', fixture: fx([1]) }]), dao, account)

    expect(dao.folders.getByName(account.id, 'Work')).toBeUndefined()
    expect(dao.messages.get(workMsgId)).toBeUndefined() // FK ON DELETE CASCADE reaped its mail
    expect(dao.folders.getByName(account.id, 'INBOX')).toBeDefined() // the listed folder stays
  })

  it('keeps a locally-created folder the sweep has not synced yet (initial_synced guard)', async () => {
    const account = makeAccount()
    // A folder made via the #35 CRUD path: local row exists, but no sweep has run it yet
    // (initial_synced defaults to 0). It is absent from this sweep's server LIST.
    dao.folders.create({ account_id: account.id, name: 'Receipts' })

    await syncAccount(fakeClient([{ path: 'INBOX', fixture: fx([1]) }]), dao, account)

    // Not pruned — the guard exempts a folder we have never fully swept from the server.
    expect(dao.folders.getByName(account.id, 'Receipts')).toBeDefined()
  })
})
