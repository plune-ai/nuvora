/**
 * Folder sync-point recording for initial sync (#77).
 *
 * Opens a mailbox read-only (EXAMINE) and records its IMAP sync points —
 * UIDVALIDITY, UIDNEXT, HIGHESTMODSEQ — into the `folders` row, creating the row on
 * first sight. A changed UIDVALIDITY means the server renumbered the mailbox, so
 * every cached UID is void: the folder is flagged `needs_resync` for #79 to act on.
 *
 * Takes a structural `FolderClient` (which `ImapFlow` satisfies) plus the `Dao`, so
 * the logic is unit-tested against node:sqlite with a fake client — no real IMAP.
 * The live connection it runs on is `openImap` (./connection); wiring the two into a
 * sync loop is #78+.
 */
import type { Account } from '@main/db/models'
import type { Dao } from '@main/db/dao'

/** The subset of an opened IMAP mailbox this module reads; `ImapFlow`'s MailboxObject satisfies it. */
export interface MailboxView {
  uidValidity: bigint | number
  uidNext: number
  /** Absent when the server lacks CONDSTORE. */
  highestModseq?: bigint | number
  exists: number
}

/** The subset of an IMAP client this module drives; `ImapFlow` satisfies it. */
export interface FolderClient {
  mailboxOpen(path: string, options: { readOnly: boolean }): Promise<MailboxView>
  mailboxClose(): Promise<void>
}

export interface FolderSyncResult {
  folderId: number
  uidValidity: number
  /** True when UIDVALIDITY changed and the folder was flagged for a full resync. */
  needsResync: boolean
}

/**
 * EXAMINE `folderName`, persist its sync points to `folders`, and report whether a
 * UIDVALIDITY change flagged the folder for a full resync. Idempotent: re-runs
 * update the same row. An empty folder needs no special handling — its sync points
 * are recorded like any other.
 */
export async function syncFolder(
  client: FolderClient,
  dao: Dao,
  account: Account,
  folderName: string,
  /** SPECIAL-USE role for this mailbox (#159), resolved from the LIST flags by the caller. */
  role: string | null = null
): Promise<FolderSyncResult> {
  const mbox = await client.mailboxOpen(folderName, { readOnly: true })
  try {
    // UIDVALIDITY/UIDNEXT are 32-bit → safe as JS numbers; HIGHESTMODSEQ is 64-bit,
    // kept as a string to avoid precision loss (NULL when the server has no CONDSTORE).
    const uidValidity = Number(mbox.uidValidity)
    const uidNext = mbox.uidNext
    const highestModseq = mbox.highestModseq != null ? String(mbox.highestModseq) : null

    // ponytail: plain read-then-write, no row lock — one sequential sync loop per
    // account, so there is no concurrent writer to this (account, folder) row.
    const existing = dao.folders.getByName(account.id, folderName)
    if (!existing) {
      const folderId = dao.folders.create({
        account_id: account.id,
        name: folderName,
        role,
        uid_validity: uidValidity,
        uid_next: uidNext,
        highest_modseq: highestModseq
      })
      return { folderId, uidValidity, needsResync: false }
    }

    // A changed UIDVALIDITY voids every cached UID — flag for full resync (#79).
    // Once set, the flag persists across syncs until the resync clears it.
    const needsResync = existing.uid_validity != null && existing.uid_validity !== uidValidity
    dao.folders.update(existing.id, {
      // Keep a known role if this LIST omitted the SPECIAL-USE flag (never downgrade to null) (#159).
      role: role ?? existing.role,
      uid_validity: uidValidity,
      uid_next: uidNext,
      highest_modseq: highestModseq,
      needs_resync: needsResync ? 1 : existing.needs_resync
    })
    return { folderId: existing.id, uidValidity, needsResync }
  } finally {
    await client.mailboxClose()
  }
}
