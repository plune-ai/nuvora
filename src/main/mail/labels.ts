/**
 * Apply/remove Gmail label actions (#35): the main-side service behind `mail:setLabel`.
 *
 * A label change is applied in the same three moves as a flag change ({@link createMailFlags}):
 * (1) an **optimistic local write** to `message_labels` so the chips update at once; (2) a
 * `mail:labels` **push** carrying the message's whole new label set so every open view patches that
 * row without a refetch; and (3) a **queued X-GM-LABELS STORE** through the offline outbox (#31) so
 * the change survives being offline and replays with backoff. The #83 CONDSTORE sweep stays the
 * server-of-truth — if the queued STORE never lands, the next sync re-captures X-GM-LABELS and
 * reconciles the local set back to the server's.
 *
 * Only the local acted-on row is updated optimistically; sibling rows of the same Gmail message
 * (it lives in several mailboxes) reflect the change on the next sweep — the cross-row consistency
 * the design accepts. The delivery mechanics live in the outbox; this module owns only the label
 * *semantics*, so it unit-tests with a fake DAO and a fake outbox, no IMAP socket.
 */
import type { Dao } from '@main/db/dao'
import type { MailLabelsEvent } from '@shared/ipc'
import type { LabelChange } from './outbox'

export interface MailLabelsDeps {
  dao: Dao
  /** The offline outbox (#31) — only its label-enqueue seam is used here. */
  outbox: { enqueueLabel(accountId: number, change: LabelChange): void }
  /** Push the new label set to open renderer views. Injected so it no-ops when no window is up. */
  emit: (event: MailLabelsEvent) => void
}

export interface MailLabels {
  /**
   * Add or remove a Gmail label on a message. Idempotent (a no-op when the label is already
   * present on an add, or already absent on a remove), and scoped to synced messages — a UID-less
   * row (a local-only draft) has no server message to label, so it's skipped.
   */
  setLabel(messageId: number, name: string, op: 'add' | 'remove'): void
}

export function createMailLabels(deps: MailLabelsDeps): MailLabels {
  const { dao, outbox, emit } = deps
  return {
    setLabel(messageId, name, op): void {
      const msg = dao.messages.get(messageId)
      // Labels only apply to synced messages; a UID-less row (draft / never-synced) is skipped.
      if (!msg || msg.uid == null) return
      const folder = dao.folders.get(msg.folder_id)
      if (!folder) return // orphaned row (folder gone) — nothing to STORE against
      const label = name.trim()
      if (!label) return // trust boundary: an empty label name is not a real label

      // Idempotent against the current set — a redundant add/remove does no local write, push or STORE.
      const current = dao.messageLabels.listForMessages([msg.id]).get(msg.id) ?? []
      if (op === 'add' ? current.includes(label) : !current.includes(label)) return

      // (1) Optimistic local write. `upsert` ensures the catalog row for an add; for a remove the
      //     label provably exists (it's in `current`), so upsert just returns its id.
      const labelId = dao.labels.upsert(msg.account_id, label)
      if (op === 'add') dao.messageLabels.add(msg.id, labelId)
      else dao.messageLabels.remove(msg.id, labelId)

      // (2) Push the whole new set so open views replace this row's chips in place.
      const labels = dao.messageLabels.listForMessages([msg.id]).get(msg.id) ?? []
      emit({ messageId: msg.id, labels })

      // (3) Queue the server-side X-GM-LABELS STORE (label names, delivered with `useLabels`).
      outbox.enqueueLabel(msg.account_id, {
        folder: folder.name,
        uid: msg.uid,
        add: op === 'add' ? [label] : [],
        remove: op === 'remove' ? [label] : []
      })
    }
  }
}
