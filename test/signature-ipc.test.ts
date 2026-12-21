import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema012 from '../src/main/db/migrations/012_signatures.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { registerSignatureHandlers } from '../src/main/mail/signature-ipc'
import { IpcChannel, type MailSignature, type MailSignatureInput } from '../src/shared/ipc'

// Signature CRUD (#39) over a real node:sqlite DAO with a fake ipcMain. The interesting part is
// the "at most one default per account" invariant, which spans two rows.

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

let raw: DatabaseSync
let dao: Dao
let ipcMain: ReturnType<typeof createFakeIpcMain>
let accountId: number
let otherId: number

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema012)
  dao = createDao(raw as unknown as Database)
  accountId = dao.accounts.create({ email: 'me@x.com', provider: 'imap', auth_type: 'password' })
  otherId = dao.accounts.create({ email: 'other@x.com', provider: 'imap', auth_type: 'password' })
  ipcMain = createFakeIpcMain()
  registerSignatureHandlers(ipcMain as never, { dao })
})

const input = (over: Partial<MailSignatureInput> = {}): MailSignatureInput => ({
  accountId,
  name: 'Work',
  bodyHtml: '<b>Ada</b>',
  bodyText: 'Ada',
  isDefault: false,
  ...over
})

const list = (): MailSignature[] =>
  ipcMain.handlers[IpcChannel.SignaturesList]({}, undefined) as MailSignature[]
const create = (signature: MailSignatureInput): MailSignature =>
  ipcMain.handlers[IpcChannel.SignaturesCreate]({}, { signature }) as MailSignature
const update = (id: number, patch: Partial<MailSignatureInput>): MailSignature | null =>
  ipcMain.handlers[IpcChannel.SignaturesUpdate]({}, { id, patch }) as MailSignature | null
const remove = (id: number): void => {
  ipcMain.handlers[IpcChannel.SignaturesDelete]({}, { id })
}

describe('signature:create', () => {
  it('stores both body forms and reads them back', () => {
    const created = create(input())

    expect(created).toMatchObject({
      accountId,
      name: 'Work',
      bodyHtml: '<b>Ada</b>',
      bodyText: 'Ada',
      isDefault: false
    })
    expect(list()).toEqual([created])
  })

  it('falls back to a placeholder name rather than storing a blank one', () => {
    expect(create(input({ name: '  ' })).name).toBe('Untitled signature')
  })

  it('applies the default flag through the invariant, not a raw insert', () => {
    const created = create(input({ isDefault: true }))
    expect(created.isDefault).toBe(true)
    expect(dao.signatures.getDefault(accountId)?.id).toBe(created.id)
  })
})

describe('the one-default-per-account invariant', () => {
  it('demotes the previous default when a new one is set', () => {
    const first = create(input({ name: 'first', isDefault: true }))
    const second = create(input({ name: 'second', isDefault: true }))

    const byId = new Map(list().map((s) => [s.id, s]))
    expect(byId.get(first.id)?.isDefault).toBe(false)
    expect(byId.get(second.id)?.isDefault).toBe(true)
  })

  it('keeps defaults independent per account', () => {
    const mine = create(input({ isDefault: true }))
    const theirs = create(input({ accountId: otherId, isDefault: true }))

    expect(dao.signatures.getDefault(accountId)?.id).toBe(mine.id)
    expect(dao.signatures.getDefault(otherId)?.id).toBe(theirs.id)
  })

  it('promotes on `isDefault: true` and demotes without promoting on false', () => {
    const a = create(input({ name: 'a' }))
    const b = create(input({ name: 'b', isDefault: true }))

    update(a.id, { isDefault: true })
    expect(dao.signatures.getDefault(accountId)?.id).toBe(a.id)

    // Clearing leaves the account with NO default — a deliberate "start messages blank" state.
    update(a.id, { isDefault: false })
    expect(dao.signatures.getDefault(accountId)).toBeUndefined()
    expect(list().find((s) => s.id === b.id)?.isDefault).toBe(false)
  })
})

describe('signature:update', () => {
  it('patches only the fields present', () => {
    const created = create(input())
    const patched = update(created.id, { name: 'Personal' })

    expect(patched?.name).toBe('Personal')
    expect(patched?.bodyText).toBe('Ada') // untouched
    expect(patched?.bodyHtml).toBe('<b>Ada</b>')
  })

  it('returns null for an unknown id', () => {
    expect(update(9999, { name: 'x' })).toBeNull()
  })
})

describe('signature:list', () => {
  it('spans accounts and puts each account’s default first', () => {
    create(input({ name: 'plain' }))
    const preferred = create(input({ name: 'preferred', isDefault: true }))
    create(input({ accountId: otherId, name: 'theirs' }))

    const all = list()
    expect(all).toHaveLength(3)
    expect(all[0].id).toBe(preferred.id) // default first within its account
    expect(all.filter((s) => s.accountId === otherId).map((s) => s.name)).toEqual(['theirs'])
  })
})

describe('signature:delete', () => {
  it('removes the signature', () => {
    const created = create(input())
    remove(created.id)
    expect(list()).toEqual([])
  })

  it('cascades away with its account', () => {
    create(input())
    dao.accounts.remove(accountId)
    expect(list()).toEqual([])
  })
})
