import { describe, it, expect, vi, beforeEach } from 'vitest'

// `ipc.ts` reaches for `app.getVersion()` at runtime; stub the whole `electron`
// module so the wiring can be exercised without a real Electron app.
const { getVersion } = vi.hoisted(() => ({ getVersion: vi.fn(() => '9.9.9') }))
vi.mock('electron', () => ({ app: { getVersion } }))

import { registerIpcHandlers, emitToWindow, handleIpc } from '../src/main/ipc'
import {
  IpcChannel,
  IpcErrorCode,
  parseIpcError,
  serializeIpcError,
  toIpcError
} from '../src/shared/ipc'

/** Minimal stand-in for `ipcMain` capturing `handle` registrations. */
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

beforeEach(() => {
  getVersion.mockClear()
})

describe('registerIpcHandlers', () => {
  it('registers app:getInfo as a request/response handler returning app facts', () => {
    const ipcMain = createFakeIpcMain()
    registerIpcHandlers(ipcMain as never)

    const handler = ipcMain.handlers[IpcChannel.GetInfo]
    expect(handler).toBeTypeOf('function')

    const info = handler({}) as { appVersion: string; electronVersion: string; platform: string }
    expect(info.appVersion).toBe('9.9.9')
    expect(info.platform).toBe(process.platform)
    // Under plain-node Vitest `process.versions.electron` is undefined → coalesced to ''.
    expect(typeof info.electronVersion).toBe('string')
  })
})

describe('emitToWindow', () => {
  it('sends a typed push payload over webContents.send', () => {
    const send = vi.fn()
    const fakeWindow = { webContents: { send } }
    emitToWindow(fakeWindow as never, IpcChannel.MailNew, { accountId: 'a1', count: 3 })
    expect(send).toHaveBeenCalledWith(IpcChannel.MailNew, { accountId: 'a1', count: 3 })
  })
})

describe('handleIpc', () => {
  it('returns a synchronous handler result without wrapping it in a promise', () => {
    const ipcMain = createFakeIpcMain()
    handleIpc(ipcMain as never, IpcChannel.GetInfo, () => ({
      appVersion: '1',
      electronVersion: '2',
      platform: 'test'
    }))
    const out = ipcMain.handlers[IpcChannel.GetInfo]({}, undefined)
    expect(out).toEqual({ appVersion: '1', electronVersion: '2', platform: 'test' })
  })

  it('normalizes a thrown handler error into a serialized IpcError envelope', () => {
    const ipcMain = createFakeIpcMain()
    handleIpc(ipcMain as never, IpcChannel.GetInfo, () => {
      throw new Error('kaboom')
    })
    let reason: unknown
    try {
      ipcMain.handlers[IpcChannel.GetInfo]({}, undefined)
    } catch (e) {
      reason = e
    }
    expect(parseIpcError(reason)).toEqual({
      code: IpcErrorCode.Internal,
      message: 'kaboom',
      details: { name: 'Error' }
    })
  })

  it('normalizes an async handler rejection into a serialized IpcError envelope', async () => {
    const ipcMain = createFakeIpcMain()
    handleIpc(ipcMain as never, IpcChannel.AccountAutoconfig, () =>
      Promise.reject(new Error('net down'))
    )
    const reason = await ipcMain.handlers[IpcChannel.AccountAutoconfig](
      {},
      { email: 'x@y.com' }
    ).then(
      () => undefined,
      (e: unknown) => e
    )
    expect(parseIpcError(reason)).toEqual({
      code: IpcErrorCode.Internal,
      message: 'net down',
      details: { name: 'Error' }
    })
  })
})

describe('IpcError codec', () => {
  it('round-trips an envelope through serialize → parse (details preserved)', () => {
    const err = { code: 'DUPLICATE', message: 'already exists', details: { email: 'a@b.c' } }
    expect(parseIpcError(serializeIpcError(err))).toEqual(err)
  })

  it('decodes the envelope even when Electron prefixes the reason message', () => {
    const err = { code: IpcErrorCode.Internal, message: 'boom' }
    const wire = serializeIpcError(err)
    // Electron rejects `invoke` with a prefixed message; the tag must still be found.
    const prefixed = new Error(`Error invoking remote method 'app:getInfo': ${wire.message}`)
    expect(parseIpcError(prefixed)).toEqual(err)
  })

  it('wraps a reason carrying no envelope as a generic internal error', () => {
    expect(parseIpcError(new Error('raw'))).toEqual({ code: IpcErrorCode.Internal, message: 'raw' })
    expect(parseIpcError('weird')).toEqual({ code: IpcErrorCode.Internal, message: 'weird' })
  })
})

describe('toIpcError', () => {
  it('passes an existing envelope through unchanged', () => {
    const e = { code: 'X', message: 'y' }
    expect(toIpcError(e)).toBe(e)
  })

  it('maps an Error to an internal envelope carrying its name', () => {
    expect(toIpcError(new TypeError('nope'))).toEqual({
      code: IpcErrorCode.Internal,
      message: 'nope',
      details: { name: 'TypeError' }
    })
  })

  it('stringifies a non-error throw', () => {
    expect(toIpcError(42)).toEqual({ code: IpcErrorCode.Internal, message: '42' })
  })
})

describe('IpcChannel registry', () => {
  it('exposes unique, non-empty string channel names', () => {
    // Typedness of each channel is enforced at compile time by `IpcChannelsAreTyped`
    // (fails `npm run typecheck`); here we just guard the registry against typos/dupes.
    const values = Object.values(IpcChannel)
    expect(values.every((v) => typeof v === 'string' && v.length > 0)).toBe(true)
    expect(new Set(values).size).toBe(values.length)
  })
})
