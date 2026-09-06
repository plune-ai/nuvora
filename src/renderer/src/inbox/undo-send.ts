/**
 * Undo send (#97 slice, #225): every send parks in the outbox for a short grace
 * window before it goes out, with a visible countdown and an Undo button.
 *
 * Mechanically this is send-later (#37) with a tiny delay — the outbox already
 * persists, releases on time and supports cancel-then-reopen, so nothing new is
 * queued or swept. This module holds the constants and the pure countdown
 * formatting; the wiring lives in the Composer (schedule instead of send) and
 * the InboxApp-level snackbar (cancel → reopen the composer prefilled).
 */

/** The grace window. A picker for other durations is a conscious follow-up. */
export const UNDO_SEND_SECONDS = 10

/** The moment a scheduled send is released, given the clock read at schedule time. */
export function undoDeadline(now: number): number {
  return now + UNDO_SEND_SECONDS * 1000
}

/**
 * The snackbar label for the remaining time. A full second or more reads as a
 * countdown ("Sending in 7s…"); inside the last second (or after) it stops
 * pretending to know the future and just says "Sending…".
 */
export function formatUndoCountdown(msLeft: number): string {
  if (msLeft > 1000) return `Sending in ${Math.ceil(msLeft / 1000)}s…`
  return 'Sending…'
}
