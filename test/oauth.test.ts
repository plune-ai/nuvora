import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'

// oauth.ts imports electron's `shell` for the default browser opener; stub it so the
// module loads without a real Electron app. Every test injects its own opener, so
// this mock is never actually called.
vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }))

import {
  generatePkce,
  generateState,
  buildGoogleAuthUrl,
  exchangeCodeForTokens,
  refreshGoogleTokens,
  decodeIdTokenEmail,
  loadGoogleOAuthConfig,
  runLoopbackAuth,
  runGoogleOAuth,
  OAuthError,
  type OAuthTokens
} from '../src/main/accounts/oauth'

/** Forge an unsigned JWT with the given payload (only the payload is ever read). */
function makeIdToken(payload: object): string {
  const seg = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${seg({ alg: 'none' })}.${seg(payload)}.sig`
}

/** A `fetch` stand-in returning a fixed token-endpoint response, no real network. */
function fakeTokenFetch(status: number, payload: unknown): typeof fetch {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload))
  })) as unknown as typeof fetch
}

/** An `openExternal` that plays Google: parse our redirect_uri and hit it back. */
function browserThatRedirects(query: (state: string) => string): (url: string) => Promise<void> {
  return async (authUrl: string) => {
    const params = new URL(authUrl).searchParams
    const redirectUri = params.get('redirect_uri')
    const state = params.get('state') ?? ''
    await fetch(`${redirectUri}/?${query(state)}`)
  }
}

const TOKENS: OAuthTokens = {
  access_token: 'at',
  refresh_token: 'rt',
  expires_in: 3600,
  token_type: 'Bearer',
  id_token: makeIdToken({ email: 'Me@Gmail.com' })
}

describe('generatePkce', () => {
  it('produces a verifier and its S256 challenge', () => {
    const { verifier, challenge } = generatePkce()
    // RFC 7636: 43–128 chars from the unreserved set (base64url, unpadded).
    expect(verifier.length).toBeGreaterThanOrEqual(43)
    expect(verifier.length).toBeLessThanOrEqual(128)
    expect(verifier).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'))
  })

  it('is random per call', () => {
    expect(generatePkce().verifier).not.toBe(generatePkce().verifier)
    expect(generateState()).not.toBe(generateState())
  })
})

describe('buildGoogleAuthUrl', () => {
  it('carries the PKCE + code-flow params', () => {
    const url = new URL(
      buildGoogleAuthUrl({
        clientId: 'cid',
        redirectUri: 'http://127.0.0.1:5555',
        challenge: 'ch',
        state: 'st'
      })
    )
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('code_challenge')).toBe('ch')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('client_id')).toBe('cid')
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:5555')
    expect(url.searchParams.get('state')).toBe('st')
    expect(url.searchParams.get('scope')).toContain('https://mail.google.com/')
  })
})

describe('exchangeCodeForTokens', () => {
  it('POSTs the code+verifier and returns the parsed tokens', async () => {
    const fetchFn = fakeTokenFetch(200, TOKENS)
    const result = await exchangeCodeForTokens(
      {
        code: 'the-code',
        verifier: 'the-verifier',
        clientId: 'cid',
        clientSecret: 'sec',
        redirectUri: 'http://127.0.0.1:5'
      },
      fetchFn
    )
    expect(result).toEqual(TOKENS)

    const [url, opts] = (fetchFn as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]
    expect(url).toContain('oauth2.googleapis.com/token')
    const body = new URLSearchParams(opts.body as string)
    expect(body.get('grant_type')).toBe('authorization_code')
    expect(body.get('code')).toBe('the-code')
    expect(body.get('code_verifier')).toBe('the-verifier')
    expect(body.get('client_id')).toBe('cid')
    expect(body.get('client_secret')).toBe('sec')
  })

  it('omits client_secret when none is configured', async () => {
    const fetchFn = fakeTokenFetch(200, TOKENS)
    await exchangeCodeForTokens(
      { code: 'c', verifier: 'v', clientId: 'cid', redirectUri: 'http://127.0.0.1:5' },
      fetchFn
    )
    const opts = (fetchFn as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0][1]
    expect(new URLSearchParams(opts.body as string).has('client_secret')).toBe(false)
  })

  it('throws a coded error on a non-2xx response', async () => {
    await expect(
      exchangeCodeForTokens(
        { code: 'c', verifier: 'v', clientId: 'cid', redirectUri: 'http://127.0.0.1:5' },
        fakeTokenFetch(400, 'unsupported_grant_type')
      )
    ).rejects.toMatchObject({ code: 'TOKEN_EXCHANGE_FAILED' })
  })

  it('maps invalid_grant to NEEDS_REAUTH with guidance, not a raw dump (#214)', async () => {
    // invalid_grant means the durable grant is dead (revoked, or expired by a Testing-status
    // consent screen) — only an interactive sign-in can fix it, so say that.
    await expect(
      exchangeCodeForTokens(
        { code: 'c', verifier: 'v', clientId: 'cid', redirectUri: 'http://127.0.0.1:5' },
        fakeTokenFetch(400, '{"error": "invalid_grant", "error_description": "Bad Request"}')
      )
    ).rejects.toMatchObject({
      code: 'NEEDS_REAUTH',
      message: expect.stringContaining('reconnect')
    })
    await expect(
      refreshGoogleTokens(
        { refreshToken: 'rt', clientId: 'cid' },
        fakeTokenFetch(400, 'invalid_grant')
      )
    ).rejects.toMatchObject({
      code: 'NEEDS_REAUTH',
      message: expect.stringContaining('reconnect')
    })
  })
})

describe('decodeIdTokenEmail', () => {
  it('reads the email claim', () => {
    expect(decodeIdTokenEmail(makeIdToken({ email: 'a@b.com' }))).toBe('a@b.com')
  })
  it('returns null for a malformed token or a missing email', () => {
    expect(decodeIdTokenEmail('not-a-jwt')).toBeNull()
    expect(decodeIdTokenEmail(makeIdToken({ sub: 'x' }))).toBeNull()
  })
})

describe('loadGoogleOAuthConfig', () => {
  it('reads the client id (and optional secret) from the env', () => {
    const cfg = loadGoogleOAuthConfig({
      GOOGLE_OAUTH_CLIENT_ID: 'cid',
      GOOGLE_OAUTH_CLIENT_SECRET: 'sec'
    } as NodeJS.ProcessEnv)
    expect(cfg).toEqual({ clientId: 'cid', clientSecret: 'sec' })
  })
  it('throws OAUTH_NOT_CONFIGURED when the client id is absent', () => {
    expect(() => loadGoogleOAuthConfig({} as NodeJS.ProcessEnv)).toThrow(OAuthError)
    expect(() => loadGoogleOAuthConfig({} as NodeJS.ProcessEnv)).toThrow(
      /OAUTH_NOT_CONFIGURED|not configured/
    )
  })
  it('falls back to the bundled client when the env has none (#131 packaged build)', () => {
    const cfg = loadGoogleOAuthConfig({} as NodeJS.ProcessEnv, {
      clientId: 'bundled-id',
      clientSecret: 'bundled-sec'
    })
    expect(cfg).toEqual({ clientId: 'bundled-id', clientSecret: 'bundled-sec' })
  })
  it('lets the env override the bundled client (dev .env wins over the baked-in default)', () => {
    const cfg = loadGoogleOAuthConfig(
      {
        GOOGLE_OAUTH_CLIENT_ID: 'env-id',
        GOOGLE_OAUTH_CLIENT_SECRET: 'env-sec'
      } as NodeJS.ProcessEnv,
      { clientId: 'bundled-id', clientSecret: 'bundled-sec' }
    )
    expect(cfg).toEqual({ clientId: 'env-id', clientSecret: 'env-sec' })
  })
  it('still throws when neither the env nor the bundled config has a client id', () => {
    expect(() => loadGoogleOAuthConfig({} as NodeJS.ProcessEnv, {})).toThrow(OAuthError)
    expect(() => loadGoogleOAuthConfig({} as NodeJS.ProcessEnv, {})).toThrow(/not configured/)
  })
})

describe('runLoopbackAuth', () => {
  const buildUrl = (redirectUri: string, state: string): string =>
    `http://auth.test/?redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}`

  it('resolves the authorization code from the redirect', async () => {
    const result = await runLoopbackAuth({
      expectedState: 'st',
      buildAuthUrl: (redirectUri) => buildUrl(redirectUri, 'st'),
      openExternal: browserThatRedirects((state) => `code=the-code&state=${state}`),
      timeoutMs: 3000
    })
    expect(result.code).toBe('the-code')
    expect(result.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  })

  it('rejects a state mismatch (CSRF guard)', async () => {
    await expect(
      runLoopbackAuth({
        expectedState: 'st',
        buildAuthUrl: (redirectUri) => buildUrl(redirectUri, 'st'),
        openExternal: browserThatRedirects(() => `code=x&state=WRONG`),
        timeoutMs: 3000
      })
    ).rejects.toMatchObject({ code: 'STATE_MISMATCH' })
  })

  it('maps a denied consent to CANCELLED', async () => {
    await expect(
      runLoopbackAuth({
        expectedState: 'st',
        buildAuthUrl: (redirectUri) => buildUrl(redirectUri, 'st'),
        openExternal: browserThatRedirects(() => `error=access_denied`),
        timeoutMs: 3000
      })
    ).rejects.toMatchObject({ code: 'CANCELLED' })
  })
})

describe('runGoogleOAuth', () => {
  it('runs config → PKCE → loopback → token exchange → email end to end', async () => {
    const outcome = await runGoogleOAuth({
      env: { GOOGLE_OAUTH_CLIENT_ID: 'cid' } as NodeJS.ProcessEnv,
      fetchFn: fakeTokenFetch(200, TOKENS),
      openExternal: browserThatRedirects((state) => `code=abc&state=${state}`),
      timeoutMs: 3000
    })
    expect(outcome.email).toBe('Me@Gmail.com')
    expect(outcome.tokens.refresh_token).toBe('rt')
  })

  it('rejects with OAUTH_NOT_CONFIGURED when the client id is unset', async () => {
    await expect(runGoogleOAuth({ env: {} as NodeJS.ProcessEnv })).rejects.toMatchObject({
      code: 'OAUTH_NOT_CONFIGURED'
    })
  })
})
