import {
  buildGoogleAuthUrl,
  exchangeCodeForTokens,
  generatePkce,
  generateState,
  loadGoogleOAuthConfig,
  refreshGoogleTokens,
  runLoopbackAuth,
  type OAuthTokens
} from '@main/accounts/oauth'
import type { SecretStore } from '@main/accounts/secrets'
import type { Dao } from '@main/db/dao'
import {
  clearGrant,
  GOOGLE_GRANT_SCOPES,
  isGrantFresh,
  readGrant,
  writeGrant,
  type GoogleGrantKind
} from './grants'

/**
 * Google service access (#45): obtaining — and keeping — the extra scopes Calendar and Drive need.
 *
 * The account is already signed in for mail; this adds the second grant **on first use** rather
 * than at sign-in, so a user who never opens the calendar never approves calendar access. That is
 * Google's incremental authorization, and it reuses the same loopback flow #21 already runs — only
 * the requested scopes differ.
 *
 * The forced consent prompt that `buildGoogleAuthUrl` already sends matters doubly here: without
 * it Google may return an access token with **no refresh token** for an app it considers already
 * authorized, and the grant would die at first expiry with no way to renew it.
 */

export interface GoogleServiceDeps {
  dao: Dao
  store: SecretStore
  env?: NodeJS.ProcessEnv
  now?: () => number
  /** Injected for tests: the interactive consent leg. */
  authorize?: typeof runLoopbackAuth
  exchange?: typeof exchangeCodeForTokens
  refresh?: typeof refreshGoogleTokens
}

export type AccessResult =
  | { ok: true; accessToken: string }
  /** The account needs to approve these scopes — the caller shows a "connect" affordance. */
  | { ok: false; reason: 'consent-required' }
  | { ok: false; reason: 'error'; message: string }

export interface GoogleService {
  /** A usable access token for a grant, refreshing it silently when possible. */
  accessToken(accountId: number, kind: GoogleGrantKind): Promise<AccessResult>
  /** Run the consent flow for a grant and store it. */
  connect(accountId: number, kind: GoogleGrantKind): Promise<AccessResult>
  /** Forget a grant without signing the account out of its mailbox. */
  disconnect(accountId: number, kind: GoogleGrantKind): boolean
  /** Which grants this account currently holds. */
  granted(accountId: number): GoogleGrantKind[]
}

export function createGoogleService(deps: GoogleServiceDeps): GoogleService {
  const { dao, store } = deps
  const now = deps.now ?? Date.now
  const authorize = deps.authorize ?? runLoopbackAuth
  const exchange = deps.exchange ?? exchangeCodeForTokens
  const refresh = deps.refresh ?? refreshGoogleTokens

  /** The account must exist and be a Google OAuth account for any of this to mean anything. */
  const isGoogleAccount = (accountId: number): boolean => {
    const account = dao.accounts.get(accountId)
    return account?.provider === 'gmail' && account.auth_type === 'oauth2'
  }

  /** The OAuth client, or null when it isn't configured — the loader throws rather than flagging. */
  const config = (): { clientId: string; clientSecret?: string } | null => {
    try {
      return loadGoogleOAuthConfig(deps.env)
    } catch {
      return null
    }
  }

  const store_ = async (
    accountId: number,
    kind: GoogleGrantKind,
    tokens: OAuthTokens
  ): Promise<AccessResult> => {
    if (!writeGrant(store, accountId, kind, tokens, now())) {
      return { ok: false, reason: 'error', message: 'That account has no stored credential.' }
    }
    return { ok: true, accessToken: tokens.access_token }
  }

  return {
    async accessToken(accountId, kind): Promise<AccessResult> {
      if (!isGoogleAccount(accountId)) {
        return { ok: false, reason: 'error', message: 'Not a Google account.' }
      }
      const grant = readGrant(store, accountId, kind)
      if (!grant) return { ok: false, reason: 'consent-required' }
      if (isGrantFresh(grant, now())) return { ok: true, accessToken: grant.accessToken }

      // Expired: renew silently. Without a refresh token there is nothing to renew with, so the
      // user has to approve again — treated as consent-required rather than an error, since that
      // is exactly the state the "connect" affordance resolves.
      if (!grant.refreshToken) return { ok: false, reason: 'consent-required' }
      const settings = config()
      if (!settings) {
        return { ok: false, reason: 'error', message: 'Google sign-in is not configured.' }
      }
      try {
        const tokens = await refresh({ refreshToken: grant.refreshToken, ...settings })
        return await store_(accountId, kind, tokens)
      } catch {
        // A refresh token is revoked when the user removes the app's access from their Google
        // account. Drop the dead grant so the UI offers to reconnect instead of retrying forever.
        clearGrant(store, accountId, kind)
        return { ok: false, reason: 'consent-required' }
      }
    },

    async connect(accountId, kind): Promise<AccessResult> {
      if (!isGoogleAccount(accountId)) {
        return { ok: false, reason: 'error', message: 'Not a Google account.' }
      }
      const settings = config()
      if (!settings) {
        return { ok: false, reason: 'error', message: 'Google sign-in is not configured.' }
      }

      const { verifier, challenge } = generatePkce()
      const state = generateState()
      try {
        const { code, redirectUri } = await authorize({
          expectedState: state,
          buildAuthUrl: (uri) =>
            buildGoogleAuthUrl({
              clientId: settings.clientId,
              redirectUri: uri,
              challenge,
              state,
              // `buildGoogleAuthUrl` already sends `access_type=offline` and `prompt=consent`,
              // which is what makes this second grant come back with its own refresh token —
              // without the forced prompt Google may skip consent for an already-authorized app
              // and return none, leaving a grant that dies at first expiry.
              scopes: [...GOOGLE_GRANT_SCOPES[kind]]
            })
        })
        const tokens = await exchange({ code, verifier, redirectUri, ...settings })
        return await store_(accountId, kind, tokens)
      } catch (e) {
        return { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) }
      }
    },

    disconnect: (accountId, kind): boolean => clearGrant(store, accountId, kind),

    granted: (accountId): GoogleGrantKind[] =>
      (Object.keys(GOOGLE_GRANT_SCOPES) as GoogleGrantKind[]).filter(
        (kind) => readGrant(store, accountId, kind) != null
      )
  }
}
