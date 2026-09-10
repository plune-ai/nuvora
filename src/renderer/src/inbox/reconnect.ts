import type { AccountSummary, SendErrorKind } from '@shared/ipc'

/**
 * Account connection health, as far as the renderer can honestly tell (#214).
 *
 * There is no per-account health channel: `mail:accounts` carries identity, unread and
 * folders, `sync:connection` is a single app-wide tri-state that the preload does not even
 * expose, and `google:grants` reports the incremental calendar/drive grants, not the mail
 * credential. So "this sign-in expired" is *observed*, not polled — the app learns it the
 * moment a send or a draft save comes back with an auth failure, and that observation is
 * what the accounts panel and the composer both render.
 *
 * ponytail: observation-based, session-scoped. If main ever pushes credential health
 * (an `account:health` channel), swap the flag source and keep the rendering as it is.
 */

/** How an account authenticates. Derived from `provider`, which is how `accounts/ipc.ts` sets it. */
export type AccountAuthKind = 'oauth' | 'password'

/** One account as the panel renders it: identity plus the two facts the rows are built from. */
export interface AccountRow {
  account: AccountSummary
  auth: AccountAuthKind
  /** Human provider name — 'Google', 'Microsoft', 'IMAP'. */
  provider: string
  /** True when this account was seen failing to authenticate and a reconnect can fix it. */
  needsReconnect: boolean
}

const PROVIDER_NAMES: Record<string, string> = { gmail: 'Google', outlook: 'Microsoft' }

/** The provider's human name; anything not OAuth is plain IMAP as far as the user is concerned. */
export function providerName(provider: string): string {
  return PROVIDER_NAMES[provider] ?? 'IMAP'
}

/** OAuth providers hold a grant that can expire; everything else authenticates with a password. */
export function authKind(provider: string): AccountAuthKind {
  return provider in PROVIDER_NAMES ? 'oauth' : 'password'
}

/**
 * Can a reconnect fix this account? Only an OAuth account has a grant to renew — re-running the
 * flow for the same email replaces the credential in place. A password account fails with a wrong
 * password instead, which no OAuth round-trip repairs.
 */
export function canReconnect(provider: string): boolean {
  return authKind(provider) === 'oauth'
}

/** The row's second line: provider, how it signs in, and what has synced so far. */
export function describeAccount(account: AccountSummary): string {
  const auth = authKind(account.provider) === 'oauth' ? 'sign-in (OAuth)' : 'password'
  const count = account.folders.length
  const folders =
    count === 0 ? 'no folders synced yet' : `${count} folder${count === 1 ? '' : 's'} synced`
  return `${providerName(account.provider)} · ${auth} · ${folders}`
}

/**
 * The one sentence the panel row and the composer error line share, provider-swapped.
 * For Google it reads exactly as designed: "Google sign-in expired — reconnect to keep this
 * account syncing."
 */
export function expiredSentence(provider: string): string {
  return `${providerName(provider)} sign-in expired — reconnect to keep this account syncing.`
}

/**
 * Does this failure mean the stored sign-in is dead?
 *
 * `mail:send` says so in a field ({@link SendErrorKind} `'auth'`); `mail:saveDraft` only returns a
 * message, so the wording is all there is to go on. The markers are the ones the stack actually
 * produces: Google's `invalid_grant` verdict and its NEEDS_REAUTH sentence (accounts/oauth.ts),
 * and imapflow's AUTHENTICATIONFAILED. A network failure ("Could not open a connection.") is
 * deliberately not a match — retrying fixes that one, and reconnecting does not.
 */
const AUTH_MARKERS = [
  'invalid_grant',
  'authenticationfailed',
  'sign-in has expired',
  'sign-in expired',
  'was revoked',
  'reconnect the account'
]

export function isAuthFailureMessage(message: string): boolean {
  const text = message.toLowerCase()
  return AUTH_MARKERS.some((marker) => text.includes(marker))
}

/** The same question for a send result, which carries the verdict rather than prose. */
export function isAuthFailureKind(kind: SendErrorKind): boolean {
  return kind === 'auth'
}

/**
 * The panel's rows: an account is flagged only when a reconnect can actually fix it, and the
 * flagged ones sort first — the account that needs a hand should not be hunted for in a list.
 * Within a group the order is by email, so rows do not shuffle between renders.
 */
export function accountRows(
  accounts: readonly AccountSummary[],
  flagged: readonly number[]
): AccountRow[] {
  return accounts
    .map((account) => ({
      account,
      auth: authKind(account.provider),
      provider: providerName(account.provider),
      needsReconnect: flagged.includes(account.id) && canReconnect(account.provider)
    }))
    .sort((a, b) =>
      a.needsReconnect === b.needsReconnect
        ? a.account.email.localeCompare(b.account.email)
        : a.needsReconnect
          ? -1
          : 1
    )
}

/** The line above the list: calm when there is nothing to do, plain counting when there is. */
export function attentionLine(needing: number): string {
  if (needing === 0) return 'All accounts are connected.'
  if (needing === 1) return 'One account needs attention.'
  return `${needing} accounts need attention.`
}
