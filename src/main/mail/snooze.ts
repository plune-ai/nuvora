/**
 * Message snooze (#36): the main-side service behind `mail:snooze` and the return scheduler.
 *
 * Unlike flags (#32), moves (#32) and labels (#35), snooze has **no IMAP counterpart** — the
 * protocol has no notion of "hide this until Tuesday". So nothing here is queued through the
 * offline outbox and nothing is reconciled against a server sweep: `messages.snooze_until` is
 * the entire state machine. Set = the row is hidden from the inbox feed; NULL = it's visible.
 *
 * Two moves per action:
 *  - **snooze** → write the return time, then push `mail:removed` so open feeds drop the row.
 *    That is the same push delete/archive already use, because from the feed's point of view
 *    the outcome is identical: the message is gone from this list.
 *  - **sweep** → clear every return time that has come due, push `mail:unsnoozed` so feeds
 *    refetch, and raise one notification so a returned message is noticed when the window
 *    isn't in front of the user.
 *
 * The clock and the notifier are injected, so the whole scheduler unit-tests with a fake DAO and
 * a frozen `now` — no timers, no Electron.
 */
import type { Dao, SnoozedListRow } from '@main/db/dao'
import type { MailRemovedEvent, MailUnsnoozedEvent } from '@shared/ipc'

export interface MailSnoozeDeps {
  dao: Dao
  /** Push a row's removal to open renderer views. Injected so it no-ops when no window is up. */
  emitRemoved: (event: MailRemovedEvent) => void
  /** Push the return of snoozed messages so open feeds refetch. */
  emitUnsnoozed: (event: MailUnsnoozedEvent) => void
  /**
   * Raise a user-visible notification for returned mail (#36 acceptance). Injected — the OS
   * notification lives in the main entry point, so this module stays Electron-free and testable.
   */
  notify: (title: string, body: string) => void
  /** The clock, injected so the scheduler tests against a frozen time. Defaults to `Date.now`. */
  now?: () => number
}

export interface MailSnooze {
  /**
   * Hide a message from the inbox until `until` (epoch ms). A time already in the past is
   * rejected — it would make the message vanish until the next sweep and then silently return,
   * which reads as a bug rather than a feature. No-op for an unknown message.
   *
   * Unlike flags/labels there is no `uid == null` guard: those skip UID-less rows because they
   * need a server message to STORE against, and snooze never talks to a server.
   */
  snooze(messageId: number, until: number): void
  /** Bring a snoozed message back now (an explicit "unsnooze" from the Snoozed view). */
  unsnooze(messageId: number): void
  /**
   * Return every message whose snooze time has passed: clear the column, push, and notify once
   * for the batch. Returns how many came back (0 = nothing due), so the caller can stay quiet
   * on an idle tick.
   */
  sweep(): number
}

/** The notification text for a batch of returned messages — one line, subject when it's a single one. */
function returnedText(rows: SnoozedListRow[]): string {
  if (rows.length === 1) return rows[0].subject?.trim() || '(no subject)'
  return `${rows.length} messages are back in your inbox.`
}

export function createMailSnooze(deps: MailSnoozeDeps): MailSnooze {
  const { dao, emitRemoved, emitUnsnoozed, notify } = deps
  const now = deps.now ?? Date.now

  return {
    snooze(messageId, until): void {
      const msg = dao.messages.get(messageId)
      if (!msg) return
      // Trust boundary: the renderer computes the timestamp from a preset/picker, so a
      // non-finite or past value means a bug or a clock skew — refuse rather than hide mail
      // that would need a sweep to come back.
      if (!Number.isFinite(until) || until <= now()) return

      if (!dao.messages.setSnooze(messageId, until)) return
      // The feed drops the row exactly as it would for a delete/archive — same push, same effect.
      emitRemoved({ messageId })
    },

    unsnooze(messageId): void {
      const msg = dao.messages.get(messageId)
      if (!msg || msg.snooze_until == null) return // not snoozed → nothing to undo
      if (!dao.messages.setSnooze(messageId, null)) return
      emitUnsnoozed({ messageIds: [messageId] })
    },

    sweep(): number {
      const due = dao.messages.dueSnoozed(now())
      if (due.length === 0) return 0

      for (const row of due) dao.messages.setSnooze(row.id, null)
      emitUnsnoozed({ messageIds: due.map((r) => r.id) })
      notify('Snoozed mail is back', returnedText(due))
      return due.length
    }
  }
}
