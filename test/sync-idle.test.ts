import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'

import type { ExistsEvent, ExpungeEvent } from 'imapflow'
import { watchFolder, type WatchActivity, type WatchClient } from '../src/main/sync/idle'

// watchFolder is pure event plumbing over a structural IMAP client (ImapFlow satisfies it):
// open a folder, translate 'exists'/'expunge' pushes into onActivity, stop on abort/'close',
// detach every listener on the way out. A node:events emitter stands in for the connection —
// no socket, no imapflow. The real IDLE is imapflow's; here we just drive the events it emits.

class FakeIdleClient extends EventEmitter {
  opened: Array<{ path: string; readOnly: boolean }> = []
  // Only the subset watchFolder touches (it never closes — the manager owns the connection);
  // the MailboxView shape is irrelevant since the result is unused.
  async mailboxOpen(path: string, opts: { readOnly: boolean }): Promise<void> {
    this.opened.push({ path, readOnly: opts.readOnly })
  }
}

// One macrotask lets watchFolder's `await mailboxOpen` settle so its listeners are attached.
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

function start(
  client: FakeIdleClient,
  opts: { folder?: string; signal?: AbortSignal } = {}
): { activity: WatchActivity[]; done: Promise<void> } {
  const activity: WatchActivity[] = []
  const done = watchFolder(client as unknown as WatchClient, {
    ...opts,
    onActivity: (a) => activity.push(a)
  })
  return { activity, done }
}

describe('watchFolder', () => {
  it('opens INBOX read-only by default and fires onActivity on new mail (exists rise)', async () => {
    const client = new FakeIdleClient()
    const ac = new AbortController()
    const { activity } = start(client, { signal: ac.signal })
    await tick()

    expect(client.opened).toEqual([{ path: 'INBOX', readOnly: true }])

    client.emit('exists', { path: 'INBOX', count: 5, prevCount: 4 } satisfies ExistsEvent)
    expect(activity).toEqual([{ path: 'INBOX', reason: 'exists' }])
    ac.abort()
  })

  it('honours a custom folder', async () => {
    const client = new FakeIdleClient()
    const ac = new AbortController()
    start(client, { folder: 'Archive', signal: ac.signal })
    await tick()
    expect(client.opened).toEqual([{ path: 'Archive', readOnly: true }])
    ac.abort()
  })

  it('ignores an exists event that is not a rise (a shrink is an expunge, reported separately)', async () => {
    const client = new FakeIdleClient()
    const ac = new AbortController()
    const { activity } = start(client, { signal: ac.signal })
    await tick()

    client.emit('exists', { path: 'INBOX', count: 4, prevCount: 5 } satisfies ExistsEvent) // shrink
    client.emit('exists', { path: 'INBOX', count: 5, prevCount: 5 } satisfies ExistsEvent) // unchanged
    expect(activity).toEqual([])
    ac.abort()
  })

  it('fires onActivity on an expunge', async () => {
    const client = new FakeIdleClient()
    const ac = new AbortController()
    const { activity } = start(client, { signal: ac.signal })
    await tick()

    client.emit('expunge', { path: 'INBOX', uid: 7, vanished: true } satisfies ExpungeEvent)
    expect(activity).toEqual([{ path: 'INBOX', reason: 'expunge' }])
    ac.abort()
  })

  it('stops on abort and detaches every listener (a later push is ignored)', async () => {
    const client = new FakeIdleClient()
    const ac = new AbortController()
    const { activity, done } = start(client, { signal: ac.signal })
    await tick()

    client.emit('exists', { path: 'INBOX', count: 2, prevCount: 1 } satisfies ExistsEvent)
    ac.abort()
    await done // resolves — the watch ended

    // Detached: the connection is reused by the manager, so no listener may linger.
    expect(client.listenerCount('exists')).toBe(0)
    expect(client.listenerCount('expunge')).toBe(0)
    expect(client.listenerCount('close')).toBe(0)
    client.emit('exists', { path: 'INBOX', count: 3, prevCount: 2 } satisfies ExistsEvent)
    expect(activity).toHaveLength(1) // no further onActivity after the watch ended
  })

  it('stops when the connection closes (dropped socket; reconnect is #86)', async () => {
    const client = new FakeIdleClient()
    const { done } = start(client) // no signal — only 'close' can end it
    await tick()

    client.emit('close')
    await expect(done).resolves.toBeUndefined()
    expect(client.listenerCount('exists')).toBe(0)
  })

  it('returns immediately without opening when the signal is already aborted', async () => {
    const client = new FakeIdleClient()
    const ac = new AbortController()
    ac.abort()
    await watchFolder(client as unknown as WatchClient, {
      signal: ac.signal,
      onActivity: () => {
        throw new Error('should not fire')
      }
    })
    expect(client.opened).toEqual([]) // never selected a mailbox
  })
})
