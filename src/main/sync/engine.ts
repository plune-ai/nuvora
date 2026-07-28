/**
 * Initial-sync orchestrator (#82).
 *
 * `syncAccount` drives the bottom-up modules (#77–#81) for one account: list its
 * folders, and for each — record sync points (#77 `syncFolder`), fetch envelopes in
 * newest-first pages (#78), persist them (#79), advancing a resume checkpoint after
 * every committed page — then group the account's messages into threads (#81). It emits
 * progress and honours an AbortSignal, resuming from each folder's checkpoint on a later
 * run.
 *
 * Pure orchestration: the only injected dependency is the IMAP `client` (structural —
 * ImapFlow satisfies it), so it unit-tests against a fake client + node:sqlite Dao with
 * no socket, Electron or mailparser. Opening the real connection and streaming progress
 * to a window is the manager's job (./manager).
 */
import type { Account } from '@main/db/models'
import type { Dao } from '@main/db/dao'
import type { SyncProgressEvent } from '@shared/ipc'
import { throwIfAborted } from './cancel'
import { type FetchClient, fetchEnvelopes } from './envelopes'
import { type FolderClient, syncFolder } from './folders'
import { incrementalSyncFolder } from './incremental'
import { storeEnvelopes } from './messages'
import { rebuildThreads } from './threading'

// SyncCancelledError lives in ./cancel now (shared with the incremental pass); re-export it
// so callers and tests keep importing it — and syncAccount — from the orchestrator.
export { SyncCancelledError } from './cancel'

/** One entry of an IMAP LIST response; ImapFlow's `ListResponse` satisfies it. */
export interface MailboxListEntry {
  path: string
  flags: Set<string>
}

/** The IMAP surface the orchestrator drives; ImapFlow satisfies it. */
export interface SyncClient extends FolderClient, FetchClient {
  list(): Promise<MailboxListEntry[]>
}

export interface SyncAccountOptions {
  /** Aborts the sweep at the next page/folder boundary; the checkpoint stays consistent. */
  signal?: AbortSignal
  /** Progress callback: one per committed page, plus a terminal `done` event. */
  onProgress?: (progress: SyncProgressEvent) => void
  /** Envelope page size, forwarded to #78. */
  pageSize?: number
  /**
   * Called once at the end of a sweep with the ids of mail that ARRIVED during it — the incremental
   * path only (#38). Injected, so the sync layer never imports the rule engine; main wires it up.
   *
   * An initial sweep is deliberately excluded: it imports mail that already existed, and running
   * rules over a mailbox's whole history on first sync would file thousands of messages nobody
   * asked to have filed. The manual run covers existing mail, on demand.
   */
  onNewMessages?: (messageIds: number[]) => void
}

/** A selectable folder to sweep, with its resolved SPECIAL-USE role (#159). */
export interface FolderToSync {
  name: string
  /** 'drafts' | 'sent' | … from the mailbox's SPECIAL-USE flag, or null for an ordinary folder. */
  role: string | null
}

/** IMAP SPECIAL-USE (RFC 6154) attribute → our `folders.role` value. */
const ROLE_BY_FLAG: ReadonlyArray<readonly [string, string]> = [
  ['\\Drafts', 'drafts'],
  ['\\Sent', 'sent'],
  ['\\Junk', 'junk'],
  ['\\Trash', 'trash'],
  ['\\Archive', 'archive']
]

/**
 * Map a mailbox's LIST flags to a well-known role (#159). The server advertises SPECIAL-USE
 * attributes (`\Drafts`, `\Sent`, …) as flags; the drafts feed and draft APPEND (#159) need to
 * find the Drafts folder by role, so we record it here. Null when the mailbox has no such flag.
 */
export function folderRole(flags?: Set<string>): string | null {
  if (!flags) return null
  for (const [flag, role] of ROLE_BY_FLAG) if (flags.has(flag)) return role
  return null
}

/**
 * Selectable folders to sweep: every LISTed mailbox that isn't `\Noselect` (a pure
 * container node holds no messages), each with its resolved SPECIAL-USE role (#159).
 * Server order is kept — INBOX first on most servers.
 */
export async function defaultListFolders(client: SyncClient): Promise<FolderToSync[]> {
  const boxes = await client.list()
  return boxes
    .filter((b) => !b.flags?.has('\\Noselect'))
    .map((b) => ({ name: b.path, role: folderRole(b.flags) }))
}

/**
 * Sweep one account's folders into the local store, resuming from each folder's
 * checkpoint and emitting progress. Throws {@link SyncCancelledError} if aborted.
 */
export async function syncAccount(
  client: SyncClient,
  dao: Dao,
  account: Account,
  opts: SyncAccountOptions = {}
): Promise<void> {
  const { signal, onProgress, pageSize, onNewMessages } = opts
  const folders = await defaultListFolders(client)

  // New mail (an initial sweep or an incremental pickup) or an expunge (#84) changes thread
  // membership; a flag-only incremental pass leaves it untouched and must not trigger a rebuild.
  let storedAny = false
  // Mail that ARRIVED during this sweep (#38) — handed to the rule engine once, at the end.
  const arrived: number[] = []
  let folderIndex = 0
  for (const { name, role } of folders) {
    folderIndex += 1
    throwIfAborted(signal)

    // #83: a folder whose initial sweep already finished gets a cheap incremental catch-up
    // (CONDSTORE flag changes + new mail) instead of being re-swept. Only a UIDVALIDITY
    // change — which voids every cached UID — demotes it back to a full initial sweep below.
    const synced = dao.folders.getByName(account.id, name)
    if (synced?.initial_synced) {
      // #159: this branch skips syncFolder (which sets role), so backfill the role here for a
      // folder swept before role tracking existed — the drafts feed/APPEND resolve by role.
      if (role != null && synced.role !== role) dao.folders.update(synced.id, { role })
      const res = await incrementalSyncFolder(client, dao, account, synced, { signal })
      if (res.newMessages > 0 || res.deletions > 0) storedAny = true
      arrived.push(...res.newMessageIds)
      onProgress?.({
        accountId: account.id,
        folder: name,
        folderIndex,
        folderCount: folders.length,
        stored: res.newMessages,
        done: false
      })
      if (!res.resynced) continue
    }

    // #77: EXAMINE + record UIDVALIDITY/UIDNEXT/HIGHESTMODSEQ (and flag a resync on a
    // UIDVALIDITY change). syncFolder opens *and closes* the mailbox, so we re-open below.
    const { folderId, needsResync } = await syncFolder(client, dao, account, name, role)
    const folder = dao.folders.get(folderId)

    // A UIDVALIDITY change voided the cached UIDs — restart this folder from the top.
    let fromUid: number | undefined
    if (needsResync) {
      dao.folders.update(folderId, { sync_cursor: null })
    } else {
      fromUid = folder?.sync_cursor ?? undefined
    }

    // #78 assumes an open mailbox; #77 left it closed → re-EXAMINE for the fetch.
    // ponytail: a second EXAMINE per folder; fold into one open if it ever shows on a profile.
    await client.mailboxOpen(name, { readOnly: true })
    let stored = 0
    try {
      for await (const page of fetchEnvelopes(client, { fromUid, pageSize })) {
        throwIfAborted(signal)
        // #79 commits the page atomically; only THEN advance the checkpoint, so an abort
        // or crash resumes strictly below a fully-persisted page — never half a page.
        const result = storeEnvelopes(dao, account.id, folderId, page.messages)
        dao.folders.update(folderId, { sync_cursor: page.cursor })
        stored += result.upserted
        onProgress?.({
          accountId: account.id,
          folder: name,
          folderIndex,
          folderCount: folders.length,
          stored,
          done: false
        })
      }
      // Swept end to end — mark done, clear the resume floor and any stale resync flag.
      dao.folders.update(folderId, { initial_synced: 1, sync_cursor: null, needs_resync: 0 })
    } finally {
      await client.mailboxClose()
    }
    if (stored > 0) storedAny = true
  }

  // #35: reconcile the local folder set against the authoritative server LIST. A folder deleted
  // (or renamed away) server-side otherwise lingers forever — a ghost in the move picker and a
  // UNIQUE(account_id, name) trap for a later re-create. Prune only folders we've fully swept
  // (initial_synced): one created locally (#35 CRUD) after this sweep's LIST snapshot isn't in
  // `folders` yet and must not be reaped. remove() FK-cascades its messages, attachments and their
  // FTS rows; a pruned folder's mail is a deletion, so flag a thread rebuild.
  const serverNames = new Set(folders.map((f) => f.name))
  for (const local of dao.folders.listByAccount(account.id)) {
    if (local.initial_synced && !serverNames.has(local.name)) {
      dao.folders.remove(local.id)
      storedAny = true
    }
  }

  // #81: (re)group the account's messages — but only when new mail actually landed. A sweep
  // that touched nothing but flags leaves thread membership unchanged, so a rebuild would
  // only churn thread ids (the stable-id reconcile is #85's follow-up, per the #81 note).
  if (storedAny) rebuildThreads(dao, account.id)
  // #38: rules run after threading, once per sweep rather than per folder — a rule that moves a
  // message must act on a store that has settled, and one call keeps the ordering obvious.
  if (arrived.length > 0) onNewMessages?.(arrived)
  onProgress?.({
    accountId: account.id,
    folder: null,
    folderIndex: folders.length,
    folderCount: folders.length,
    stored: 0,
    done: true
  })
}
