import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { registerMessageHandlers, type SaveAttachment } from '../src/main/mail/message'
import {
  IpcChannel,
  type DownloadResult,
  type MessageBody,
  type ReplyContext
} from '../src/shared/ipc'

// The reading-pane message handlers touch two injected IO seams — the sync manager's on-open
// `fetchBody` and the save-dialog `saveAttachment`. Both are faked here so the handler logic
// (best-effort fetch, wire mapping, the "materialize before save" path) exercises against the
// real node:sqlite DAO with no IMAP socket or Electron dialog. `ensureBody`/`fetchBody` proper
// are covered by sync-bodies.test.ts and sync-manager.test.ts.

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
let fetchBody: ReturnType<typeof vi.fn>
let fetchReplyContext: ReturnType<typeof vi.fn>
let setFlags: ReturnType<typeof vi.fn>
let move: ReturnType<typeof vi.fn>
let moveToFolder: ReturnType<typeof vi.fn>
let saveAttachment: ReturnType<typeof vi.fn>
let accountId: number
let folderId: number

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  dao = createDao(raw as unknown as Database)
  accountId = dao.accounts.create({ email: 'a@x.com', provider: 'imap', auth_type: 'password' })
  folderId = dao.folders.create({ account_id: accountId, name: 'INBOX' })

  // vi.fn records the real call args regardless of the (unused) impl params, so the assertions
  // below can still check what fetchBody / saveAttachment were called with.
  fetchBody = vi.fn(async () => {})
  fetchReplyContext = vi.fn(async (): Promise<ReplyContext | null> => null)
  setFlags = vi.fn()
  move = vi.fn()
  moveToFolder = vi.fn()
  saveAttachment = vi.fn(async (): Promise<DownloadResult> => ({ saved: true, path: '/chosen' }))
  ipcMain = createFakeIpcMain()
  registerMessageHandlers(ipcMain as never, {
    dao,
    fetchBody: fetchBody as unknown as (id: number) => Promise<void>,
    fetchReplyContext: fetchReplyContext as unknown as (id: number) => Promise<ReplyContext | null>,
    setFlags,
    move,
    moveToFolder,
    saveAttachment: saveAttachment as unknown as SaveAttachment
  })
})

const getBody = (messageId: number): Promise<MessageBody> =>
  ipcMain.handlers[IpcChannel.MailMessageBody]({}, { messageId }) as Promise<MessageBody>
const getReplyContext = (messageId: number): Promise<ReplyContext | null> =>
  ipcMain.handlers[IpcChannel.MailReplyContext]({}, { messageId }) as Promise<ReplyContext | null>
const download = (attachmentId: number): Promise<DownloadResult> =>
  ipcMain.handlers[IpcChannel.MailDownloadAttachment](
    {},
    { attachmentId }
  ) as Promise<DownloadResult>
const setFlagsIpc = (messageId: number, changes: unknown): unknown =>
  ipcMain.handlers[IpcChannel.MailSetFlags]({}, { messageId, changes })
const moveIpc = (messageId: number, target: unknown): unknown =>
  ipcMain.handlers[IpcChannel.MailMove]({}, { messageId, target })
const moveToFolderIpc = (messageId: number, folderId: number): unknown =>
  ipcMain.handlers[IpcChannel.MailMoveToFolder]({}, { messageId, folderId })

describe('mail:messageBody', () => {
  it('triggers the on-open fetch, then returns the cached body + attachments in wire shape', async () => {
    const id = dao.messages.create({
      account_id: accountId,
      folder_id: folderId,
      uid: 5,
      body_html: '<p>hi</p>',
      body_text: 'hi',
      body_fetched: 1
    })
    dao.attachments.create({
      message_id: id,
      filename: 'report.pdf',
      mime_type: 'application/pdf',
      size: 5000
    })

    const body = await getBody(id)
    expect(fetchBody).toHaveBeenCalledWith(id) // best-effort live fetch on open (#80 trigger)
    expect(body).toMatchObject({
      id,
      bodyHtml: '<p>hi</p>',
      bodyText: 'hi',
      fetched: true
    })
    expect(body.attachments).toEqual([
      { id: expect.any(Number), filename: 'report.pdf', mimeType: 'application/pdf', size: 5000 }
    ])
  })

  it('reports fetched:false while the body is still uncached', async () => {
    const id = dao.messages.create({ account_id: accountId, folder_id: folderId, uid: 5 })
    expect((await getBody(id)).fetched).toBe(false)
  })

  it('swallows a fetch failure (offline/auth) and still returns whatever is on hand', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchBody.mockRejectedValueOnce(new Error('offline'))
    const id = dao.messages.create({
      account_id: accountId,
      folder_id: folderId,
      body_text: 'cached',
      body_fetched: 1
    })

    const body = await getBody(id) // resolves — the failure is logged, not thrown
    expect(body.bodyText).toBe('cached')
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })

  it('returns an empty body for an unknown message', async () => {
    const body = await getBody(999)
    expect(body).toEqual({
      id: 999,
      bodyHtml: null,
      bodyText: null,
      fetched: false,
      attachments: []
    })
  })

  it('marks an unread message read on open (#32), delegating to setFlags', async () => {
    const id = dao.messages.create({ account_id: accountId, folder_id: folderId, uid: 5, seen: 0 })
    await getBody(id)
    expect(setFlags).toHaveBeenCalledWith(id, { seen: true })
  })

  it('does not re-mark an already-read message', async () => {
    const id = dao.messages.create({ account_id: accountId, folder_id: folderId, uid: 5, seen: 1 })
    await getBody(id)
    expect(setFlags).not.toHaveBeenCalled()
  })
})

describe('mail:setFlags', () => {
  it('delegates the change to the injected flag service verbatim (#32)', () => {
    setFlagsIpc(42, { seen: true, flagged: false })
    expect(setFlags).toHaveBeenCalledWith(42, { seen: true, flagged: false })
  })
})

describe('mail:move', () => {
  it('delegates the delete/archive target to the injected move service verbatim (#32)', () => {
    moveIpc(42, 'trash')
    expect(move).toHaveBeenCalledWith(42, 'trash')
  })
})

describe('mail:moveToFolder', () => {
  it('delegates the target folder id to the injected moveToFolder service verbatim (#32.3)', () => {
    moveToFolderIpc(42, 7)
    expect(moveToFolder).toHaveBeenCalledWith(42, 7)
  })
})

describe('mail:replyContext', () => {
  const ctx: ReplyContext = {
    accountId: 1,
    accountEmail: 'a@x.com',
    from: [{ name: 'Sender', address: 's@x.com' }],
    replyTo: [],
    to: [{ name: null, address: 'a@x.com' }],
    cc: [],
    subject: 'Hi',
    date: 1_700_000_000_000,
    messageId: '<m1@x>',
    references: null,
    bodyText: 'body'
  }

  it('delegates to the injected fetchReplyContext (the manager does the dofetch + fallback)', async () => {
    fetchReplyContext.mockResolvedValueOnce(ctx)
    expect(await getReplyContext(42)).toEqual(ctx)
    expect(fetchReplyContext).toHaveBeenCalledWith(42)
  })

  it('passes through a null context (message gone) unchanged', async () => {
    expect(await getReplyContext(999)).toBeNull()
  })
})

describe('mail:downloadAttachment', () => {
  it('saves an already-downloaded attachment without re-fetching the body', async () => {
    const id = dao.messages.create({ account_id: accountId, folder_id: folderId, uid: 5 })
    const attId = dao.attachments.create({
      message_id: id,
      filename: 'report.pdf',
      storage_path: '/store/1/2'
    })

    const result = await download(attId)
    expect(fetchBody).not.toHaveBeenCalled() // bytes already on disk
    expect(saveAttachment).toHaveBeenCalledWith('report.pdf', '/store/1/2')
    expect(result).toEqual({ saved: true, path: '/chosen' })
  })

  it('materializes the body first when the attachment was never downloaded, then saves', async () => {
    const id = dao.messages.create({ account_id: accountId, folder_id: folderId, uid: 5 })
    const attId = dao.attachments.create({ message_id: id, filename: 'late.bin' }) // storage_path NULL
    // The fetch is what writes the bytes and links storage_path (#80) — simulate that side effect.
    fetchBody.mockImplementationOnce(async () => {
      dao.attachments.update(attId, { storage_path: '/store/fetched' })
    })

    const result = await download(attId)
    expect(fetchBody).toHaveBeenCalledWith(id)
    expect(saveAttachment).toHaveBeenCalledWith('late.bin', '/store/fetched')
    expect(result.saved).toBe(true)
  })

  it('falls back to the "attachment" name when the row has no filename', async () => {
    const id = dao.messages.create({ account_id: accountId, folder_id: folderId, uid: 5 })
    const attId = dao.attachments.create({ message_id: id, storage_path: '/store/anon' })
    await download(attId)
    expect(saveAttachment).toHaveBeenCalledWith('attachment', '/store/anon')
  })

  it('returns saved:false for an unknown attachment, without fetching or saving', async () => {
    const result = await download(999)
    expect(result).toEqual({ saved: false })
    expect(fetchBody).not.toHaveBeenCalled()
    expect(saveAttachment).not.toHaveBeenCalled()
  })

  it('returns saved:false when the body could not be materialized (still no bytes)', async () => {
    const id = dao.messages.create({ account_id: accountId, folder_id: folderId, uid: 5 })
    const attId = dao.attachments.create({ message_id: id, filename: 'gone.bin' }) // stays NULL

    const result = await download(attId)
    expect(fetchBody).toHaveBeenCalledWith(id) // it tried
    expect(saveAttachment).not.toHaveBeenCalled() // but there was nothing to copy
    expect(result).toEqual({ saved: false })
  })
})
