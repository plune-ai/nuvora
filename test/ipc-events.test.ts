import { describe, it, expect } from 'vitest'
import { IpcChannel, IpcEventChannels } from '../src/shared/ipc'

// The preload bridge only lets the renderer subscribe to channels in this list, so it
// must stay a clean subset of the channel registry. (That every list entry is a real
// event-map key is enforced at compile time by the `satisfies` clause on the array.)
describe('IpcEventChannels', () => {
  it('lists only real IpcChannel values, with no duplicates', () => {
    const known = new Set<string>(Object.values(IpcChannel))
    expect(IpcEventChannels.every((c) => known.has(c))).toBe(true)
    expect(new Set(IpcEventChannels).size).toBe(IpcEventChannels.length)
  })

  it('covers the push channels added for #89', () => {
    expect(IpcEventChannels).toContain(IpcChannel.MailNew)
    expect(IpcEventChannels).toContain(IpcChannel.MailFlags)
    expect(IpcEventChannels).toContain(IpcChannel.SyncProgress)
    expect(IpcEventChannels).toContain(IpcChannel.SyncConnection)
  })

  it('excludes request/response channels', () => {
    expect(IpcEventChannels).not.toContain(IpcChannel.GetInfo)
    expect(IpcEventChannels).not.toContain(IpcChannel.AccountAdd)
  })
})
