import { describe, it, expect, vi } from 'vitest'

// oauth.ts imports electron's `shell` for the default browser opener; stub it so the
// module loads without a real Electron app. The refresh path never opens a browser.
vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }))

import { refreshGoogleTokens, OAuthError, type OAuthTokens } from '../src/main/accounts/oauth'

/** A `fetch` stand-in returning a fixed token-endpoint response, no real network. */
function fakeTokenFetch(status: number, payload: unknown): typeof fetch {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload))
  })) as unknown as typeof fetch
}

/** A `fetch` that rejects, standing in for a network failure / the 15s abort. */
function failingFetch(): typeof fetch {
  return vi.fn(async () => {
    throw new Error('network down')
  }) as unknown as typeof fetch
}

const REFRESHED: OAuthTokens = { access_token: 'new-at', expires_in: 3600, token_type: 'Bearer' }

describe('refreshGoogleTokens', () => {
  it('POSTs grant_type=refresh_token with the refresh token + client id/secret', async () => {
    const fetchFn = fakeTokenFetch(200, REFRESHED)
    const result = await refreshGoogleTokens(
      { refreshToken: 'rt', clientId: 'cid', clientSecret: 'sec' },
      fetchFn
    )
    expect(result).toEqual(REFRESHED)

    const [url, opts] = (fetchFn as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]
    expect(url).toContain('oauth2.googleapis.com/token')
    const body = new URLSearchParams(opts.body as string)
    expect(body.get('grant_type')).toBe('refresh_token')
    expect(body.get('refresh_token')).toBe('rt')
    expect(body.get('client_id')).toBe('cid')
    expect(body.get('client_secret')).toBe('sec')
  })

  it('omits client_secret when none is configured', async () => {
    const fetchFn = fakeTokenFetch(200, REFRESHED)
    await refreshGoogleTokens({ refreshToken: 'rt', clientId: 'cid' }, fetchFn)
    const opts = (fetchFn as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0][1]
    expect(new URLSearchParams(opts.body as string).has('client_secret')).toBe(false)
  })

  it('returns the response verbatim even when Google omits a new refresh_token', async () => {
    const result = await refreshGoogleTokens(
      { refreshToken: 'rt', clientId: 'cid' },
      fakeTokenFetch(200, REFRESHED)
    )
    expect(result.refresh_token).toBeUndefined() // caller (AuthProvider) preserves the old one
  })

  it('throws TOKEN_REFRESH_FAILED on a non-2xx response', async () => {
    await expect(
      refreshGoogleTokens(
        { refreshToken: 'rt', clientId: 'cid' },
        fakeTokenFetch(400, 'unsupported_grant_type')
      )
    ).rejects.toMatchObject({ code: 'TOKEN_REFRESH_FAILED' })
  })

  it('maps invalid_grant to NEEDS_REAUTH — a dead grant needs a sign-in, not a retry (#214)', async () => {
    await expect(
      refreshGoogleTokens(
        { refreshToken: 'rt', clientId: 'cid' },
        fakeTokenFetch(400, '{"error": "invalid_grant", "error_description": "Bad Request"}')
      )
    ).rejects.toMatchObject({
      code: 'NEEDS_REAUTH',
      message: expect.stringContaining('reconnect')
    })
  })

  it('throws NETWORK when the endpoint cannot be reached', async () => {
    const err = await refreshGoogleTokens(
      { refreshToken: 'rt', clientId: 'cid' },
      failingFetch()
    ).catch((e) => e)
    expect(err).toBeInstanceOf(OAuthError)
    expect(err.code).toBe('NETWORK')
  })
})

describe('exchangeCodeForTokens (regression — refactor must not change behavior)', () => {
  it('still throws TOKEN_EXCHANGE_FAILED on a non-2xx response', async () => {
    const { exchangeCodeForTokens } = await import('../src/main/accounts/oauth')
    await expect(
      exchangeCodeForTokens(
        { code: 'c', verifier: 'v', clientId: 'cid', redirectUri: 'http://127.0.0.1:5' },
        fakeTokenFetch(400, 'bad')
      )
    ).rejects.toMatchObject({ code: 'TOKEN_EXCHANGE_FAILED' })
  })
})
