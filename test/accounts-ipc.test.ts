import { describe, it, expect, vi, beforeEach } from 'vitest'

// `accounts/ipc.ts` → `secrets.ts` imports electron's `safeStorage`; stub it so the
// wiring can be exercised without a real Electron app (matches ipc.test.ts).
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s)
  }
}))

import { registerAccountHandlers } from '../src/main/accounts/ipc'
import {
  IpcChannel,
  type AutoconfigResult,
  type ConnectionTestResult,
  type ManualAccountInput
} from '../src/shared/ipc'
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
