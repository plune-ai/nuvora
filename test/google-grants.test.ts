import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  clearGrant,
  isGrantFresh,
  readGrant,
  writeGrant,
  type CredentialWithGrants
} from '../src/main/google/grants'
import { createGoogleService, type GoogleService } from '../src/main/google/service'
import type { SecretStore } from '../src/main/accounts/secrets'
import type { OAuthTokens } from '../src/main/accounts/oauth'

// Incremental Google grants (#45). The point of the design is that the extra scopes live INSIDE
// the existing credential bundle — so the tests that matter are the ones proving a grant write
// can't clobber the mail credential the account authenticates IMAP with.

const NOW = 1_700_000_000_000

/** A one-account in-memory SecretStore. */
function fakeStore(initial?: CredentialWithGrants): SecretStore & { raw: () => string | null } {
  let value = initial ? JSON.stringify(initial) : null
  return {
    set: (_id, plaintext) => {
      value = plaintext
    },
    get: () => value,
    remove: () => {
      value = null
    },
    raw: () => value
  }
}

const mailCredential = (): CredentialWithGrants => ({
  accessToken: 'mail-access',
  refreshToken: 'mail-refresh',
  expiresAt: NOW + 3_600_000
})

const tokens = (over: Partial<OAuthTokens> = {}): OAuthTokens => ({
  access_token: 'cal-access',
  refresh_token: 'cal-refresh',
  expires_in: 3600,
  token_type: 'Bearer',
  ...over
})

describe('writeGrant', () => {
  it('stores a grant beside the mail credential without disturbing it', () => {
    // Overwriting the bundle would sign the account out of its own mailbox.
    const store = fakeStore(mailCredential())
    expect(writeGrant(store, 1, 'calendar', tokens(), NOW)).toBe(true)

    const stored = JSON.parse(store.raw()!) as CredentialWithGrants
    expect(stored.accessToken).toBe('mail-access')
    expect(stored.refreshToken).toBe('mail-refresh')
    expect(stored.grants?.calendar).toEqual({
      accessToken: 'cal-access',
      refreshToken: 'cal-refresh',
      expiresAt: NOW + 3_600_000
    })
  })

  it('keeps the existing refresh token when a refresh response omits one', () => {
    const store = fakeStore(mailCredential())
    writeGrant(store, 1, 'calendar', tokens(), NOW)
    writeGrant(
      store,
      1,
      'calendar',
      tokens({ access_token: 'newer', refresh_token: undefined }),
      NOW
    )

    // Dropping it would leave the grant with no way to renew itself.
    expect(readGrant(store, 1, 'calendar')).toMatchObject({
      accessToken: 'newer',
      refreshToken: 'cal-refresh'
    })
  })

  it('keeps grants for different services independent', () => {
    const store = fakeStore(mailCredential())
    writeGrant(store, 1, 'calendar', tokens(), NOW)
    writeGrant(store, 1, 'drive', tokens({ access_token: 'drive-access' }), NOW)

    expect(readGrant(store, 1, 'calendar')?.accessToken).toBe('cal-access')
    expect(readGrant(store, 1, 'drive')?.accessToken).toBe('drive-access')
  })

  it('refuses when there is no credential to merge into', () => {
    const store = fakeStore()
    expect(writeGrant(store, 1, 'calendar', tokens(), NOW)).toBe(false)
  })

  it('survives an unreadable bundle', () => {
    const store = fakeStore()
    store.set(1, 'not json')
    expect(writeGrant(store, 1, 'calendar', tokens(), NOW)).toBe(false)
    expect(readGrant(store, 1, 'calendar')).toBeNull()
  })
})

describe('clearGrant', () => {
  it('drops one grant and leaves the mail credential signed in', () => {
    const store = fakeStore(mailCredential())
    writeGrant(store, 1, 'calendar', tokens(), NOW)
    writeGrant(store, 1, 'drive', tokens(), NOW)

    expect(clearGrant(store, 1, 'calendar')).toBe(true)

    const stored = JSON.parse(store.raw()!) as CredentialWithGrants
    expect(stored.accessToken).toBe('mail-access') // still authenticated for IMAP
    expect(stored.grants?.calendar).toBeUndefined()
    expect(stored.grants?.drive).toBeDefined()
  })

  it('reports nothing to clear', () => {
    expect(clearGrant(fakeStore(mailCredential()), 1, 'calendar')).toBe(false)
  })
})

describe('isGrantFresh', () => {
  it('treats a token near expiry as stale, so a call cannot start with one that dies mid-flight', () => {
    expect(isGrantFresh({ accessToken: 'a', expiresAt: NOW + 3_600_000 }, NOW)).toBe(true)
    expect(isGrantFresh({ accessToken: 'a', expiresAt: NOW + 30_000 }, NOW)).toBe(false)
    expect(isGrantFresh({ accessToken: 'a', expiresAt: NOW - 1 }, NOW)).toBe(false)
    expect(isGrantFresh({ accessToken: '', expiresAt: NOW + 3_600_000 }, NOW)).toBe(false)
  })
})

describe('createGoogleService', () => {
  let store: ReturnType<typeof fakeStore>
  let dao: { accounts: { get: (id: number) => unknown } }
  let refresh: ReturnType<typeof vi.fn>
  let authorize: ReturnType<typeof vi.fn>
  let exchange: ReturnType<typeof vi.fn>
  let service: GoogleService

  const build = (): GoogleService =>
    createGoogleService({
      dao: dao as never,
      store,
      env: { GOOGLE_OAUTH_CLIENT_ID: 'client-id' } as NodeJS.ProcessEnv,
      now: () => NOW,
      refresh: refresh as never,
      authorize: authorize as never,
      exchange: exchange as never
    })

  beforeEach(() => {
    store = fakeStore(mailCredential())
    dao = { accounts: { get: () => ({ id: 1, provider: 'gmail', auth_type: 'oauth2' }) } }
    refresh = vi.fn(async () => tokens({ access_token: 'refreshed' }))
    authorize = vi.fn(async () => ({ code: 'code', redirectUri: 'http://127.0.0.1:1/' }))
    exchange = vi.fn(async () => tokens({ access_token: 'granted' }))
    service = build()
  })

  it('asks for consent when there is no grant yet', async () => {
    expect(await service.accessToken(1, 'calendar')).toEqual({
      ok: false,
      reason: 'consent-required'
    })
  })

  it('returns a fresh token without touching the network', async () => {
    writeGrant(store, 1, 'calendar', tokens(), NOW)
    expect(await service.accessToken(1, 'calendar')).toEqual({
      ok: true,
      accessToken: 'cal-access'
    })
    expect(refresh).not.toHaveBeenCalled()
  })

  it('refreshes an expired grant silently', async () => {
    writeGrant(store, 1, 'calendar', tokens({ expires_in: -1 }), NOW)

    expect(await service.accessToken(1, 'calendar')).toEqual({ ok: true, accessToken: 'refreshed' })
    expect(refresh).toHaveBeenCalledWith(
      expect.objectContaining({ refreshToken: 'cal-refresh', clientId: 'client-id' })
    )
  })

  it('drops a revoked grant and asks for consent again rather than retrying forever', async () => {
    writeGrant(store, 1, 'calendar', tokens({ expires_in: -1 }), NOW)
    refresh.mockRejectedValueOnce(new Error('invalid_grant'))

    expect(await service.accessToken(1, 'calendar')).toEqual({
      ok: false,
      reason: 'consent-required'
    })
    expect(readGrant(store, 1, 'calendar')).toBeNull()
  })

  it('asks for consent when an expired grant has no refresh token', async () => {
    writeGrant(store, 1, 'calendar', tokens({ expires_in: -1, refresh_token: undefined }), NOW)
    expect(await service.accessToken(1, 'calendar')).toEqual({
      ok: false,
      reason: 'consent-required'
    })
  })

  it('connect runs consent for that service only, and stores the result', async () => {
    expect(await service.connect(1, 'calendar')).toEqual({ ok: true, accessToken: 'granted' })
    expect(readGrant(store, 1, 'calendar')?.accessToken).toBe('granted')

    // The requested scope is the calendar one — not the mail scopes the account already granted.
    const url = await authorize.mock.calls[0][0].buildAuthUrl('http://127.0.0.1:1/')
    expect(url).toContain('calendar.readonly')
    expect(url).not.toContain('mail.google.com')
  })

  it('reports a cancelled or failed consent as an error rather than throwing', async () => {
    authorize.mockRejectedValueOnce(new Error('CANCELLED'))
    expect(await service.connect(1, 'calendar')).toMatchObject({ ok: false, reason: 'error' })
  })

  it('refuses a non-Google account', async () => {
    dao.accounts.get = () => ({ id: 1, provider: 'imap', auth_type: 'password' })
    service = build()

    expect(await service.accessToken(1, 'calendar')).toMatchObject({ ok: false, reason: 'error' })
    expect(await service.connect(1, 'calendar')).toMatchObject({ ok: false, reason: 'error' })
  })

  it('reports unconfigured OAuth rather than opening a browser', async () => {
    service = createGoogleService({
      dao: dao as never,
      store,
      env: {} as NodeJS.ProcessEnv,
      now: () => NOW,
      authorize: authorize as never
    })

    expect(await service.connect(1, 'calendar')).toMatchObject({ ok: false, reason: 'error' })
    expect(authorize).not.toHaveBeenCalled()
  })

  it('lists which grants an account holds, and forgets one on request', () => {
    writeGrant(store, 1, 'calendar', tokens(), NOW)
    expect(service.granted(1)).toEqual(['calendar'])

    expect(service.disconnect(1, 'calendar')).toBe(true)
    expect(service.granted(1)).toEqual([])
  })
})
