import { beforeEach, describe, expect, it, vi } from 'vitest'

import { registerSendHandlers, type SendFn } from '../src/main/mail/send-ipc'
import { IpcChannel, type PickedAttachment, type SendMessageResult } from '../src/shared/ipc'

// The compose/send handlers (#157) are thin pass-throughs over injected seams — the outbox send
// (#31), the attachment picker, and the draft save/delete (#159). Each seam is faked here so the
// handler wiring (channel → seam, args, verbatim result) is exercised with no SMTP socket, DAO or
// Electron dialog. The send behaviour itself (persist / deliver / classify) lives in outbox.test.ts.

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

let ipcMain: ReturnType<typeof createFakeIpcMain>
let sendFn: ReturnType<typeof vi.fn>
let pickAttachments: ReturnType<typeof vi.fn>
let saveDraftFn: ReturnType<typeof vi.fn>
let deleteDraftFn: ReturnType<typeof vi.fn>

beforeEach(() => {
  sendFn = vi.fn(async (): Promise<SendMessageResult> => ({
    ok: true,
    messageId: '<id@x>',
    accepted: ['to@x.com'],
    rejected: []
  }))
  pickAttachments = vi.fn(async (): Promise<PickedAttachment[]> => [])
  saveDraftFn = vi.fn(async () => ({ ok: true }))
  deleteDraftFn = vi.fn(async () => {})
  ipcMain = createFakeIpcMain()
  registerSendHandlers(ipcMain as never, {
    send: sendFn as unknown as SendFn,
    pickAttachments,
    saveDraft: saveDraftFn as never,
    deleteDraft: deleteDraftFn as never
  })
})

const message = { to: ['to@x.com'], subject: 'hi', text: 'body' }
const send = (accountId: number): Promise<SendMessageResult> =>
  ipcMain.handlers[IpcChannel.MailSend]({}, { accountId, message }) as Promise<SendMessageResult>

describe('mail:send', () => {
  it('delegates to the outbox send with the account id + message, returning its result verbatim', async () => {
    const result = await send(7)
    expect(sendFn).toHaveBeenCalledWith(7, message)
    expect(result).toEqual({ ok: true, messageId: '<id@x>', accepted: ['to@x.com'], rejected: [] })
  })

  it('passes a "queued" outbox result straight through (offline send)', async () => {
    sendFn.mockResolvedValueOnce({ ok: true, queued: true })
    expect(await send(7)).toEqual({ ok: true, queued: true })
  })

  it('passes a hard failure straight through as typed data (not a thrown IPC error)', async () => {
    sendFn.mockResolvedValueOnce({ ok: false, kind: 'auth', message: 'bad credentials' })
    expect(await send(7)).toEqual({ ok: false, kind: 'auth', message: 'bad credentials' })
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
    const draft = { to: ['to@x.com'], subject: 'wip', text: 'later' }
    const result = await ipcMain.handlers[IpcChannel.MailSaveDraft](
      {},
      { accountId: 3, message: draft }
    )

    expect(saveDraftFn).toHaveBeenCalledWith(3, draft)
    expect(result).toEqual({ ok: true })
  })

  it('passes an expected failure straight through as typed data (not a thrown IPC error)', async () => {
    saveDraftFn.mockResolvedValueOnce({ ok: false, message: 'No Drafts folder has synced yet.' })
    const result = await ipcMain.handlers[IpcChannel.MailSaveDraft](
      {},
      { accountId: 3, message: { to: ['to@x.com'], subject: 's', text: 'b' } }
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
