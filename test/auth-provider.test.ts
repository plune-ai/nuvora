import { describe, it, expect, vi } from 'vitest'

// auth-provider → oauth.ts imports electron's `shell`; stub so the module loads.
vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }))

import type { Account } from '../src/main/db/models'
import type { SecretStore } from '../src/main/accounts/secrets'
import {
  getAccessToken,
  forceRefresh,
  credentialFromGoogle,
  credentialFromMicrosoft,
  type AccessToken,
  type StoredCredential
} from '../src/main/accounts/auth-provider'
import { OAuthError, type OAuthTokens } from '../src/main/accounts/oauth'
import type { MicrosoftTokens } from '../src/main/accounts/oauth-microsoft'

/** A fake SecretStore backed by a Map — runs the provider with no Electron/DB. */
function fakeStore(seed?: Record<number, StoredCredential>): SecretStore & {
  setSpy: ReturnType<typeof vi.fn>
} {
  const rows = new Map<number, string>()
  if (seed)
    for (const [id, cred] of Object.entries(seed)) rows.set(Number(id), JSON.stringify(cred))
  const setSpy = vi.fn((id: number, plaintext: string): void => {
    rows.set(id, plaintext)
  })
  return {
    set: setSpy,
    get: (id) => rows.get(id) ?? null,
    remove: (id): void => {
      rows.delete(id)
    },
    setSpy
  }
}

const gmail = { id: 1, email: 'me@gmail.com', provider: 'gmail', auth_type: 'oauth2' } as Account
const outlook = {
  id: 2,
  email: 'me@outlook.com',
  provider: 'outlook',
  auth_type: 'oauth2'
} as Account
const ENV = {
  GOOGLE_OAUTH_CLIENT_ID: 'cid',
  GOOGLE_OAUTH_CLIENT_SECRET: 'sec'
} as NodeJS.ProcessEnv

describe('credential normalizers', () => {
  it('stamps an absolute expiresAt for Google from the relative expires_in', () => {
    const t: OAuthTokens = {
      access_token: 'at',
      refresh_token: 'rt',
      expires_in: 3600,
      token_type: 'Bearer'
    }
    expect(credentialFromGoogle(t, 1_000_000)).toEqual({
      accessToken: 'at',
      refreshToken: 'rt',
      expiresAt: 1_000_000 + 3600 * 1000,
      cache: undefined
    })
  })
  it('carries Microsoft absolute expiry + cache, no refresh token', () => {
    const t: MicrosoftTokens = {
      accessToken: 'ms',
      expiresOn: '2030-01-01T00:00:00.000Z',
      cache: 'blob'
    }
    expect(credentialFromMicrosoft(t)).toEqual({
      accessToken: 'ms',
      expiresAt: Date.parse('2030-01-01T00:00:00.000Z'),
      cache: 'blob'
    })
  })
  it('treats a null Microsoft expiry as already-stale (0)', () => {
    expect(
      credentialFromMicrosoft({ accessToken: 'ms', expiresOn: null, cache: 'blob' }).expiresAt
    ).toBe(0)
  })
})

describe('getAccessToken — fresh token', () => {
  it('returns the stored token without refreshing when far from expiry', async () => {
    const store = fakeStore({
      1: { accessToken: 'fresh', refreshToken: 'rt', expiresAt: 10_000_000 }
    })
    const refreshGoogle = vi.fn()
    const token = await getAccessToken(gmail, store, {
      now: () => 9_000_000,
      env: ENV,
      refreshGoogle
    })
    expect(token).toEqual({ user: 'me@gmail.com', accessToken: 'fresh' })
    expect(refreshGoogle).not.toHaveBeenCalled()
    expect(store.setSpy).not.toHaveBeenCalled()
  })
})

describe('getAccessToken — expired Google token', () => {
  it('refreshes, preserves the old refresh token when the response omits one, persists', async () => {
    const store = fakeStore({
      1: { accessToken: 'stale', refreshToken: 'rt-old', expiresAt: 1000 }
    })
    const refreshGoogle = vi.fn(
      async () =>
        ({ access_token: 'new-at', expires_in: 3600, token_type: 'Bearer' }) as OAuthTokens
    )
    const token = await getAccessToken(gmail, store, { now: () => 5000, env: ENV, refreshGoogle })
    expect(refreshGoogle).toHaveBeenCalledWith({
      refreshToken: 'rt-old',
      clientId: 'cid',
      clientSecret: 'sec'
    })
    expect(token).toEqual({ user: 'me@gmail.com', accessToken: 'new-at' })
    const saved = JSON.parse(store.setSpy.mock.calls[0][1]) as StoredCredential
    expect(saved.accessToken).toBe('new-at')
    expect(saved.refreshToken).toBe('rt-old') // preserved
    expect(saved.expiresAt).toBe(5000 + 3600 * 1000)
  })

  it('uses a rotated refresh token when Google returns one', async () => {
    const store = fakeStore({
      1: { accessToken: 'stale', refreshToken: 'rt-old', expiresAt: 1000 }
    })
    const refreshGoogle = vi.fn(
      async () =>
        ({
          access_token: 'new-at',
          refresh_token: 'rt-new',
          expires_in: 3600,
          token_type: 'Bearer'
        }) as OAuthTokens
    )
    await getAccessToken(gmail, store, { now: () => 5000, env: ENV, refreshGoogle })
    const saved = JSON.parse(store.setSpy.mock.calls[0][1]) as StoredCredential
    expect(saved.refreshToken).toBe('rt-new')
  })

  it('fails NO_CREDENTIAL when the Google credential has no refresh token', async () => {
    const store = fakeStore({ 1: { accessToken: 'stale', expiresAt: 1000 } })
    await expect(
      getAccessToken(gmail, store, { now: () => 5000, env: ENV, refreshGoogle: vi.fn() })
    ).rejects.toMatchObject({ code: 'NO_CREDENTIAL' })
  })
})

describe('getAccessToken — expired Microsoft token', () => {
  it('refreshes via the msal cache and persists the re-serialized cache', async () => {
    const store = fakeStore({
      2: { accessToken: 'stale', expiresAt: 1000, cache: 'old-cache' }
    })
    const refreshMicrosoft = vi.fn(
      async () =>
        ({
          accessToken: 'new-ms',
          expiresOn: '2035-01-01T00:00:00.000Z',
          cache: 'new-cache'
        }) as MicrosoftTokens
    )
    const token = await getAccessToken(outlook, store, { now: () => 5000, refreshMicrosoft })
    expect(refreshMicrosoft).toHaveBeenCalledWith('old-cache')
    expect(token).toEqual({ user: 'me@outlook.com', accessToken: 'new-ms' })
    const saved = JSON.parse(store.setSpy.mock.calls[0][1]) as StoredCredential
    expect(saved.cache).toBe('new-cache')
    expect(saved.expiresAt).toBe(Date.parse('2035-01-01T00:00:00.000Z'))
  })

  it('fails NO_CREDENTIAL when the Outlook credential has no cache', async () => {
    const store = fakeStore({ 2: { accessToken: 'stale', expiresAt: 1000 } })
    await expect(
      getAccessToken(outlook, store, { now: () => 5000, refreshMicrosoft: vi.fn() })
    ).rejects.toMatchObject({ code: 'NO_CREDENTIAL' })
  })
})

describe('getAccessToken — errors', () => {
  it('fails NO_CREDENTIAL when nothing is stored', async () => {
    await expect(getAccessToken(gmail, fakeStore(), {})).rejects.toMatchObject({
      code: 'NO_CREDENTIAL'
    })
  })
  it('fails NOT_IMPLEMENTED for a Yahoo account', async () => {
    const store = fakeStore({ 3: { accessToken: 'stale', expiresAt: 1000 } })
    const yahoo = {
      id: 3,
      email: 'me@yahoo.com',
      provider: 'yahoo',
      auth_type: 'oauth2'
    } as Account
    await expect(getAccessToken(yahoo, store, { now: () => 5000 })).rejects.toMatchObject({
      code: 'NOT_IMPLEMENTED'
    })
  })
})

describe('forceRefresh', () => {
  it('refreshes even when the token is still fresh', async () => {
    const store = fakeStore({
      1: { accessToken: 'fresh', refreshToken: 'rt', expiresAt: 10_000_000 }
    })
    const refreshGoogle = vi.fn(
      async () =>
        ({ access_token: 'forced', expires_in: 3600, token_type: 'Bearer' }) as OAuthTokens
    )
    const token = await forceRefresh(gmail, store, {
      now: () => 9_000_000,
      env: ENV,
      refreshGoogle
    })
    expect(refreshGoogle).toHaveBeenCalledOnce()
    expect(token.accessToken).toBe('forced')
  })
})

describe('single-flight refresh (#76)', () => {
  // A Google refresh that suspends on a gate until the test releases it, so every
  // concurrent caller is guaranteed to pile up on the SAME in-flight refresh.
  function gatedRefresh(accessToken = 'new-at'): {
    refreshGoogle: ReturnType<typeof vi.fn>
    release: () => void
  } {
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const refreshGoogle = vi.fn(async () => {
      await gate
      return { access_token: accessToken, expires_in: 3600, token_type: 'Bearer' } as OAuthTokens
    })
    return { refreshGoogle, release }
  }

  it('collapses concurrent getAccessToken refreshes into one provider call', async () => {
    const store = fakeStore({ 1: { accessToken: 'stale', refreshToken: 'rt', expiresAt: 1000 } })
    const { refreshGoogle, release } = gatedRefresh()
    const inflight = new Map<number, Promise<AccessToken>>()
    const deps = { now: () => 5000, env: ENV, refreshGoogle, inflight }

    const settled = Promise.all([
      getAccessToken(gmail, store, deps),
      getAccessToken(gmail, store, deps),
      getAccessToken(gmail, store, deps)
    ])
    release() // let the single in-flight refresh complete
    const tokens = await settled

    expect(refreshGoogle).toHaveBeenCalledOnce() // one refresh serves all three callers
    expect(store.setSpy).toHaveBeenCalledOnce() // persisted exactly once
    expect(tokens).toEqual([
      { user: 'me@gmail.com', accessToken: 'new-at' },
      { user: 'me@gmail.com', accessToken: 'new-at' },
      { user: 'me@gmail.com', accessToken: 'new-at' }
    ])
    expect(inflight.size).toBe(0) // slot cleared after settle
  })

  it('shares the in-flight refresh between getAccessToken and a reactive forceRefresh', async () => {
    const store = fakeStore({ 1: { accessToken: 'stale', refreshToken: 'rt', expiresAt: 1000 } })
    const { refreshGoogle, release } = gatedRefresh()
    const inflight = new Map<number, Promise<AccessToken>>()
    const deps = { now: () => 5000, env: ENV, refreshGoogle, inflight }

    const settled = Promise.all([
      getAccessToken(gmail, store, deps),
      forceRefresh(gmail, store, deps) // a 401 handler firing during the same window
    ])
    release()
    await settled

    expect(refreshGoogle).toHaveBeenCalledOnce() // forceRefresh joins the running refresh
  })

  it('clears the slot on failure so a later refresh can retry (revoked token → re-auth)', async () => {
    const store = fakeStore({ 1: { accessToken: 'stale', refreshToken: 'rt', expiresAt: 1000 } })
    const refreshGoogle = vi
      .fn()
      .mockRejectedValueOnce(new OAuthError('TOKEN_REFRESH_FAILED', 'invalid_grant'))
      .mockResolvedValueOnce({
        access_token: 'recovered',
        expires_in: 3600,
        token_type: 'Bearer'
      } as OAuthTokens)
    const inflight = new Map<number, Promise<AccessToken>>()
    const deps = { now: () => 5000, env: ENV, refreshGoogle, inflight }

    await expect(getAccessToken(gmail, store, deps)).rejects.toMatchObject({
      code: 'TOKEN_REFRESH_FAILED'
    })
    expect(inflight.size).toBe(0) // a failed refresh leaves no poisoned promise behind

    // A fresh attempt (e.g. after the user re-authorizes) is not stuck replaying the dead one.
    const token = await getAccessToken(gmail, store, deps)
    expect(token.accessToken).toBe('recovered')
    expect(refreshGoogle).toHaveBeenCalledTimes(2)
  })
})
