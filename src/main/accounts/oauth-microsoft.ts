/**
 * OAuth2 + PKCE sign-in for Microsoft / Outlook (#22), following RFC 8252 (native
 * apps) exactly like the Google flow (#21): authorization-code + PKCE, the system
 * browser (never an embedded WebView), and a loopback redirect on `127.0.0.1`.
 *
 * Unlike Google, the token plumbing is delegated to `@azure/msal-node`: it builds
 * the consent URL, redeems the code, and — crucially — keeps the refresh token in
 * its own serialized cache rather than handing it back on the result. So the durable
 * blob we persist for an Outlook account is `getTokenCache().serialize()`, and a
 * later refresh is `acquireTokenSilent` against a rehydrated cache (see
 * `refreshMicrosoftTokens`), not a manual token POST.
 *
 * The loopback leg, PKCE and CSRF state are the shared primitives from `./oauth`.
 * The msal client is injected (structural `MsalClient`) so the whole flow runs under
 * test with no real network, browser, Electron or msal.
 *
 * Out of scope here (own issues): XOAUTH2 IMAP/SMTP + a unified AuthProvider (#25),
 * durable secret storage for the serialized cache (#24/#72).
 */

import { PublicClientApplication } from '@azure/msal-node'
import { OAuthError, generatePkce, generateState, runLoopbackAuth } from './oauth'

// Microsoft's multi-tenant "common" authority accepts both personal (Outlook.com)
// and work/school accounts. Scopes are the Outlook resource scopes XOAUTH2 needs
// (#25); `offline_access` asks for a refresh token, which msal stashes in its cache.
// msal implicitly adds `openid`/`profile`, so the result carries the account email.
// https://learn.microsoft.com/entra/identity-platform/scopes-oidc
const MS_AUTHORITY = 'https://login.microsoftonline.com/common'
const MS_SCOPES = [
  'https://outlook.office.com/IMAP.AccessAsUser.All',
  'https://outlook.office.com/SMTP.Send',
  'offline_access'
]

export interface MicrosoftOAuthConfig {
  clientId: string
}

/**
 * What we persist for an Outlook account. `cache` is msal's serialized token cache
 * (contains the account + refresh token); `accessToken`/`expiresOn` are the current
 * access token surfaced for convenience. The refresh path reads `cache` (#24/#25).
 */
export interface MicrosoftTokens {
  accessToken: string
  /** Access-token expiry as ISO-8601, or null if msal didn't report one. */
  expiresOn: string | null
  /** `getTokenCache().serialize()` — the durable blob to store and later rehydrate. */
  cache: string
}

export interface MicrosoftOAuthOutcome {
  /** Signed-in account address (msal `account.username`, the preferred_username). */
  email: string
  tokens: MicrosoftTokens
}

/**
 * The slice of `@azure/msal-node`'s PublicClientApplication this flow uses. Narrowed
 * to a structural interface so tests can pass a hand-rolled fake without constructing
 * a real msal client. The concrete `PublicClientApplication` satisfies it.
 */
export interface MsalClient {
  getAuthCodeUrl(request: {
    scopes: string[]
    redirectUri: string
    codeChallenge?: string
    codeChallengeMethod?: string
    state?: string
  }): Promise<string>
  acquireTokenByCode(request: {
    scopes: string[]
    redirectUri: string
    code: string
    codeVerifier?: string
  }): Promise<MsalAuthResult>
  acquireTokenSilent(request: { scopes: string[]; account: MsalAccount }): Promise<MsalAuthResult>
  getTokenCache(): MsalTokenCache
}

/** msal `AccountInfo` is a superset; we only read `username`. */
interface MsalAccount {
  username: string
}

/** The fields we read off an msal `AuthenticationResult`. */
interface MsalAuthResult {
  account: MsalAccount | null
  accessToken: string
  expiresOn: Date | null
}

interface MsalTokenCache {
  serialize(): string
  deserialize(cache: string): void
  getAllAccounts(): Promise<MsalAccount[]>
}

export interface MicrosoftOAuthDeps {
  env?: NodeJS.ProcessEnv
  /** Build the msal client for a client id — injected in tests. */
  createClient?: (clientId: string) => MsalClient
  openExternal?: (url: string) => Promise<void>
  timeoutMs?: number
}

/**
 * Read the Microsoft OAuth client id from the environment. Mirrors the Google config
 * loader: a missing id is a coded `OAUTH_NOT_CONFIGURED` the UI can explain, not a
 * crash. Unlike Google there is no client secret — a public native client uses PKCE
 * only. The id comes from an Entra "Mobile and desktop" app registration.
 */
export function loadMicrosoftOAuthConfig(
  env: NodeJS.ProcessEnv = process.env
): MicrosoftOAuthConfig {
  const clientId = env.MICROSOFT_OAUTH_CLIENT_ID?.trim()
  if (!clientId) {
    throw new OAuthError(
      'OAUTH_NOT_CONFIGURED',
      'Microsoft OAuth is not configured — set MICROSOFT_OAUTH_CLIENT_ID'
    )
  }
  return { clientId }
}

/** The real msal public client for our authority. Overridden in tests. */
function defaultCreateClient(clientId: string): MsalClient {
  return new PublicClientApplication({ auth: { clientId, authority: MS_AUTHORITY } })
}

/**
 * Full Microsoft sign-in: config → PKCE/state → loopback + system browser →
 * msal redeems the code → account email + serialized token cache. Every side effect
 * is injectable so the flow runs end to end under test with no real Microsoft,
 * browser, Electron or msal.
 */
export async function runMicrosoftOAuth(
  deps: MicrosoftOAuthDeps = {}
): Promise<MicrosoftOAuthOutcome> {
  const config = loadMicrosoftOAuthConfig(deps.env)
  const client = (deps.createClient ?? defaultCreateClient)(config.clientId)
  const { verifier, challenge } = generatePkce()
  const state = generateState()

  const { code, redirectUri } = await runLoopbackAuth({
    expectedState: state,
    // Entra ignores the ephemeral port only for a `localhost` redirect URI, so register
    // `http://localhost` in the app and send localhost here (127.0.0.1 would 50011).
    redirectHost: 'localhost',
    // msal builds the consent URL (async); it fetches authority metadata on first call.
    buildAuthUrl: (uri) =>
      client.getAuthCodeUrl({
        scopes: MS_SCOPES,
        redirectUri: uri,
        codeChallenge: challenge,
        codeChallengeMethod: 'S256',
        state
      }),
    openExternal: deps.openExternal,
    timeoutMs: deps.timeoutMs
  })

  const result = await client.acquireTokenByCode({
    scopes: MS_SCOPES,
    redirectUri,
    code,
    codeVerifier: verifier
  })

  const email = result.account?.username
  if (!email) {
    throw new OAuthError('NO_EMAIL', 'Microsoft token response carried no account email')
  }
  return { email, tokens: toTokens(result, client) }
}

/**
 * Refresh an Outlook account's tokens from a previously serialized cache (#25):
 * rehydrate the cache, look up the cached account, and let msal use the refresh token
 * to mint a fresh access token silently. Returns the refreshed tokens plus the
 * re-serialized cache (msal may have rotated the refresh token).
 */
export async function refreshMicrosoftTokens(
  serializedCache: string,
  deps: MicrosoftOAuthDeps = {}
): Promise<MicrosoftTokens> {
  const config = loadMicrosoftOAuthConfig(deps.env)
  const client = (deps.createClient ?? defaultCreateClient)(config.clientId)
  client.getTokenCache().deserialize(serializedCache)

  const [account] = await client.getTokenCache().getAllAccounts()
  if (!account) {
    throw new OAuthError('NO_ACCOUNT', 'Serialized cache held no Microsoft account to refresh')
  }

  const result = await client.acquireTokenSilent({ scopes: MS_SCOPES, account })
  return toTokens(result, client)
}

/** Project an msal result + its client's (re)serialized cache into our token shape. */
function toTokens(result: MsalAuthResult, client: MsalClient): MicrosoftTokens {
  return {
    accessToken: result.accessToken,
    expiresOn: result.expiresOn ? result.expiresOn.toISOString() : null,
    cache: client.getTokenCache().serialize()
  }
}
