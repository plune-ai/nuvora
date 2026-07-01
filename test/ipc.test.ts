import { describe, it, expect, vi, beforeEach } from 'vitest'

// `ipc.ts` reaches for `app.getVersion()` at runtime; stub the whole `electron`
// module so the wiring can be exercised without a real Electron app.
const { getVersion } = vi.hoisted(() => ({ getVersion: vi.fn(() => '9.9.9') }))
vi.mock('electron', () => ({ app: { getVersion } }))

import { registerIpcHandlers, emitToWindow } from '../src/main/ipc'
import { IpcChannel } from '../src/shared/ipc'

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
