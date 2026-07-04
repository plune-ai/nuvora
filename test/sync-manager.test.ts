import { describe, expect, it } from 'vitest'

import type { Dao } from '../src/main/db/dao'
import type { SecretStore } from '../src/main/accounts/secrets'
import { createSyncManager, type SyncManager, type SyncManagerDeps } from '../src/main/sync/manager'
import { SyncCancelledError, syncAccount } from '../src/main/sync/engine'

// The manager is pure scheduling glue: a queue, a per-account AbortController registry,
// and a concurrency gate. Both IO seams — opening the IMAP connection and running the
// sweep — are injected, so this exercises ordering / dedupe / cancel with no socket,
// Electron or DB engine. `syncAccount` itself is covered by sync-engine.test.ts.

interface Deferred {
  promise: Promise<void>
  resolve: () => void
  reject: (err: unknown) => void
}
function deferred(): Deferred {
  let resolve!: () => void
  let reject!: (err: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function harness(opts: { concurrency?: number } = {}): {
  manager: SyncManager
  calls: Array<{ accountId: number; signal?: AbortSignal }>
  ids: () => number[]
  complete: (id: number) => void
  flush: () => Promise<void>
} {
  const calls: Array<{ accountId: number; signal?: AbortSignal }> = []
  const gates = new Map<number, Deferred>()

  // A fake sweep: records the call (with its signal), then blocks on a per-account gate
  // the test resolves via `complete`. A cancel aborts the signal → we reject, mimicking
  // the real syncAccount throwing SyncCancelledError.
  const fakeSync = (async (_client, _dao, account, o) => {
    calls.push({ accountId: account.id, signal: o?.signal })
    const gate = deferred()
    gates.set(account.id, gate)
    o?.signal?.addEventListener('abort', () => gate.reject(new SyncCancelledError()))
    await gate.promise
  }) as typeof syncAccount

  const fakeClient = { logout: async (): Promise<void> => {}, close: (): void => {} }
  const manager = createSyncManager({
    dao: { accounts: { get: (id: number) => ({ id }) } } as unknown as Dao,
    store: {} as SecretStore,
    getWindow: () => null,
    openImap: (async () => fakeClient) as unknown as SyncManagerDeps['openImap'],
    syncAccount: fakeSync,
    concurrency: opts.concurrency
  })

  return {
    manager,
    calls,
    ids: (): number[] => calls.map((c) => c.accountId),
    complete: (id: number): void => gates.get(id)?.resolve(),
    // One macrotask drains the manager's pending microtask chain (open → run → pump).
    flush: (): Promise<void> => new Promise((r) => setTimeout(r, 0))
  }
}

describe('createSyncManager', () => {
  it('runs the sweep for a started account', async () => {
    const h = harness()
    h.manager.start(1)
    await h.flush()
    expect(h.ids()).toEqual([1])
    h.complete(1)
    await h.flush()
  })

  it('dedupes a start while the account is already active', async () => {
    const h = harness()
    h.manager.start(1)
    h.manager.start(1) // ignored — already queued/running
    await h.flush()
    expect(h.calls).toHaveLength(1)
    h.complete(1)
    await h.flush()
  })

  it('runs queued accounts one at a time at concurrency 1', async () => {
    const h = harness()
    h.manager.start(1)
    h.manager.start(2)
    await h.flush()
    expect(h.ids()).toEqual([1]) // 2 waits for the single slot

    h.complete(1)
    await h.flush()
    expect(h.ids()).toEqual([1, 2]) // slot freed → 2 runs
    h.complete(2)
    await h.flush()
  })

  it('respects a higher concurrency limit', async () => {
    const h = harness({ concurrency: 2 })
    h.manager.start(1)
    h.manager.start(2)
    h.manager.start(3)
    await h.flush()
    expect(h.ids()).toEqual([1, 2]) // two run at once, 3 queues

    h.complete(1)
    await h.flush()
    expect(h.ids()).toEqual([1, 2, 3])
    h.complete(2)
    h.complete(3)
    await h.flush()
  })

  it('cancel drops a still-queued account before it runs, and frees it to start again', async () => {
    const h = harness()
    h.manager.start(1)
    h.manager.start(2)
    await h.flush()

    expect(h.manager.cancel(2)).toBe(true) // queued → removed outright
    h.complete(1)
    await h.flush()
    expect(h.ids()).toEqual([1]) // 2 never ran

    h.manager.start(2) // controller was cleared → a fresh start works
    await h.flush()
    expect(h.ids()).toEqual([1, 2])
    h.complete(2)
    await h.flush()
  })

  it('cancel aborts the in-flight sweep via its AbortSignal', async () => {
    const h = harness()
    h.manager.start(1)
    await h.flush()
    const { signal } = h.calls[0]
    expect(signal?.aborted).toBe(false)

    expect(h.manager.cancel(1)).toBe(true)
    expect(signal?.aborted).toBe(true)
    await h.flush() // aborted sweep settles (SyncCancelledError swallowed), controller cleared

    h.manager.start(1) // the account can be re-synced after a cancel
    await h.flush()
    expect(h.calls).toHaveLength(2)
    h.complete(1)
    await h.flush()
  })

  it('cancel returns false for an unknown account', () => {
    const h = harness()
    expect(h.manager.cancel(42)).toBe(false)
  })
})
