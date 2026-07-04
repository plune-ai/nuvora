/**
 * Unified access-token provider for OAuth accounts (#25).
 *
 * Turns the durable secret (SecretStore, #24) into a currently-valid XOAUTH2 access
 * token, refreshing and re-persisting when it is within a clock-skew window of expiry.
 * Google and Microsoft normalize to one `StoredCredential` shape with an ABSOLUTE
 * `expiresAt`, so the freshness decision is a single comparison regardless of provider.
 *
 * Every side effect (the provider refresh calls, `now`, the env) is injectable, so the
 * whole thing runs under Vitest with no real network, msal or Electron.
 *
 * Out of scope (own issues): the production caller / live connections (#26), Yahoo (#23).
 */

import type { Account } from '@main/db/models'
import type { SecretStore } from './secrets'
import { OAuthError, loadGoogleOAuthConfig, refreshGoogleTokens, type OAuthTokens } from './oauth'
import { refreshMicrosoftTokens, type MicrosoftTokens } from './oauth-microsoft'

/** The normalized blob persisted for an OAuth account (JSON in SecretStore). */
export interface StoredCredential {
  accessToken: string
  /** Google keeps its refresh token here; Microsoft keeps it inside `cache`. */
  refreshToken?: string
  /** Absolute expiry, epoch ms. */
  expiresAt: number
  /** msal serialized token cache (Microsoft only). */
  cache?: string
}

/** A ready-to-use XOAUTH2 credential: the SASL user + a valid access token. */
export interface AccessToken {
  user: string
  accessToken: string
}

export interface AuthProviderDeps {
  now?: () => number
  env?: NodeJS.ProcessEnv
  refreshGoogle?: (p: {
    refreshToken: string
    clientId: string
    clientSecret?: string
  }) => Promise<OAuthTokens>
  refreshMicrosoft?: (cache: string) => Promise<MicrosoftTokens>
}

/** Refresh if the stored token expires within this window (clock-skew guard). */
const SKEW_MS = 60_000

/** Normalize Google's (relative-expiry) token response to a StoredCredential. */
export function credentialFromGoogle(t: OAuthTokens, now: number): StoredCredential {
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token,
    expiresAt: now + t.expires_in * 1000,
    cache: undefined
  }
}

/** Normalize Microsoft's (absolute-expiry) tokens. `null` expiry → already-stale (0). */
export function credentialFromMicrosoft(t: MicrosoftTokens): StoredCredential {
  return {
    accessToken: t.accessToken,
    expiresAt: t.expiresOn ? Date.parse(t.expiresOn) : 0,
    cache: t.cache
  }
}

function readCredential(account: Account, store: SecretStore): StoredCredential {
  const raw = store.get(account.id)
  if (!raw) throw new OAuthError('NO_CREDENTIAL', `No stored credential for account ${account.id}`)
  return JSON.parse(raw) as StoredCredential
}

/** Refresh by provider, persist the normalized result, return the fresh access token. */
async function refreshByProvider(
  account: Account,
  cred: StoredCredential,
  store: SecretStore,
  deps: AuthProviderDeps,
  now: number
): Promise<AccessToken> {
  let next: StoredCredential
  switch (account.provider) {
    case 'gmail': {
      if (!cred.refreshToken)
        throw new OAuthError('NO_CREDENTIAL', 'Google account has no refresh token — sign in again')
      const cfg = loadGoogleOAuthConfig(deps.env)
      const refresh = deps.refreshGoogle ?? refreshGoogleTokens
      const fresh = await refresh({
        refreshToken: cred.refreshToken,
        clientId: cfg.clientId,
        clientSecret: cfg.clientSecret
      })
      // Google usually omits a new refresh token; keep the previous one when it does.
      next = {
        ...credentialFromGoogle(fresh, now),
        refreshToken: fresh.refresh_token ?? cred.refreshToken
      }
      break
    }
    case 'outlook': {
      if (!cred.cache)
        throw new OAuthError('NO_CREDENTIAL', 'Outlook account has no token cache — sign in again')
      const refresh = deps.refreshMicrosoft ?? refreshMicrosoftTokens
      next = credentialFromMicrosoft(await refresh(cred.cache))
      break
    }
    case 'yahoo':
      throw new OAuthError('NOT_IMPLEMENTED', 'Yahoo OAuth not available yet (#23)')
    default:
      throw new OAuthError('NOT_IMPLEMENTED', `No OAuth refresh for provider ${account.provider}`)
  }
  store.set(account.id, JSON.stringify(next))
  return { user: account.email, accessToken: next.accessToken }
}

/**
 * Return a currently-valid access token for an OAuth account: the stored one if it is
 * more than `SKEW_MS` from expiry, otherwise a freshly refreshed + re-persisted one.
 */
export async function getAccessToken(
  account: Account,
  store: SecretStore,
  deps: AuthProviderDeps = {}
): Promise<AccessToken> {
  const now = (deps.now ?? Date.now)()
  const cred = readCredential(account, store)
  if (cred.expiresAt - now > SKEW_MS) {
    return { user: account.email, accessToken: cred.accessToken }
  }
  return refreshByProvider(account, cred, store, deps, now)
}

/** Refresh unconditionally (the reactive 401 path), skipping the freshness check. */
export async function forceRefresh(
  account: Account,
  store: SecretStore,
  deps: AuthProviderDeps = {}
): Promise<AccessToken> {
  const now = (deps.now ?? Date.now)()
  const cred = readCredential(account, store)
  return refreshByProvider(account, cred, store, deps, now)
}
