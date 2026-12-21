/**
 * Read/star flag actions (#32): the main-side service behind `mail:setFlags` and mark-read-on-open.
 *
 * A flag change is applied in three moves: (1) an **optimistic local write** so the UI reflects it
 * at once; (2) a `mail:flags` **push** so every open view patches that row without a refetch; and
 * (3) a **queued IMAP STORE** through the offline outbox (#31) so the change survives being offline
 * and replays with backoff. The #83 CONDSTORE sweep stays the server-of-truth — if the queued STORE
 * never lands, the next sweep reconciles the local state back to the server's, which is exactly the
 * conflict-resolution the mailbox-actions DoD asks for.
 *
 * The delivery mechanics (pool, retry, give-up) live in the outbox; this module owns only the flag
 * *semantics* — desired-state → local write + IMAP flag deltas — so it unit-tests with a fake DAO
 * and a fake outbox, no IMAP socket.
 */
import type { Dao } from '@main/db/dao'
import type { MailFlagsEvent, MessageFlagChanges } from '@shared/ipc'
import type { FlagChange } from './outbox'

export interface MailFlagsDeps {
  dao: Dao
  /** The offline outbox (#31) — only its flag-enqueue seam is used here. */
  outbox: { enqueueFlag(accountId: number, change: FlagChange): void }
  /** Push the new flag state to open renderer views. Injected so it no-ops when no window is up. */
  emit: (event: MailFlagsEvent) => void
}

export interface MailFlags {
  /**
   * Set a message's read/star state to the desired flags. Idempotent (no-op when nothing changes),
   * and scoped to synced messages — a message with no server UID (a local-only draft) has no
   * read-state to track, so it's skipped entirely.
   */
  setFlags(messageId: number, changes: MessageFlagChanges): void
}

export function createMailFlags(deps: MailFlagsDeps): MailFlags {
  const { dao, outbox, emit } = deps
  return {
    setFlags(messageId, changes): void {
      const msg = dao.messages.get(messageId)
      // Read/star only apply to synced messages; a UID-less row (draft / never-synced) is skipped.
      if (!msg || msg.uid == null) return

      const seen = changes.seen ?? msg.seen === 1
      const flagged = changes.flagged ?? msg.flagged === 1
      // Idempotent: desired state already matches → no local write, no push, no STORE.
      if (seen === (msg.seen === 1) && flagged === (msg.flagged === 1)) return

      const folder = dao.folders.get(msg.folder_id)
      if (!folder) return // orphaned row (folder gone) — nothing to STORE against

      // (1) Optimistic local write. `answered`/`deleted` are untouched by a read/star action; the
      //     sweep (#83) remains server-of-truth and will reconcile if the queued STORE never lands.
      dao.messages.setFlags(msg.folder_id, msg.uid, {
        seen: seen ? 1 : 0,
        flagged: flagged ? 1 : 0,
        answered: msg.answered,
        deleted: msg.deleted
      })
      // (2) Push the new state so open views patch this one row in place.
      emit({ messageId: msg.id, seen, flagged })

      // (3) Queue the server-side STORE as flag deltas against the pre-change state.
      const add: string[] = []
      const remove: string[] = []
      if (seen !== (msg.seen === 1)) (seen ? add : remove).push('\\Seen')
      if (flagged !== (msg.flagged === 1)) (flagged ? add : remove).push('\\Flagged')
      outbox.enqueueFlag(msg.account_id, { folder: folder.name, uid: msg.uid, add, remove })
    }
  }
}
