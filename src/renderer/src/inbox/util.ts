import type { AccountSummary, InboxMessage } from '@shared/ipc'

/**
 * Pure presentation helpers for the unified inbox (#28).
 *
 * The React components are thin, untested glue (Vitest has no DOM here); everything
 * with a decision in it lives in this module so it can be unit-tested directly.
 */

/**
 * A small palette of calm, distinct account hues, picked to match the design concept
 * (soft blue / green / orange / violet …). The colour is derived from the account id —
 * stable across reloads, no migration — until a stored per-account colour + picker lands
 * (a follow-up). ponytail: id → hue by modulo; a 9th account just reuses a hue.
 */
export const ACCOUNT_COLORS = [
  '#4c8dff', // soft blue (action)
  '#3fb984', // soft green (privacy)
  '#e5943b', // muted orange (attachments)
  '#a071e8', // violet (AI)
  '#e5638b', // pink
  '#39b6c8', // teal
  '#d9a441', // amber
  '#7b8794' // slate
] as const

export function accountColor(accountId: number): string {
  // Positive row ids only; guard the modulo anyway so a stray 0/negative can't index out.
  const i = ((accountId % ACCOUNT_COLORS.length) + ACCOUNT_COLORS.length) % ACCOUNT_COLORS.length
  return ACCOUNT_COLORS[i]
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
