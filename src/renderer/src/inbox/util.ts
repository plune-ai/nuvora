import type { AccountSummary, InboxMessage } from '@shared/ipc'

/**
 * Pure presentation helpers for the unified inbox (#28).
 *
 * The React components are thin, untested glue (Vitest has no DOM here); everything
 * with a decision in it lives in this module so it can be unit-tested directly.
 */

/**
 * A small palette of calm, distinct account hues. The values themselves live in
 * `assets/tokens.css` as `--nv-account-1…8`, like every other colour in the renderer; this
 * module only picks a slot, and a call site drops the returned string straight into
 * `style={{ background }}` — the browser resolves the token there. Each ground is dark enough
 * to carry the white `--nv-on-accent` ink at 4.65:1 or better, which is what the 10–14px
 * monograms and label chips need; the earlier literal hexes managed 2.25–3.66:1.
 *
 * The slot is derived from the account id — stable across reloads, no migration — until a
 * stored per-account colour + picker lands (a follow-up).
 * ponytail: id → hue by modulo; a 9th account just reuses a hue.
 */
export const ACCOUNT_COLORS = [
  'var(--nv-account-1)', // blue
  'var(--nv-account-2)', // green
  'var(--nv-account-3)', // rust
  'var(--nv-account-4)', // moss
  'var(--nv-account-5)', // plum
  'var(--nv-account-6)', // teal
  'var(--nv-account-7)', // gold
  'var(--nv-account-8)' // slate
] as const

export function accountColor(accountId: number): string {
  // Positive row ids only; guard the modulo anyway so a stray 0/negative can't index out.
  const i = ((accountId % ACCOUNT_COLORS.length) + ACCOUNT_COLORS.length) % ACCOUNT_COLORS.length
  return ACCOUNT_COLORS[i]
}

/**
 * A stable chip colour for a Gmail label (#35), derived from its name so the same label is the
 * same hue everywhere (list row, thread, sidebar) with no stored colour. Reuses the account
 * palette — the chip carries the same white ink at the same AA contrast as an avatar.
 * ponytail: name → hue by a small string hash; collisions just share a hue (cosmetic).
 */
export function labelColour(name: string): string {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0
  return ACCOUNT_COLORS[
    ((h % ACCOUNT_COLORS.length) + ACCOUNT_COLORS.length) % ACCOUNT_COLORS.length
  ]
}

/** Human label for an account row: display name if set, else the email. */
export function accountLabel(account: Pick<AccountSummary, 'displayName' | 'email'>): string {
  return account.displayName?.trim() || account.email
}

/** Single-letter monogram for the account/sender avatar. */
export function initial(label: string): string {
  return label.trim().charAt(0).toUpperCase() || '?'
}

/** Human label for a message's sender: name, else address, else a placeholder. */
export function senderLabel(message: Pick<InboxMessage, 'fromName' | 'fromAddress'>): string {
  return message.fromName?.trim() || message.fromAddress?.trim() || '(unknown sender)'
}

/** The unified "All accounts" badge — total unread INBOX across every account. */
export function totalUnread(accounts: Pick<AccountSummary, 'unread'>[]): number {
  return accounts.reduce((sum, a) => sum + a.unread, 0)
}

/**
 * Pull a human message out of whatever an IPC call rejected with — the preload decodes a
 * handler failure to an {@link IpcError} envelope (`{ message }`), but a non-envelope reason
 * can be any value, so fall back to String(). Used by the inbox/reading error states.
 */
export function errorText(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) {
    return String((e as { message: unknown }).message)
  }
  return String(e)
}

/**
 * Turn the value of an `<input type="datetime-local">` into an epoch ms, or null when it is blank,
 * unparseable, or already past — the three cases where there is nothing to schedule. The input
 * carries no timezone, so `new Date(value)` reads it as local time, which is what the user picked.
 *
 * Shared by snooze (#36) and send-later (#37): both ask the same question of the same input.
 */
export function parseFutureLocalTime(value: string, now: number = Date.now()): number | null {
  const at = new Date(value).getTime()
  if (!Number.isFinite(at) || at <= now) return null
  return at
}

/** `YYYY-MM-DDTHH:MM` in local time — the `min` attribute / initial value of a datetime picker. */
export function toDateTimeLocal(at: number): string {
  const d = new Date(at)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
] as const

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

/**
 * A moment in the future, phrased for a row: `Today 18:00` / `Tomorrow 08:00` for the near cases,
 * a weekday within the coming week, then a date. Mirrors the shape of {@link formatMessageTime} —
 * short enough to sit in a row without wrapping.
 *
 * Shared by the snoozed feed's return time (#36) and the scheduled feed's send time (#37).
 */
export function formatFutureTime(at: number, now: number = Date.now()): string {
  const d = new Date(at)
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  // Compare calendar days, not elapsed hours: 23:00 → 01:00 is "tomorrow" even though it's 2h out.
  const startOfToday = new Date(now)
  startOfToday.setHours(0, 0, 0, 0)
  const startOfThatDay = new Date(at)
  startOfThatDay.setHours(0, 0, 0, 0)
  const days = Math.floor((startOfThatDay.getTime() - startOfToday.getTime()) / 86_400_000)

  if (days <= 0) return `Today ${time}`
  if (days === 1) return `Tomorrow ${time}`
  if (days < 7) return `${WEEKDAYS[d.getDay()]} ${time}`
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${time}`
}

/**
 * Compact, mailbox-style timestamp: `HH:MM` for today, `d Mon` within this year, and
 * `d Mon yyyy` for older messages. `now` is injected so the formatting is deterministic
 * to unit-test. Local time is intentional (it's a display string).
 */
export function formatMessageTime(date: number | null, now: number = Date.now()): string {
  if (date == null) return ''
  const d = new Date(date)
  const n = new Date(now)
  const sameDay =
    d.getFullYear() === n.getFullYear() &&
    d.getMonth() === n.getMonth() &&
    d.getDate() === n.getDate()
  if (sameDay) {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
  const dayMonth = `${d.getDate()} ${MONTHS[d.getMonth()]}`
  return d.getFullYear() === n.getFullYear() ? dayMonth : `${dayMonth} ${d.getFullYear()}`
}
