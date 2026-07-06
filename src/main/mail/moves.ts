/**
 * Delete / archive actions (#32): the main-side service behind `mail:move`.
 *
 * A message leaves the inbox in three moves, mirroring the flag service: (1) an optimistic local
 * **remove** so the row disappears at once; (2) a `mail:removed` **push** so every open view drops
 * that row without a refetch; and (3) a **queued IMAP MOVE** through the offline outbox (#31) to the
 * target SPECIAL-USE folder, which survives being offline and replays with backoff. The move is
 * best-effort but never loses mail: the server copy isn't touched until the MOVE lands, so a give-up
 * (offline past the retry cap) simply leaves the message where it was on the server, recovered locally
 * on the next full folder resync. (Unlike a flag, the incremental #83 sweep won't re-add a
 * locally-removed-but-server-unchanged message — a durable-move / re-insert-on-give-up follow-up.)
 *
 * Same-account only: delete → Trash and archive → Archive both target a folder in the message's own
 * account, resolved by role (`folders.role`, populated from SPECIAL-USE in sync #159). Cross-account
 * move is #32.3. This module owns only the move *semantics*; the delivery (pool, retry) is the
 * outbox's, so it unit-tests with a fake DAO and a fake outbox, no IMAP socket.
 */
import type { Dao } from '@main/db/dao'
import type { MailMoveTarget, MailRemovedEvent } from '@shared/ipc'
import type { MoveChange } from './outbox'

export interface MailMovesDeps {
  dao: Dao
  /** The offline outbox (#31) — only its move-enqueue seam is used here. */
  outbox: { enqueueMove(accountId: number, change: MoveChange): void }
  /** Push the removal to open renderer views. Injected so it no-ops when no window is up. */
  emit: (event: MailRemovedEvent) => void
}

export interface MailMoves {
  /**
   * Move a message out of the inbox to its account's Trash (`'trash'`, delete) or Archive
   * (`'archive'`) folder. No-op for an unknown / UID-less message, an account with no folder for
   * that role, or a message already in the target folder.
   */
  moveToRole(messageId: number, target: MailMoveTarget): void
}

export function createMailMoves(deps: MailMovesDeps): MailMoves {
  const { dao, outbox, emit } = deps
  return {
    moveToRole(messageId, target): void {
      const msg = dao.messages.get(messageId)
      // Only a synced message has a server copy to move; a UID-less row (local draft) is skipped.
      if (!msg || msg.uid == null) return

      const source = dao.folders.get(msg.folder_id)
      if (!source) return // orphaned row (folder gone) — nothing to move
      const dest = dao.folders.getByRole(msg.account_id, target)
      // No Trash/Archive folder on this account → can't move; leave the row put and no-op.
      // ponytail: supported providers advertise these via SPECIAL-USE (#159); a no-target fallback
      // (expunge-in-place for delete, or create-folder) is a follow-up, not worth guessing here.
      if (!dest) {
        console.warn(`[mail] no '${target}' folder for account ${msg.account_id}; move skipped`)
        return
      }
      if (dest.id === source.id) return // already in the target folder — nothing to do

      // (1) Optimistic local remove — the message leaves the current feed at once. (source.name and
      //     msg.uid were captured above, before the row is gone.)
      dao.messages.remove(messageId)
      // (2) Push the removal so open views drop the row (and close the pane if it was showing it).
      emit({ messageId })
      // (3) Queue the server-side MOVE. On success the destination folder's next sweep re-creates
      //     the row there (new UID); the source-folder row is reaped by the #84 vanished-UID pass.
      outbox.enqueueMove(msg.account_id, {
        sourceFolder: source.name,
        uid: msg.uid,
        targetFolder: dest.name
      })
    }
  }
}
