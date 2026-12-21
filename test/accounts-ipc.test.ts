import { describe, it, expect, vi, beforeEach } from 'vitest'

// `accounts/ipc.ts` reaches electron's `safeStorage` (secrets) and, via `oauth.ts`,
// `shell` (browser opener); stub both so the wiring runs without a real Electron app.
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => Buffer.from(b).toString('utf8')
  },
  shell: { openExternal: vi.fn() }
}))

import { registerAccountHandlers } from '../src/main/accounts/ipc'
import {
  IpcChannel,
  type AutoconfigResult,
  type ConnectionTestResult,
  type ManualAccountInput
} from '../src/shared/ipc'
import { OAuthError, type GoogleOAuthOutcome } from '../src/main/accounts/oauth'
import type { MicrosoftOAuthOutcome } from '../src/main/accounts/oauth-microsoft'
import type { Dao } from '../src/main/db/dao'
import type { Account, NewAccount } from '../src/main/db/models'

function createFakeIpcMain(): {
  handlers: Record<string, (...args: unknown[]) => unknown>
  handle(channel: string, cb: (...args: unknown[]) => unknown): void
} {
  const handlers: Record<string, (...args: unknown[]) => unknown> = {}
  return {
    handlers,
    handle(channel, cb) {
      handlers[channel] = cb
    }
  }
}

/** In-memory accounts repo — just enough of `Dao` for the onboarding handlers. */
function createFakeDao(): Dao {
  const rows: Account[] = []
  const secretRows = new Map<number, Uint8Array>()
  let nextId = 1
  return {
    accounts: {
      create: (data: NewAccount): number => {
        const id = nextId++
        rows.push({ id, ...data } as Account)
        return id
      },
      getByEmail: (email: string): Account | undefined => rows.find((r) => r.email === email),
      get: (id: number): Account | undefined => rows.find((r) => r.id === id),
      list: (): Account[] => rows,
      update: (): boolean => true,
      remove: (): boolean => true
    },
    secrets: {
      put: (id: number, ciphertext: Uint8Array): void => {
        secretRows.set(id, ciphertext)
      },
      get: (id: number): Uint8Array | undefined => secretRows.get(id),
      remove: (id: number): boolean => secretRows.delete(id)
    }
  } as unknown as Dao
}

const input: ManualAccountInput = {
  email: 'User@Example.com',
  displayName: 'Me',
  username: 'user@example.com',
  password: 'pw',
  imap: { host: 'imap.example.com', port: 993, secure: true },
  smtp: { host: 'smtp.example.com', port: 587, secure: false }
}

describe('registerAccountHandlers — account:add', () => {
  let dao: Dao
  let storeSecret: ReturnType<typeof vi.fn>
  let ipcMain: ReturnType<typeof createFakeIpcMain>

  beforeEach(() => {
    dao = createFakeDao()
    storeSecret = vi.fn()
    ipcMain = createFakeIpcMain()
    registerAccountHandlers(ipcMain as never, { dao, storeSecret })
  })

  it('creates an account, lowercases the email and stores the secret', () => {
    const res = ipcMain.handlers[IpcChannel.AccountAdd]({}, input) as {
      ok: boolean
      accountId?: number
    }
    expect(res).toEqual({ ok: true, accountId: 1 })
    expect(dao.accounts.getByEmail('user@example.com')).toBeDefined()
    expect(storeSecret).toHaveBeenCalledWith(1, 'pw')
  })

  it('rejects a duplicate email as data, not a throw', () => {
    ipcMain.handlers[IpcChannel.AccountAdd]({}, input)
    const res = ipcMain.handlers[IpcChannel.AccountAdd]({}, input) as { ok: boolean; code?: string }
    expect(res.ok).toBe(false)
    expect(res.code).toBe('DUPLICATE')
  })

  it('rejects invalid input before touching the DB', () => {
    const res = ipcMain.handlers[IpcChannel.AccountAdd]({}, { ...input, email: 'bad' }) as {
      ok: boolean
      code?: string
    }
    expect(res).toEqual({ ok: false, code: 'INVALID', message: expect.any(String) })
    expect(storeSecret).not.toHaveBeenCalled()
  })
})

describe('registerAccountHandlers — delegation', () => {
  it('delegates autoconfig and testConnection to the injected deps', async () => {
    const ipcMain = createFakeIpcMain()
    const resolveAutoconfig = vi.fn(async (): Promise<AutoconfigResult> => ({
      found: false,
      source: 'none',
      oauthRequired: false
    }))
    const testConnection = vi.fn(async (): Promise<ConnectionTestResult> => ({
      imap: { ok: true },
      smtp: { ok: true }
    }))
    registerAccountHandlers(ipcMain as never, {
      dao: createFakeDao(),
      resolveAutoconfig,
      testConnection
    })

    await ipcMain.handlers[IpcChannel.AccountAutoconfig]({}, { email: 'x@y.com' })
    expect(resolveAutoconfig).toHaveBeenCalledWith('x@y.com')

    await ipcMain.handlers[IpcChannel.AccountTestConnection]({}, input)
    expect(testConnection).toHaveBeenCalledWith(input)
  })
})

describe('registerAccountHandlers — account:startOAuth', () => {
  const outcome: GoogleOAuthOutcome = {
    email: 'Me@Gmail.com',
    tokens: { access_token: 'at', refresh_token: 'rt', expires_in: 3600, token_type: 'Bearer' }
  }

  function wire(runGoogleOAuth: () => Promise<GoogleOAuthOutcome>): {
    dao: Dao
    storeSecret: ReturnType<typeof vi.fn>
    run: (req?: unknown) => Promise<unknown>
  } {
    const dao = createFakeDao()
    const storeSecret = vi.fn()
    const ipcMain = createFakeIpcMain()
    registerAccountHandlers(ipcMain as never, { dao, storeSecret, runGoogleOAuth })
    return {
      dao,
      storeSecret,
      run: (req = { provider: 'google' }) => ipcMain.handlers[IpcChannel.AccountStartOauth]({}, req)
    }
  }

  it('creates a gmail/oauth2 account, lowercases the email and stores the tokens', async () => {
    const { dao, storeSecret, run } = wire(vi.fn(async () => outcome))
    const res = await run()
    expect(res).toEqual({ ok: true, accountId: 1, email: 'me@gmail.com' })
    const acct = dao.accounts.getByEmail('me@gmail.com')
    expect(acct?.provider).toBe('gmail')
    expect(acct?.auth_type).toBe('oauth2')
    expect(acct?.imap_host).toBe('imap.gmail.com')
    // Onboarding now persists a normalized StoredCredential (absolute expiresAt), not
    // the raw Google bundle. expiresAt depends on Date.now(), so assert structurally.
    const [, blob] = (storeSecret as unknown as { mock: { calls: [number, string][] } }).mock
      .calls[0]
    const stored = JSON.parse(blob)
    expect(stored.accessToken).toBe('at')
    expect(stored.refreshToken).toBe('rt')
    expect(typeof stored.expiresAt).toBe('number')
    expect(stored.expiresAt).toBeGreaterThan(Date.now())
    expect(stored.cache).toBeUndefined()
  })

  it('re-auth of a known account refreshes tokens without a duplicate', async () => {
    const { dao, storeSecret, run } = wire(vi.fn(async () => outcome))
    await run()
    const res = await run()
    expect(res).toEqual({ ok: true, accountId: 1, email: 'me@gmail.com' })
    expect(dao.accounts.list()).toHaveLength(1)
    expect(storeSecret).toHaveBeenCalledTimes(2)
  })

  it('turns a coded OAuthError into a data result, not a throw', async () => {
    const { run } = wire(
      vi.fn(async () => {
        throw new OAuthError('OAUTH_NOT_CONFIGURED', 'set GOOGLE_OAUTH_CLIENT_ID')
      })
    )
    const res = await run()
    expect(res).toEqual({
      ok: false,
      code: 'OAUTH_NOT_CONFIGURED',
      message: 'set GOOGLE_OAUTH_CLIENT_ID'
    })
  })
})

describe('registerAccountHandlers — account:startOAuth (microsoft)', () => {
  const msOutcome: MicrosoftOAuthOutcome = {
    email: 'User@Outlook.com',
    tokens: { accessToken: 'ms-at', expiresOn: '2030-01-01T00:00:00.000Z', cache: 'ms-cache-blob' }
  }
  const googleOutcome: GoogleOAuthOutcome = {
    email: 'x@gmail.com',
    tokens: { access_token: 'at', expires_in: 3600, token_type: 'Bearer' }
  }

  it('dispatches provider:microsoft to an outlook/oauth2 account with the msal cache', async () => {
    const dao = createFakeDao()
    const storeSecret = vi.fn()
    const ipcMain = createFakeIpcMain()
    registerAccountHandlers(ipcMain as never, {
      dao,
      storeSecret,
      runMicrosoftOAuth: vi.fn(async () => msOutcome)
    })
    const res = await ipcMain.handlers[IpcChannel.AccountStartOauth]({}, { provider: 'microsoft' })
    expect(res).toEqual({ ok: true, accountId: 1, email: 'user@outlook.com' })
    const acct = dao.accounts.getByEmail('user@outlook.com')
    expect(acct?.provider).toBe('outlook')
    expect(acct?.auth_type).toBe('oauth2')
    expect(acct?.imap_host).toBe('outlook.office365.com')
    expect(acct?.smtp_host).toBe('smtp.office365.com')
    expect(acct?.smtp_port).toBe(587)
    // The stored secret is the normalized credential — msal cache + absolute expiry.
    const [, blob] = (storeSecret as unknown as { mock: { calls: [number, string][] } }).mock
      .calls[0]
    const stored = JSON.parse(blob)
    expect(stored.accessToken).toBe('ms-at')
    expect(stored.cache).toBe('ms-cache-blob')
    expect(stored.expiresAt).toBe(Date.parse('2030-01-01T00:00:00.000Z'))
    expect(stored.refreshToken).toBeUndefined()
  })

  it('routes microsoft without invoking the google flow', async () => {
    const ipcMain = createFakeIpcMain()
    const runGoogleOAuth = vi.fn(async () => googleOutcome)
    const runMicrosoftOAuth = vi.fn(async () => msOutcome)
    registerAccountHandlers(ipcMain as never, {
      dao: createFakeDao(),
      storeSecret: vi.fn(),
      runGoogleOAuth,
      runMicrosoftOAuth
    })
    await ipcMain.handlers[IpcChannel.AccountStartOauth]({}, { provider: 'microsoft' })
    expect(runMicrosoftOAuth).toHaveBeenCalledOnce()
    expect(runGoogleOAuth).not.toHaveBeenCalled()
  })
})

describe('registerAccountHandlers — durable secret wiring (no injected storeSecret)', () => {
  it('persists the account secret through dao.secrets when storeSecret is not injected', () => {
    const dao = createFakeDao()
    const ipcMain = createFakeIpcMain()
    registerAccountHandlers(ipcMain as never, { dao }) // no storeSecret → default SecretStore
    const res = ipcMain.handlers[IpcChannel.AccountAdd]({}, input) as {
      ok: boolean
      accountId?: number
    }
    expect(res.ok).toBe(true)
    const blob = dao.secrets.get(1)
    expect(blob).toBeDefined()
    expect(Buffer.from(blob!).toString('utf8')).toBe('pw') // stored (and decrypts) back to the password
  })
})

/**
 * The reconnect the accounts panel offers (#214) is this handler, not a second flow: its button
 * re-runs `account:startOAuth` for an account that already exists. These pin the two halves of
 * the sentence the panel prints beside it — "Nothing is lost; syncing resumes as soon as you
 * sign in again."
 */
describe('registerAccountHandlers — reconnect of an existing account', () => {
  const outcome: GoogleOAuthOutcome = {
    email: 'anna@work.io',
    tokens: { access_token: 'first', refresh_token: 'rt', expires_in: 3600, token_type: 'Bearer' }
  }

  function wire(runGoogleOAuth: () => Promise<GoogleOAuthOutcome>): {
    dao: Dao
    storeSecret: ReturnType<typeof vi.fn>
    startSync: ReturnType<typeof vi.fn>
    run: () => Promise<unknown>
  } {
    const dao = createFakeDao()
    const storeSecret = vi.fn()
    const startSync = vi.fn()
    const ipcMain = createFakeIpcMain()
    registerAccountHandlers(ipcMain as never, { dao, storeSecret, startSync, runGoogleOAuth })
    return {
      dao,
      storeSecret,
      startSync,
      run: () => ipcMain.handlers[IpcChannel.AccountStartOauth]({}, { provider: 'google' })
    }
  }

  it('replaces the credential in place and leaves the account row untouched', async () => {
    let token = 'first'
    const { dao, storeSecret, run } = wire(
      vi.fn(async () => ({ ...outcome, tokens: { ...outcome.tokens, access_token: token } }))
    )
    await run()
    const before = { ...(dao.accounts.getByEmail('anna@work.io') as Account) }

    token = 'second'
    await run()

    // Same account, same server settings: a reconnect re-enters nothing.
    expect(dao.accounts.list()).toHaveLength(1)
    expect(dao.accounts.get(1)).toEqual(before)
    // The secret is rewritten under the same id — replaced, not added beside.
    const calls = (storeSecret as unknown as { mock: { calls: [number, string][] } }).mock.calls
    expect(calls.map(([id]) => id)).toEqual([1, 1])
    expect(JSON.parse(calls[1][1]).accessToken).toBe('second')
  })

  it('restarts sync for that account, so syncing resumes without a further step', async () => {
    const { startSync, run } = wire(vi.fn(async () => outcome))
    await run()
    await run()
    expect(startSync).toHaveBeenCalledTimes(2)
    expect(startSync).toHaveBeenLastCalledWith(1)
  })
})
