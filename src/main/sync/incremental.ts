/**
 * Incremental (CONDSTORE) catch-up for an already-synced folder (#83).
 *
 * Once #82's initial sweep marks a folder `initial_synced`, re-listing every UID on each
 * pass is wasteful — almost nothing changed. `incrementalSyncFolder` asks the server only
 * for what moved since the last checkpoint:
 *
 *  - **Flag changes** — `FETCH 1:* (UID FLAGS) (CHANGEDSINCE <highest_modseq>)` returns just
 *    the messages whose MODSEQ advanced (read / replied / flagged / deleted since last sync).
 *    Their \Seen/\Flagged/\Answered/\Deleted are written back via `dao.messages.setFlags`.
 *  - **New mail** — any UID at or above the stored UIDNEXT is one we have never seen; its full
 *    envelope is fetched (reusing #78's `ENVELOPE_FIELDS`) and stored (reusing #79's `storeEnvelopes`).
 *
 * The checkpoint (`highest_modseq`, `uid_next`) is advanced only AFTER a clean pass — the same
 * "persist the work, then move the checkpoint" invariant #82 applied to `sync_cursor`, so an
 * abort mid-pass just re-runs the same CHANGEDSINCE next time (flag writes are idempotent).
 *
 * Fallback: a server without CONDSTORE (no HIGHESTMODSEQ), or a folder synced before a MODSEQ
 * was recorded (`highest_modseq` NULL), gets a full `FETCH 1:* (UID FLAGS)` and every flag is
 * compared — correct, just not cheap.
 *
 * A UIDVALIDITY change renumbered the mailbox, voiding every cached UID: the folder is demoted
 * back to `initial_synced = 0` and the caller (`engine.ts`) re-runs a full initial sweep.
 *
 * Pure orchestration over a structural client (ImapFlow satisfies it) + the Dao, so it
 * unit-tests against a fake client + node:sqlite with no socket or Electron.
 */
import type { FetchMessageObject } from 'imapflow'

import type { Account, Folder } from '@main/db/models'
import type { Dao } from '@main/db/dao'
import { throwIfAborted } from './cancel'
import { ENVELOPE_FIELDS, type FetchClient } from './envelopes'
import type { FolderClient } from './folders'
import { storeEnvelopes, toFlags } from './messages'

/** The IMAP surface an incremental pass drives; ImapFlow (and the engine's `SyncClient`) satisfies it. */
export interface IncrementalClient extends FolderClient {
  fetch: FetchClient['fetch']
}

export interface IncrementalOptions {
  /** Aborts the pass at the next fetch boundary; the checkpoint is left untouched so it re-runs. */
  signal?: AbortSignal
}

export interface IncrementalResult {
  /** Known-UID rows whose flags were rewritten. */
  flagUpdates: number
  /** New-UID envelopes fetched and stored. */
  newMessages: number
  /** True when the CONDSTORE fast path ran; false on the full-scan fallback. */
  usedCondstore: boolean
  /** True when a UIDVALIDITY change demoted the folder — the caller must run a full resync. */
  resynced: boolean
}

/**
 * Catch a fully-synced folder up to the server: reconcile changed flags and pull new mail
 * since the stored checkpoint. See the module header for the CONDSTORE / fallback / resync paths.
 */
export async function incrementalSyncFolder(
  client: IncrementalClient,
  dao: Dao,
  account: Account,
  folder: Folder,
  opts: IncrementalOptions = {}
): Promise<IncrementalResult> {
  const { signal } = opts

  const mbox = await client.mailboxOpen(folder.name, { readOnly: true })
  try {
    // A UIDVALIDITY change renumbered the mailbox → every cached UID is void. Demote to a full
    // initial sweep; the caller re-runs it (syncFolder records the new validity + clears state).
    if (folder.uid_validity != null && Number(mbox.uidValidity) !== folder.uid_validity) {
      dao.folders.update(folder.id, { initial_synced: 0 })
      return { flagUpdates: 0, newMessages: 0, usedCondstore: false, resynced: true }
    }

    // The CONDSTORE fast path needs both a server MODSEQ and a stored floor to compare against.
    const usedCondstore = mbox.highestModseq != null && folder.highest_modseq != null
    const fetchOpts = usedCondstore
      ? { uid: true as const, changedSince: BigInt(folder.highest_modseq!) }
      : { uid: true as const }

    // FLAGS for the changed (CONDSTORE) or all (fallback) messages. '1:*' = the whole mailbox.
    const changed: FetchMessageObject[] = []
    for await (const m of client.fetch('1:*', { uid: true, flags: true }, fetchOpts)) {
      throwIfAborted(signal)
      changed.push(m)
    }

    // Partition: a UID at/above the last-seen UIDNEXT is new mail; anything below is a known
    // row whose flags may have moved. (New mail also appears here — it has a fresh high MODSEQ.)
    const floor = folder.uid_next ?? Number.POSITIVE_INFINITY
    const newUids: number[] = []
    let flagUpdates = 0
    for (const m of changed) {
      if (m.uid == null) continue
      if (m.uid >= floor) newUids.push(m.uid)
      else if (dao.messages.setFlags(folder.id, m.uid, toFlags(m.flags))) flagUpdates += 1
    }

    // New mail: fetch full envelopes for the unseen UIDs and store them (#78 fields, #79 upsert).
    let newMessages = 0
    if (newUids.length) {
      const envelopes: FetchMessageObject[] = []
      const range = newUids.sort((a, b) => a - b)
      for await (const m of client.fetch(range, ENVELOPE_FIELDS, { uid: true })) {
        throwIfAborted(signal)
        envelopes.push(m)
      }
      newMessages = storeEnvelopes(dao, account.id, folder.id, envelopes).upserted
    }

    // Clean pass → advance the checkpoint to the mailbox's current sync points. (An abort threw
    // above, leaving the old checkpoint so the next run re-fetches the same CHANGEDSINCE window.)
    dao.folders.update(folder.id, {
      highest_modseq: mbox.highestModseq != null ? String(mbox.highestModseq) : null,
      uid_next: mbox.uidNext
    })
    return { flagUpdates, newMessages, usedCondstore, resynced: false }
  } finally {
    await client.mailboxClose()
  }
}
