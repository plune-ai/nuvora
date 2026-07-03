import { describe, it, expect, vi } from 'vitest'

// oauth-connect → auth-provider → oauth.ts imports electron's `shell`; stub it.
vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }))

import type { Account } from '../src/main/db/models'
import type { SecretStore } from '../src/main/accounts/secrets'
import {
  verifyOAuthConnection,
  isAuthError,
  type AccessToken
} from '../src/main/accounts/oauth-connect'

const account = { id: 1, email: 'me@gmail.com', provider: 'gmail' } as Account
const store = {} as SecretStore // never touched — getAccessToken/forceRefresh are faked
const TOKEN: AccessToken = { user: 'me@gmail.com', accessToken: 'at' }

describe('isAuthError', () => {
  it('matches imapflow authenticationFailed and SMTP 535 / EAUTH', () => {
    expect(isAuthError({ authenticationFailed: true })).toBe(true)
    expect(isAuthError({ code: 'AUTHENTICATIONFAILED' })).toBe(true)
    expect(isAuthError({ code: 'EAUTH' })).toBe(true)
    expect(isAuthError({ responseCode: 535 })).toBe(true)
  })
  it('ignores non-auth errors', () => {
    expect(isAuthError({ code: 'ECONNREFUSED' })).toBe(false)
    expect(isAuthError(new Error('nope'))).toBe(false)
    expect(isAuthError(null)).toBe(false)
  })
})

describe('verifyOAuthConnection — happy path', () => {
  it('reports both legs ok when the transports resolve', async () => {
    const res = await verifyOAuthConnection(account, store, {
      getAccessToken: vi.fn(async () => TOKEN),
      forceRefresh: vi.fn(),
      connectImap: vi.fn(async () => {}),
      verifySmtp: vi.fn(async () => {})
    })
    expect(res).toEqual({ imap: { ok: true }, smtp: { ok: true } })
  })
})

describe('verifyOAuthConnection — reactive refresh', () => {
  it('force-refreshes and retries once after an auth failure, then succeeds', async () => {
    const forceRefresh = vi.fn(async () => ({ user: 'me@gmail.com', accessToken: 'fresh' }))
    const connectImap = vi
      .fn()
      .mockRejectedValueOnce({ authenticationFailed: true })
      .mockResolvedValueOnce(undefined)
    const res = await verifyOAuthConnection(account, store, {
      getAccessToken: vi.fn(async () => TOKEN),
      forceRefresh,
      connectImap,
      verifySmtp: vi.fn(async () => {})
    })
    expect(res.imap).toEqual({ ok: true })
    expect(forceRefresh).toHaveBeenCalledOnce()
    expect(connectImap).toHaveBeenCalledTimes(2)
    // The retry used the refreshed token.
    expect(connectImap.mock.calls[1][1]).toEqual({ user: 'me@gmail.com', accessToken: 'fresh' })
  })

  it('reports AUTH when the retry still fails to authenticate', async () => {
    const res = await verifyOAuthConnection(account, store, {
      getAccessToken: vi.fn(async () => TOKEN),
      forceRefresh: vi.fn(async () => TOKEN),
      connectImap: vi.fn(async () => {
        throw { authenticationFailed: true }
      }),
      verifySmtp: vi.fn(async () => {})
    })
    expect(res.imap).toEqual({ ok: false, code: 'AUTH', message: expect.any(String) })
  })

  it('does not refresh or retry a non-auth (host/network) failure', async () => {
    const forceRefresh = vi.fn()
    const connectImap = vi.fn(async () => {
      throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' })
    })
    const res = await verifyOAuthConnection(account, store, {
      getAccessToken: vi.fn(async () => TOKEN),
      forceRefresh,
      connectImap,
      verifySmtp: vi.fn(async () => {})
    })
    expect(res.imap).toEqual({ ok: false, code: 'ECONNREFUSED', message: 'down' })
    expect(forceRefresh).not.toHaveBeenCalled()
    expect(connectImap).toHaveBeenCalledOnce()
  })
})
