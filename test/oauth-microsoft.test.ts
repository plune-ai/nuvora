import { describe, it, expect, vi } from 'vitest'

// oauth-microsoft.ts pulls in `./oauth`, which imports electron's `shell` for the
// default browser opener; stub it so the module loads without a real Electron app.
// Every test injects its own opener + msal client, so this mock is never called.
vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }))

import {
  loadMicrosoftOAuthConfig,
  runMicrosoftOAuth,
  refreshMicrosoftTokens,
  type MsalClient
} from '../src/main/accounts/oauth-microsoft'
import { OAuthError } from '../src/main/accounts/oauth'

/**
 * An `openExternal` that plays Microsoft: parse our redirect_uri and hit it back.
 * The redirect_uri host is `localhost` (Entra needs it), but the loopback server binds
 * 127.0.0.1 — so hit 127.0.0.1 on the same port and don't depend on how the test host
 * resolves `localhost` (::1 vs 127.0.0.1).
 */
function browserThatRedirects(query: (state: string) => string): (url: string) => Promise<void> {
  return async (authUrl: string) => {
    const params = new URL(authUrl).searchParams
    const { port } = new URL(params.get('redirect_uri') ?? '')
    const state = params.get('state') ?? ''
    await fetch(`http://127.0.0.1:${port}/?${query(state)}`)
  }
}

/** Deterministic access-token expiry so the ISO projection is assertable. */
const EXPIRES = new Date('2030-01-01T00:00:00Z')

/**
 * A hand-rolled `MsalClient` fake — the narrow structural interface keeps this tiny.
 * `getAuthCodeUrl` echoes redirect_uri + state so `browserThatRedirects` can complete
 * the loopback leg; the token calls return a fixed account + access token.
 */
function fakeMsal(
  opts: { username?: string | null; cacheBlob?: string; accounts?: { username: string }[] } = {}
): {
  createClient: () => MsalClient
  authCodeReq: ReturnType<typeof vi.fn>
  byCodeReq: ReturnType<typeof vi.fn>
  silentReq: ReturnType<typeof vi.fn>
  deserialize: ReturnType<typeof vi.fn>
} {
  const username = opts.username === undefined ? 'User@Outlook.com' : opts.username
  const cacheBlob = opts.cacheBlob ?? 'ms-cache-blob'
  const authCodeReq = vi.fn()
  const byCodeReq = vi.fn()
  const silentReq = vi.fn()
  const deserialize = vi.fn()
  const result = {
    account: username === null ? null : { username },
    accessToken: 'ms-at',
    expiresOn: EXPIRES
  }
  const tokenCache = {
    serialize: () => cacheBlob,
    deserialize,
    getAllAccounts: async () => opts.accounts ?? (username ? [{ username }] : [])
  }
  const client: MsalClient = {
    getAuthCodeUrl: vi.fn(async (req) => {
      authCodeReq(req)
      return `http://ms.auth.test/?redirect_uri=${encodeURIComponent(req.redirectUri)}&state=${req.state}`
    }),
    acquireTokenByCode: vi.fn(async (req) => {
      byCodeReq(req)
      return result
    }),
    acquireTokenSilent: vi.fn(async (req) => {
      silentReq(req)
      return result
    }),
    getTokenCache: () => tokenCache
  }
  return { createClient: () => client, authCodeReq, byCodeReq, silentReq, deserialize }
}

const ENV = { MICROSOFT_OAUTH_CLIENT_ID: 'ms-cid' } as NodeJS.ProcessEnv

describe('loadMicrosoftOAuthConfig', () => {
  it('reads the client id from the env', () => {
    expect(loadMicrosoftOAuthConfig(ENV)).toEqual({ clientId: 'ms-cid' })
  })
  it('throws OAUTH_NOT_CONFIGURED when the client id is absent', () => {
    expect(() => loadMicrosoftOAuthConfig({} as NodeJS.ProcessEnv)).toThrow(OAuthError)
    expect(() => loadMicrosoftOAuthConfig({} as NodeJS.ProcessEnv)).toThrow(
      /OAUTH_NOT_CONFIGURED|not configured/
    )
  })
})

describe('runMicrosoftOAuth', () => {
  it('runs config → PKCE → loopback → msal redeem → email + serialized cache', async () => {
    const msal = fakeMsal()
    const outcome = await runMicrosoftOAuth({
      env: ENV,
      createClient: msal.createClient,
      openExternal: browserThatRedirects((state) => `code=ms-code&state=${state}`),
      timeoutMs: 3000
    })

    expect(outcome.email).toBe('User@Outlook.com')
    expect(outcome.tokens.accessToken).toBe('ms-at')
    expect(outcome.tokens.expiresOn).toBe('2030-01-01T00:00:00.000Z')
    // The durable blob is msal's serialized cache (holds the refresh token), not a token.
    expect(outcome.tokens.cache).toBe('ms-cache-blob')

    // Consent URL asked for PKCE S256 + the Outlook scopes.
    const authReq = msal.authCodeReq.mock.calls[0][0]
    expect(authReq.codeChallengeMethod).toBe('S256')
    expect(authReq.codeChallenge).toEqual(expect.any(String))
    expect(authReq.scopes).toContain('https://outlook.office.com/IMAP.AccessAsUser.All')
    expect(authReq.scopes).toContain('offline_access')

    // The code from the loopback + the matching PKCE verifier reached the redemption.
    const codeReq = msal.byCodeReq.mock.calls[0][0]
    expect(codeReq.code).toBe('ms-code')
    expect(codeReq.codeVerifier).toEqual(expect.any(String))
    // Entra ignores the port only for a localhost redirect URI (127.0.0.1 would 50011).
    expect(codeReq.redirectUri).toMatch(/^http:\/\/localhost:\d+$/)
  })

  it('rejects with OAUTH_NOT_CONFIGURED when the client id is unset', async () => {
    await expect(runMicrosoftOAuth({ env: {} as NodeJS.ProcessEnv })).rejects.toMatchObject({
      code: 'OAUTH_NOT_CONFIGURED'
    })
  })

  it('throws NO_EMAIL when msal returns no account username', async () => {
    await expect(
      runMicrosoftOAuth({
        env: ENV,
        createClient: fakeMsal({ username: null }).createClient,
        openExternal: browserThatRedirects((state) => `code=ms-code&state=${state}`),
        timeoutMs: 3000
      })
    ).rejects.toMatchObject({ code: 'NO_EMAIL' })
  })

  it('maps a denied consent to CANCELLED (shared loopback guard)', async () => {
    await expect(
      runMicrosoftOAuth({
        env: ENV,
        createClient: fakeMsal().createClient,
        openExternal: browserThatRedirects(() => `error=access_denied`),
        timeoutMs: 3000
      })
    ).rejects.toMatchObject({ code: 'CANCELLED' })
  })
})

describe('refreshMicrosoftTokens', () => {
  it('rehydrates the cache and refreshes silently against the cached account', async () => {
    const msal = fakeMsal()
    const tokens = await refreshMicrosoftTokens('stored-blob', {
      env: ENV,
      createClient: msal.createClient
    })

    expect(msal.deserialize).toHaveBeenCalledWith('stored-blob')
    const silentReq = msal.silentReq.mock.calls[0][0]
    expect(silentReq.account).toEqual({ username: 'User@Outlook.com' })
    expect(silentReq.scopes).toContain('https://outlook.office.com/SMTP.Send')
    expect(tokens.accessToken).toBe('ms-at')
    expect(tokens.cache).toBe('ms-cache-blob')
  })

  it('throws NO_ACCOUNT when the serialized cache holds no account', async () => {
    await expect(
      refreshMicrosoftTokens('empty-blob', {
        env: ENV,
        createClient: fakeMsal({ accounts: [] }).createClient
      })
    ).rejects.toMatchObject({ code: 'NO_ACCOUNT' })
  })
})
