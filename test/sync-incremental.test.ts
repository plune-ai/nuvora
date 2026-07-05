import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import type { FetchMessageObject } from 'imapflow'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema003 from '../src/main/db/migrations/003_folder_sync_state.sql?raw'
import schema004 from '../src/main/db/migrations/004_sync_checkpoint.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import type { Account, Folder, MessageFlags } from '../src/main/db/models'
import type { MailboxView } from '../src/main/sync/folders'
import { SyncCancelledError } from '../src/main/sync/engine'
import { incrementalSyncFolder, type IncrementalClient } from '../src/main/sync/incremental'

// Same node:sqlite substitution as the other sync tests (better-sqlite3 can't load under
// Vitest). Schema is the shipped migration SQL — 001 + 003 + 004 + 005 — so the store's
// checkpoint (folders) and flag (messages) columns exist without drifting from production DDL.

let raw: DatabaseSync
let dao: Dao
let accountId: number
let account: Account

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema003)
  raw.exec(schema004)
  raw.exec(schema005)
  dao = createDao(raw as unknown as Database)
  accountId = dao.accounts.create({ email: 'a@x.com', provider: 'imap', auth_type: 'password' })
  account = dao.accounts.get(accountId)!
})

/** A fully-synced INBOX row with a stored checkpoint; `over` flips UIDVALIDITY / floor / MODSEQ. */
function seedFolder(
  over: { uidValidity?: number; uidNext?: number; highestModseq?: string | null } = {}
): Folder {
  const id = dao.folders.create({
    account_id: accountId,
    name: 'INBOX',
    uid_validity: over.uidValidity ?? 100,
    uid_next: over.uidNext ?? 10,
    highest_modseq: over.highestModseq === undefined ? '1000' : over.highestModseq
  })
  dao.folders.update(id, { initial_synced: 1 })
  return dao.folders.get(id)!
}

/** A pre-existing message row whose flags an incremental pass may rewrite. */
function seedMessage(folderId: number, uid: number, flags: Partial<MessageFlags> = {}): void {
  dao.messages.create({
    account_id: accountId,
    folder_id: folderId,
    uid,
    seen: flags.seen ?? 0,
    flagged: flags.flagged ?? 0,
    answered: flags.answered ?? 0,
    deleted: flags.deleted ?? 0
  })
}

function view(over: Partial<MailboxView> = {}): MailboxView {
  return { uidValidity: 100n, uidNext: 10, exists: 0, ...over }
}

/** A fetched message; `over` replaces any top-level field (flags, modseq, envelope…). */
function msg(uid: number, over: Partial<FetchMessageObject> = {}): FetchMessageObject {
  return {
    seq: uid,
    uid,
    size: 1000,
    flags: new Set<string>(),
    envelope: {
      date: new Date(uid * 1000),
      subject: `Subject ${uid}`,
      messageId: `<msg-${uid}@x.com>`,
      from: [{ name: 'Alice', address: 'alice@x.com' }],
      to: [{ name: 'Bob', address: 'bob@x.com' }]
    },
    ...over
  } as FetchMessageObject
}

/**
 * A single-mailbox fake IMAP client. `fetch` records the options it was called with and
 * models the server: a `'1:*'` range with `changedSince` yields only messages whose MODSEQ
 * advanced past it (how CONDSTORE filters server-side); without it, every message; an
 * explicit UID list yields exactly those (the new-mail envelope fetch).
 */
function fakeClient(mailbox: {
  view: MailboxView
  messages: FetchMessageObject[]
}): IncrementalClient & { fetchOpts: Array<{ changedSince?: bigint }> } {
  const fetchOpts: Array<{ changedSince?: bigint }> = []
  let open = false
  return {
    fetchOpts,
    async mailboxOpen(): Promise<MailboxView> {
      open = true
      return mailbox.view
    },
    async mailboxClose(): Promise<void> {
      open = false
    },
    async *fetch(range, _query, options): AsyncGenerator<FetchMessageObject> {
      if (!open) throw new Error('fetch with no mailbox open')
      fetchOpts.push(options)
      if (typeof range === 'string') {
        const since = options.changedSince
        for (const m of mailbox.messages) {
          if (since == null || (m.modseq != null && m.modseq > since)) yield m
        }
        return
      }
      for (const uid of range) {
        const m = mailbox.messages.find((x) => x.uid === uid)
        if (m) yield m
      }
    }
  }
}

describe('incrementalSyncFolder', () => {
  it('reconciles changed flags via CONDSTORE, passing CHANGEDSINCE the stored MODSEQ', async () => {
    const folder = seedFolder({ uidNext: 10, highestModseq: '1000' })
    seedMessage(folder.id, 1, {}) // server will report it now \Seen
    seedMessage(folder.id, 2, { seen: 1 }) // unchanged → server won't return it

    const client = fakeClient({
      view: view({ highestModseq: 2000n, uidNext: 10 }),
      messages: [
        msg(1, { flags: new Set(['\\Seen']), modseq: 1500n }), // advanced past 1000 → returned
        msg(2, { flags: new Set(['\\Seen']), modseq: 500n }) // below 1000 → filtered out
      ]
    })

    const res = await incrementalSyncFolder(client, dao, account, folder)

    expect(res).toMatchObject({ usedCondstore: true, flagUpdates: 1, newMessages: 0 })
    expect(client.fetchOpts[0]).toMatchObject({ changedSince: 1000n })

    const seenByUid = new Map(dao.messages.listByFolder(folder.id).map((r) => [r.uid, r.seen]))
    expect(seenByUid.get(1)).toBe(1) // flipped by the pass
    expect(seenByUid.get(2)).toBe(1) // seed value, untouched
    // Clean pass advanced the checkpoint to the mailbox's current sync points.
    expect(dao.folders.get(folder.id)).toMatchObject({ highest_modseq: '2000', uid_next: 10 })
  })

  it('applies flag changes and new mail in one pass, mirroring all four flags', async () => {
    const folder = seedFolder({ uidNext: 10, highestModseq: '1000' })
    seedMessage(folder.id, 5, {})

    const client = fakeClient({
      view: view({ highestModseq: 2000n, uidNext: 11 }),
      messages: [
        msg(5, { flags: new Set(['\\Seen', '\\Answered', '\\Deleted']), modseq: 1500n }), // known → flags
        msg(10, { modseq: 1800n }) // at the old UIDNEXT floor → new mail
      ]
    })

    const res = await incrementalSyncFolder(client, dao, account, folder)

    expect(res).toMatchObject({ flagUpdates: 1, newMessages: 1, usedCondstore: true })
    const byUid = new Map(dao.messages.listByFolder(folder.id).map((r) => [r.uid, r]))
    expect(byUid.get(5)).toMatchObject({ seen: 1, flagged: 0, answered: 1, deleted: 1 })
    expect(byUid.get(10)).toMatchObject({ uid: 10, subject: 'Subject 10' })
    expect(dao.folders.get(folder.id)!.uid_next).toBe(11)
  })

  it('falls back to a full flag scan when no MODSEQ is stored (no CHANGEDSINCE)', async () => {
    const folder = seedFolder({ uidNext: 10, highestModseq: null })
    seedMessage(folder.id, 1, {})

    const client = fakeClient({
      view: view({ highestModseq: undefined, uidNext: 10 }),
      messages: [msg(1, { flags: new Set(['\\Flagged']) })] // no modseq needed — full scan
    })

    const res = await incrementalSyncFolder(client, dao, account, folder)

    expect(res.usedCondstore).toBe(false)
    expect(client.fetchOpts[0]).not.toHaveProperty('changedSince')
    expect(dao.messages.listByFolder(folder.id)[0].flagged).toBe(1)
    // Server has no CONDSTORE → checkpoint MODSEQ stays NULL.
    expect(dao.folders.get(folder.id)!.highest_modseq).toBeNull()
  })

  it('demotes the folder to a full resync when UIDVALIDITY changed (no fetch)', async () => {
    const folder = seedFolder({ uidValidity: 100, uidNext: 10, highestModseq: '1000' })

    const client = fakeClient({
      view: view({ uidValidity: 999n, highestModseq: 2000n, uidNext: 10 }),
      messages: [msg(1, { flags: new Set(['\\Seen']), modseq: 1500n })]
    })

    const res = await incrementalSyncFolder(client, dao, account, folder)

    expect(res).toMatchObject({ resynced: true, flagUpdates: 0, newMessages: 0 })
    // Demoted for the caller to re-sweep; no flag fetch ran; checkpoint left untouched.
    expect(dao.folders.get(folder.id)).toMatchObject({ initial_synced: 0, highest_modseq: '1000' })
    expect(client.fetchOpts).toHaveLength(0)
  })

  it('aborts without advancing the checkpoint, so the next run re-fetches', async () => {
    const folder = seedFolder({ uidNext: 10, highestModseq: '1000' })
    const controller = new AbortController()
    controller.abort()

    const client = fakeClient({
      view: view({ highestModseq: 2000n, uidNext: 10 }),
      messages: [msg(1, { flags: new Set(['\\Seen']), modseq: 1500n })]
    })

    await expect(
      incrementalSyncFolder(client, dao, account, folder, { signal: controller.signal })
    ).rejects.toBeInstanceOf(SyncCancelledError)

    // Checkpoint untouched → the re-run uses the same CHANGEDSINCE window (flag writes idempotent).
    expect(dao.folders.get(folder.id)!.highest_modseq).toBe('1000')
  })
})
