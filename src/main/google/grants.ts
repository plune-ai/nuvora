import type { StoredCredential } from '@main/accounts/auth-provider'
import type { SecretStore } from '@main/accounts/secrets'
import type { OAuthTokens } from '@main/accounts/oauth'

/**
 * Incremental Google grants (#45): the extra scopes Calendar and Drive need, obtained on demand
 * and stored beside the mail credential.
 *
 * Sign-in (#21) asks only for `https://mail.google.com/`, `openid` and `email` — what XOAUTH2
 * needs. Calendar and Drive need their own scopes, and adding them to that first request would
 * make everyone who connects a Gmail account approve calendar and file access whether or not they
 * ever open either. So the grant is asked for **when the feature is first used**, which is what
 * Google calls incremental authorization.
 *
 * The extra tokens live inside the existing credential bundle rather than a new table: the bundle
 * is already an encrypted JSON blob per account, already loaded on every token refresh, and a
 * migration to hold a second blob per account would buy nothing.
 */

/** Scope sets, named by what they unlock. Read-only throughout — nothing here writes to Google. */
export const GOOGLE_GRANT_SCOPES = {
  calendar: ['https://www.googleapis.com/auth/calendar.readonly'],
  drive: ['https://www.googleapis.com/auth/drive.readonly']
} as const

export type GoogleGrantKind = keyof typeof GOOGLE_GRANT_SCOPES

/** One stored grant: its own refresh token and access token, independent of the mail credential. */
export interface GoogleGrant {
  accessToken: string
  refreshToken?: string
  /** Absolute expiry, epoch ms. */
  expiresAt: number
}

/** The credential bundle, plus the incremental grants this module adds to it. */
export interface CredentialWithGrants extends StoredCredential {
  grants?: Partial<Record<GoogleGrantKind, GoogleGrant>>
}

/** Read an account's stored bundle, or null when it has none / is unreadable. */
export function readCredential(store: SecretStore, accountId: number): CredentialWithGrants | null {
  const raw = store.get(accountId)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null ? (parsed as CredentialWithGrants) : null
  } catch {
    return null
  }
}

/** The stored grant for a kind, or null. */
export function readGrant(
  store: SecretStore,
  accountId: number,
  kind: GoogleGrantKind
): GoogleGrant | null {
  return readCredential(store, accountId)?.grants?.[kind] ?? null
}

/**
 * Persist a grant beside the mail credential.
 *
 * Merges rather than replaces: the bundle also holds the tokens IMAP/SMTP authenticate with, and
 * overwriting it would sign the account out of its own mailbox. Returns false when there is no
 * bundle to merge into — a grant belongs to an account, not on its own.
 */
export function writeGrant(
  store: SecretStore,
  accountId: number,
  kind: GoogleGrantKind,
  tokens: OAuthTokens,
  now: number = Date.now()
): boolean {
  const credential = readCredential(store, accountId)
  if (!credential) return false

  const previous = credential.grants?.[kind]
  const next: CredentialWithGrants = {
    ...credential,
    grants: {
      ...credential.grants,
      [kind]: {
        accessToken: tokens.access_token,
        // A refresh response omits `refresh_token` (the existing one stays valid), so keep what we
        // already had rather than dropping the only way to renew this grant.
        refreshToken: tokens.refresh_token ?? previous?.refreshToken,
        expiresAt: now + tokens.expires_in * 1000
      }
    }
  }
  store.set(accountId, JSON.stringify(next))
  return true
}

/** Forget a grant, leaving the mail credential intact — "revoke calendar access" without a re-login. */
export function clearGrant(store: SecretStore, accountId: number, kind: GoogleGrantKind): boolean {
  const credential = readCredential(store, accountId)
  if (!credential?.grants?.[kind]) return false
  const grants = { ...credential.grants }
  delete grants[kind]
  store.set(accountId, JSON.stringify({ ...credential, grants }))
  return true
}

/** Expiry skew: refresh a little early so a call can't start with a token that dies mid-flight. */
const EXPIRY_SKEW_MS = 60_000

/** Is this grant's access token still usable? */
export function isGrantFresh(grant: GoogleGrant, now: number = Date.now()): boolean {
  return grant.accessToken !== '' && grant.expiresAt - EXPIRY_SKEW_MS > now
}
