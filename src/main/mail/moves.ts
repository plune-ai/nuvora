import { logger } from '@main/logger'
/**
 * Move actions (#32): the main-side service behind `mail:move` and `mail:moveToFolder`.
 *
 * A message leaves its current feed in three moves, mirroring the flag service: (1) an optimistic
 * local **remove** so the row disappears at once; (2) a `mail:removed` **push** so every open view
 * drops that row without a refetch; and (3) a **queued IMAP move** through the offline outbox (#31),
 * which survives being offline and replays with backoff. Best-effort but never loses mail: the server
 * copy isn't touched until the move lands, so a give-up (offline past the retry cap) simply leaves the
 * message where it was on the server, recovered locally on the next full folder resync. (Unlike a
 * flag, the incremental #83 sweep won't re-add a locally-removed-but-server-unchanged message — a
 * durable-move / re-insert-on-give-up follow-up.)
 *
 * Three destinations, one path (`applyMoveTo`):
 * - `moveToRole` — delete → Trash / archive → Archive, resolved by SPECIAL-USE role (#32.2).
 * - `moveToFolder` — any folder, of the same account (an in-account IMAP MOVE) **or another account**
 *   (a cross-account copy-then-delete). Which one is decided in the executor by whether the target
 *   folder's account differs (#32.3); this service just tags the change with `targetAccountId`.
 *
 * This module owns only the move *semantics*; the delivery (pool, retry, the actual IMAP) is the
 * outbox's + sync manager's, so it unit-tests with a fake DAO and a fake outbox, no IMAP socket.
 */
import type { Dao } from '@main/db/dao'
import type { Folder, Message } from '@main/db/models'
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
   * Move a message to its account's Trash (`'trash'`, delete) or Archive (`'archive'`) folder. No-op
   * for an unknown / UID-less message, an account with no folder for that role, or a message already
   * in the target folder.
   */
  moveToRole(messageId: number, target: MailMoveTarget): void
  /**
   * Move a message to an arbitrary folder by id — the same account (in-account MOVE) or another one
   * (cross-account copy-then-delete). No-op for an unknown / UID-less message, an unknown target
   * folder, or a message already in that folder.
   */
  moveToFolder(messageId: number, targetFolderId: number): void
}

export function createMailMoves(deps: MailMovesDeps): MailMoves {
  const { dao, outbox, emit } = deps

  /**
   * The shared body: given a message and a resolved destination folder, do the three moves. Guards
   * (UID-less, orphaned source, already-there) live here so both entry points are identical. Tags the
   * change with `targetAccountId` only when the destination is on a *different* account — its presence
   * is what routes the outbox to the cross-account saga.
   */
  const applyMoveTo = (msg: Message, dest: Folder | undefined): void => {
    // Only a synced message has a server copy to move; a UID-less row (local draft) is skipped.
    if (msg.uid == null) return
    const source = dao.folders.get(msg.folder_id)
    if (!source || !dest) return // orphaned row, or destination gone → nothing to move
    if (dest.id === source.id) return // already in the target folder — nothing to do

    // (1) Optimistic local remove — the message leaves the current feed at once. (source.name and
    //     msg.uid were captured above, before the row is gone.)
    dao.messages.remove(msg.id)
    // (2) Push the removal so open views drop the row (and close the pane if it was showing it).
    emit({ messageId: msg.id })
    // (3) Queue the server-side move. On success the destination folder's next sweep re-creates the
    //     row there (new UID); the source-folder row is reaped by the #84 vanished-UID pass.
    const change: MoveChange = {
      sourceFolder: source.name,
      uid: msg.uid,
      targetFolder: dest.name
    }
    if (dest.account_id !== msg.account_id) change.targetAccountId = dest.account_id
    outbox.enqueueMove(msg.account_id, change)
  }

  return {
    moveToRole(messageId, target): void {
      const msg = dao.messages.get(messageId)
      if (!msg) return
      const dest = dao.folders.getByRole(msg.account_id, target)
      // No Trash/Archive folder on this account → can't move; leave the row put and no-op.
      // ponytail: supported providers advertise these via SPECIAL-USE (#159); a no-target fallback
      // (expunge-in-place for delete, or create-folder) is a follow-up, not worth guessing here.
      if (!dest) {
        logger.warn(`[mail] no '${target}' folder for account ${msg.account_id}; move skipped`)
        return
      }
      applyMoveTo(msg, dest)
    },

    moveToFolder(messageId, targetFolderId): void {
      const msg = dao.messages.get(messageId)
      if (!msg) return
      // The target folder is chosen from the sidebar's own folder list, so an unknown id here means a
      // stale renderer — just no-op (applyMoveTo also guards it).
      applyMoveTo(msg, dao.folders.get(targetFolderId))
    }
  }
}
