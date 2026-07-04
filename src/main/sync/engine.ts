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
import { type FetchClient, fetchEnvelopes } from './envelopes'
import { type FolderClient, syncFolder } from './folders'
import { storeEnvelopes } from './messages'
import { rebuildThreads } from './threading'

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
}

/** Thrown by `syncAccount` when its AbortSignal fires — a clean stop, not a failure. */
export class SyncCancelledError extends Error {
  constructor() {
    super('sync cancelled')
    this.name = 'SyncCancelledError'
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new SyncCancelledError()
}

/**
 * Selectable folders to sweep: every LISTed mailbox that isn't `\Noselect` (a pure
 * container node holds no messages). Server order is kept — INBOX first on most servers.
 */
export async function defaultListFolders(client: SyncClient): Promise<string[]> {
  const boxes = await client.list()
  return boxes.filter((b) => !b.flags?.has('\\Noselect')).map((b) => b.path)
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
  const { signal, onProgress, pageSize } = opts
  const folders = await defaultListFolders(client)

  let folderIndex = 0
  for (const name of folders) {
    folderIndex += 1
    throwIfAborted(signal)

    // #77: EXAMINE + record UIDVALIDITY/UIDNEXT/HIGHESTMODSEQ (and flag a resync on a
    // UIDVALIDITY change). syncFolder opens *and closes* the mailbox, so we re-open below.
    const { folderId, needsResync } = await syncFolder(client, dao, account, name)
    const folder = dao.folders.get(folderId)

    // Resume: a completed folder with no pending resync is skipped wholesale.
    if (folder?.initial_synced && !needsResync) continue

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
      // Swept end to end — mark done and clear the resume floor.
      dao.folders.update(folderId, { initial_synced: 1, sync_cursor: null })
    } finally {
      await client.mailboxClose()
    }
  }

  // #81: (re)group the account's messages once its folders are populated.
  rebuildThreads(dao, account.id)
  onProgress?.({
    accountId: account.id,
    folder: null,
    folderIndex: folders.length,
    folderCount: folders.length,
    stored: 0,
    done: true
  })
}
