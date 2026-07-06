import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { registerSendHandlers, type SendFn } from '../src/main/mail/send-ipc'
import { SendError } from '../src/main/mail/send'
import type { SecretStore } from '../src/main/accounts/secrets'
import { IpcChannel, type PickedAttachment, type SendMessageResult } from '../src/shared/ipc'

// The compose/send handlers (#157) sit over two injected seams — the SMTP transport (#156) and the
// attachment picker — both faked here so the resolve-account / map-result / classify-error logic is
// exercised against the real node:sqlite DAO with no SMTP socket or Electron dialog. The transport
// itself (auth, envelope, error classification) is covered by mail-send.test.ts.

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

const store: SecretStore = { get: () => 'secret', set: () => {}, remove: () => {} }

let raw: DatabaseSync
let dao: Dao
let ipcMain: ReturnType<typeof createFakeIpcMain>
let sendMessage: ReturnType<typeof vi.fn>
let pickAttachments: ReturnType<typeof vi.fn>
let saveDraftFn: ReturnType<typeof vi.fn>
let deleteDraftFn: ReturnType<typeof vi.fn>
let accountId: number

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  dao = createDao(raw as unknown as Database)
  accountId = dao.accounts.create({ email: 'me@x.com', provider: 'imap', auth_type: 'password' })

  sendMessage = vi.fn(async () => ({ messageId: '<id@x>', accepted: ['to@x.com'], rejected: [] }))
  pickAttachments = vi.fn(async (): Promise<PickedAttachment[]> => [])
  saveDraftFn = vi.fn(async () => ({ ok: true }))
  deleteDraftFn = vi.fn(async () => {})
  ipcMain = createFakeIpcMain()
  registerSendHandlers(ipcMain as never, {
    dao,
    store,
    sendMessage: sendMessage as unknown as SendFn,
    pickAttachments,
    saveDraft: saveDraftFn as never,
    deleteDraft: deleteDraftFn as never
  })
})

const send = (accId: number): Promise<SendMessageResult> =>
  ipcMain.handlers[IpcChannel.MailSend](
    {},
    { accountId: accId, message: { to: ['to@x.com'], subject: 'hi', text: 'body' } }
  ) as Promise<SendMessageResult>

describe('mail:send', () => {
  it('resolves the account, sends, and returns the messageId + accepted/rejected', async () => {
    const result = await send(accountId)
    // `from` is the account's own identity: the handler hands sendMessage the loaded account row.
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: accountId, email: 'me@x.com' }),
      store,
      { to: ['to@x.com'], subject: 'hi', text: 'body' }
    )
    expect(result).toEqual({
      ok: true,
      messageId: '<id@x>',
      accepted: ['to@x.com'],
      rejected: []
    })
  })

  it('returns a permanent failure for an unknown account, without sending', async () => {
    const result = await send(999)
    expect(sendMessage).not.toHaveBeenCalled()
    expect(result).toEqual({ ok: false, kind: 'permanent', message: 'Unknown account 999' })
  })

  it('maps a SendError to its typed kind so the UI can steer re-auth vs retry', async () => {
    sendMessage.mockRejectedValueOnce(new SendError('auth', 'bad credentials'))
    expect(await send(accountId)).toEqual({
      ok: false,
      kind: 'auth',
      message: 'bad credentials'
    })
  })

  it('classifies an unexpected (non-transport) throw as permanent', async () => {
    sendMessage.mockRejectedValueOnce(new Error('kaboom'))
    expect(await send(accountId)).toEqual({ ok: false, kind: 'permanent', message: 'kaboom' })
  })
})

describe('mail:pickAttachments', () => {
  it('delegates to the injected picker', async () => {
    const picked: PickedAttachment[] = [{ path: '/tmp/a.pdf', filename: 'a.pdf', size: 12 }]
    pickAttachments.mockResolvedValueOnce(picked)
    const result = await ipcMain.handlers[IpcChannel.MailPickAttachments]({}, undefined)
    expect(result).toEqual(picked)
  })
})

describe('mail:saveDraft (#159)', () => {
  it('delegates to the injected saveDraft with the account + message, returning its result', async () => {
    const message = { to: ['to@x.com'], subject: 'wip', text: 'later' }
    const result = await ipcMain.handlers[IpcChannel.MailSaveDraft]({}, { accountId, message })

    // Pure delegation — unlike mail:send, the manager's saveDraft resolves the account itself.
    expect(saveDraftFn).toHaveBeenCalledWith(accountId, message)
    expect(result).toEqual({ ok: true })
  })

  it('passes an expected failure straight through as typed data (not a thrown IPC error)', async () => {
    saveDraftFn.mockResolvedValueOnce({ ok: false, message: 'No Drafts folder has synced yet.' })
    const result = await ipcMain.handlers[IpcChannel.MailSaveDraft](
      {},
      { accountId, message: { to: ['to@x.com'], subject: 's', text: 'b' } }
    )
    expect(result).toEqual({ ok: false, message: 'No Drafts folder has synced yet.' })
  })
})

describe('mail:deleteDraft (#159)', () => {
  it('delegates to the injected deleteDraft with the message id', async () => {
    await ipcMain.handlers[IpcChannel.MailDeleteDraft]({}, { messageId: 42 })
    expect(deleteDraftFn).toHaveBeenCalledWith(42)
  })
})
