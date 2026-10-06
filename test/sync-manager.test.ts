import { describe, expect, it, vi } from 'vitest'

import type { BrowserWindow } from 'electron'
import { IpcChannel, type ConnectionStateEvent } from '../src/shared/ipc'
import type { Dao } from '../src/main/db/dao'
import type { SecretStore } from '../src/main/accounts/secrets'
import { createSyncManager, type SyncManager, type SyncManagerDeps } from '../src/main/sync/manager'
import { SyncCancelledError, syncAccount } from '../src/main/sync/engine'
import type { WatchActivity } from '../src/main/sync/idle'
import type { MessageEnvelope } from '../src/main/sync/reply-context'
import type { Folder, Message } from '../src/main/db/models'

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

function harness(
  opts: {
    concurrency?: number
    /** Number of leading openImap calls that throw before one succeeds (#86 reconnect). */
    failOpens?: number
    /** Number of leading watchFolder calls that resolve at once (simulating a dropped socket). */
    closeFirst?: number
    /** When true the fake backoff `sleep` blocks until abort (to test unwatch mid-backoff). */
    blockingSleep?: boolean
    /** Per-account connection cap forwarded to the manager (#86). */
    maxConnectionsPerAccount?: number
    /** When true the fake `ensureBody` rejects — to test fetchBody's cleanup on failure (#29). */
    failBodyFetch?: boolean
    /** The ENVELOPE the fake `fetchOne` returns for the reply-context dofetch (#158). */
    replyEnvelope?: MessageEnvelope
    /** When true the fake `fetchOne` rejects — to test fetchReplyContext's degraded fallback (#158). */
    failReplyFetch?: boolean
    /** When true the fake `append` rejects — to test saveDraft's error result (#159). */
    failAppend?: boolean
    /** When true the fake `messageDelete` rejects — to test deleteDraft keeping the row (#159). */
    failDelete?: boolean
    /** When true the fake flag STORE rejects — to test applyFlags throwing so the outbox retries (#32). */
    failFlagStore?: boolean
    /** When true the fake `messageMove` rejects — to test applyMove throwing so the outbox retries (#32). */
    failMove?: boolean
    /** When true the fake source `fetchOne` returns false — the cross-account move's source is gone (#32.3). */
    failCrossFetch?: boolean
  } = {}
): {
  manager: SyncManager
  calls: Array<{ accountId: number; signal?: AbortSignal }>
  ids: () => number[]
  complete: (id: number) => void
  flush: () => Promise<void>
  watchCalls: Array<{ signal?: AbortSignal; onActivity: (a: WatchActivity) => void }>
  triggerActivity: (index?: number) => void
  logouts: () => number
  opens: () => number
  sleeps: () => number[]
  conn: () => Array<ConnectionStateEvent['state']>
  seedMessage: (m: Partial<Message>) => void
  seedFolder: (f: Partial<Folder>) => void
  seedDraftsFolder: (accountId: number, f: Partial<Folder>) => void
  bodyFetches: () => Array<{ id: number }>
  replyFetches: () => Array<{ uid: number }>
  mailboxOpens: () => Array<{ path: string; readOnly?: boolean }>
  mailboxCloses: () => number
  appends: () => Array<{ path: string; flags: string[]; size: number }>
  messageDeletes: () => Array<{ range: string; uid: boolean }>
  flagStores: () => Array<{ op: 'add' | 'remove'; range: string; flags: string[]; uid: boolean }>
  labelStores: () => Array<{ op: 'add' | 'remove'; range: string; flags: string[]; uid: boolean }>
  moves: () => Array<{ range: string; destination: string; uid: boolean }>
  sourceFetches: () => Array<{ uid: number }>
  removed: () => number[]
} {
  const calls: Array<{ accountId: number; signal?: AbortSignal }> = []
  const gates = new Map<number, Deferred>()

  // Seeded rows for the on-open body fetch (#29): fetchBody reads message + folder (account
  // falls back to `{ id }`, like the sweep tests). Empty by default — the other tests never
  // touch these getters, so the existing behaviour is unchanged.
  const messageRows = new Map<number, Partial<Message>>()
  const folderRows = new Map<number, Partial<Folder>>()
  // Drafts DAO seams for #159: getByRole('drafts') per account, and the local-row delete the
  // draft ops record. Empty by default so the pre-existing tests are unaffected.
  const draftsFolders = new Map<number, Partial<Folder>>()
  const removedMessages: number[] = []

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

  // A fake IDLE watch: records the call, then (after the first `closeFirst` calls resolve at once,
  // mimicking a dropped socket) blocks until its signal aborts. `triggerActivity` simulates a push.
  let watches = 0
  const watchCalls: Array<{ signal?: AbortSignal; onActivity: (a: WatchActivity) => void }> = []
  const fakeWatch = (async (_client, o) => {
    watches += 1
    watchCalls.push({ signal: o.signal, onActivity: o.onActivity })
    if (watches <= (opts.closeFirst ?? 0)) return // unexpected 'close' → manager reconnects
    await new Promise<void>((resolve) => o.signal?.addEventListener('abort', () => resolve()))
  }) as SyncManagerDeps['watchFolder']

  // A fake backoff: records each requested delay; resolves at once unless `blockingSleep`, in
  // which case it waits for the abort so a test can unwatch while the loop is mid-backoff.
  const sleeps: number[] = []
  const fakeSleep = async (ms: number, signal: AbortSignal): Promise<void> => {
    sleeps.push(ms)
    if (opts.blockingSleep) {
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve()
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
    }
  }

  let opens = 0
  let logouts = 0
  // The on-open body fetch (#29) selects the message's folder read-only, then closes it.
  const mailboxOpens: Array<{ path: string; readOnly?: boolean }> = []
  let mailboxCloses = 0
  // The reply-context dofetch (#158) runs a single ENVELOPE fetchOne by UID over the same client.
  const replyFetches: Array<{ uid: number }> = []
  // Draft ops (#159): APPEND to a mailbox, and a UID messageDelete (expunge) for a delete.
  const appends: Array<{ path: string; flags: string[]; size: number }> = []
  const messageDeletes: Array<{ range: string; uid: boolean }> = []
  // Flag STOREs (#32): applyFlags opens the folder rw and adds/removes flags by UID.
  const flagStores: Array<{ op: 'add' | 'remove'; range: string; flags: string[]; uid: boolean }> =
    []
  // Label STOREs (#35): applyLabels drives the SAME messageFlags* methods but with `useLabels`, so
  // imapflow STOREs X-GM-LABELS. Branch on that option so a label store lands here, not in flagStores.
  const labelStores: Array<{ op: 'add' | 'remove'; range: string; flags: string[]; uid: boolean }> =
    []
  // Moves (#32): applyMove opens the source folder rw and MOVEs a UID to the destination.
  const moves: Array<{ range: string; destination: string; uid: boolean }> = []
  // Cross-account moves (#32.3): the source's full-RFC822 fetchOne (query.source), before the APPEND.
  const sourceFetches: Array<{ uid: number }> = []
  const fakeClient = {
    logout: async (): Promise<void> => {
      logouts += 1
    },
    close: (): void => {},
    mailboxOpen: async (path: string, o?: { readOnly?: boolean }): Promise<unknown> => {
      mailboxOpens.push({ path, readOnly: o?.readOnly })
      return {}
    },
    mailboxClose: async (): Promise<void> => {
      mailboxCloses += 1
    },
    fetchOne: async (uid: number, query?: { source?: true }): Promise<unknown> => {
      // Cross-account move (#32.3) asks for the full RFC822 (query.source); the reply dofetch (#158)
      // asks for the ENVELOPE. Same client method, two shapes — branch on what was requested.
      if (query?.source) {
        sourceFetches.push({ uid })
        if (opts.failCrossFetch) return false // the source message is gone
        return { source: Buffer.from(`raw-${uid}`) }
      }
      replyFetches.push({ uid })
      if (opts.failReplyFetch) throw new Error('envelope fetch failure')
      return { envelope: opts.replyEnvelope }
    },
    append: async (path: string, content: Buffer, flags: string[]): Promise<unknown> => {
      if (opts.failAppend) throw new Error('append failure')
      appends.push({ path, flags, size: content.length })
      return {}
    },
    messageDelete: async (range: string, o: { uid: boolean }): Promise<unknown> => {
      if (opts.failDelete) throw new Error('expunge failure')
      messageDeletes.push({ range, uid: o.uid })
      return {}
    },
    messageFlagsAdd: async (
      range: string,
      flags: string[],
      o: { uid: boolean; useLabels?: boolean }
    ): Promise<unknown> => {
      if (opts.failFlagStore) throw new Error('store failure')
      ;(o.useLabels ? labelStores : flagStores).push({ op: 'add', range, flags, uid: o.uid })
      return {}
    },
    messageFlagsRemove: async (
      range: string,
      flags: string[],
      o: { uid: boolean; useLabels?: boolean }
    ): Promise<unknown> => {
      if (opts.failFlagStore) throw new Error('store failure')
      ;(o.useLabels ? labelStores : flagStores).push({ op: 'remove', range, flags, uid: o.uid })
      return {}
    },
    messageMove: async (
      range: string,
      destination: string,
      o: { uid: boolean }
    ): Promise<unknown> => {
      if (opts.failMove) throw new Error('move failure')
      moves.push({ range, destination, uid: o.uid })
      return {}
    }
  }
  const openImapFake = (async () => {
    opens += 1
    if (opens <= (opts.failOpens ?? 0)) throw new Error(`connect failure #${opens}`)
    return fakeClient
  }) as unknown as SyncManagerDeps['openImap']

  // Fake body fetch (#29): records the target and (optionally) fails, so fetchBody's own
  // orchestration — permit, folder select, cleanup — is what's under test here, not ensureBody
  // (that's sync-bodies.test.ts). Matches the injected-seam style of fakeSync / fakeWatch.
  const bodyFetches: Array<{ id: number }> = []
  const fakeEnsureBody = (async (_client, _dao, _store, target) => {
    bodyFetches.push({ id: target.id })
    if (opts.failBodyFetch) throw new Error('body fetch failure')
    return true
  }) as SyncManagerDeps['ensureBody']

  // Capture pushed events so tests can assert the global sync-state rollup (#86).
  const emitted: Array<{ channel: string; payload: unknown }> = []
  const fakeWindow = {
    webContents: {
      send: (channel: string, payload: unknown): void => void emitted.push({ channel, payload })
    }
  } as unknown as BrowserWindow

  const manager = createSyncManager({
    dao: {
      accounts: { get: (id: number) => ({ id }) },
      messages: {
        get: (id: number) => messageRows.get(id),
        remove: (id: number): boolean => {
          removedMessages.push(id)
          return messageRows.delete(id)
        }
      },
      folders: {
        get: (id: number) => folderRows.get(id),
        getByRole: (accountId: number, role: string) =>
          role === 'drafts' ? draftsFolders.get(accountId) : undefined
      }
    } as unknown as Dao,
    store: {} as SecretStore,
    attachmentStore: { save: () => '/store/x' } as unknown as SyncManagerDeps['attachmentStore'],
    getWindow: () => fakeWindow,
    openImap: openImapFake,
    syncAccount: fakeSync,
    watchFolder: fakeWatch,
    ensureBody: fakeEnsureBody,
    sleep: fakeSleep,
    concurrency: opts.concurrency,
    maxConnectionsPerAccount: opts.maxConnectionsPerAccount
  })

  return {
    manager,
    calls,
    ids: (): number[] => calls.map((c) => c.accountId),
    complete: (id: number): void => gates.get(id)?.resolve(),
    // One macrotask drains the manager's pending microtask chain (open → run → pump).
    flush: (): Promise<void> => new Promise((r) => setTimeout(r, 0)),
    watchCalls,
    triggerActivity: (index = 0): void =>
      watchCalls[index]?.onActivity({ path: 'INBOX', reason: 'exists' }),
    logouts: (): number => logouts,
    opens: (): number => opens,
    sleeps: (): number[] => sleeps,
    // The sequence of global sync-states pushed over sync:connection (#86), in emit order.
    conn: (): Array<ConnectionStateEvent['state']> =>
      emitted
        .filter((e) => e.channel === IpcChannel.SyncConnection)
        .map((e) => (e.payload as ConnectionStateEvent).state),
    seedMessage: (m: Partial<Message>): void => void messageRows.set(m.id as number, m),
    seedFolder: (f: Partial<Folder>): void => void folderRows.set(f.id as number, f),
    seedDraftsFolder: (accountId: number, f: Partial<Folder>): void =>
      void draftsFolders.set(accountId, f),
    bodyFetches: (): Array<{ id: number }> => bodyFetches,
    replyFetches: (): Array<{ uid: number }> => replyFetches,
    mailboxOpens: (): Array<{ path: string; readOnly?: boolean }> => mailboxOpens,
    mailboxCloses: (): number => mailboxCloses,
    appends: (): Array<{ path: string; flags: string[]; size: number }> => appends,
    messageDeletes: (): Array<{ range: string; uid: boolean }> => messageDeletes,
    flagStores: (): Array<{ op: 'add' | 'remove'; range: string; flags: string[]; uid: boolean }> =>
      flagStores,
    labelStores: (): Array<{
      op: 'add' | 'remove'
      range: string
      flags: string[]
      uid: boolean
    }> => labelStores,
    moves: (): Array<{ range: string; destination: string; uid: boolean }> => moves,
    sourceFetches: (): Array<{ uid: number }> => sourceFetches,
    removed: (): number[] => removedMessages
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

describe('createSyncManager — live push (#85)', () => {
  it('watch opens a dedicated IDLE connection; unwatch aborts it and logs out', async () => {
    const h = harness()
    h.manager.watch(1)
    await h.flush()
    expect(h.watchCalls).toHaveLength(1)
    expect(h.watchCalls[0].signal?.aborted).toBe(false)

    expect(h.manager.unwatch(1)).toBe(true)
    expect(h.watchCalls[0].signal?.aborted).toBe(true) // abort ends the watch
    await h.flush() // the runner's finally logs the connection out
    expect(h.logouts()).toBe(1)
  })

  it('dedupes a watch while the account is already watched', async () => {
    const h = harness()
    h.manager.watch(1)
    h.manager.watch(1) // ignored — already watching
    await h.flush()
    expect(h.watchCalls).toHaveLength(1)
    h.manager.unwatch(1)
    await h.flush()
  })

  it('a server push triggers an incremental sync for the account', async () => {
    const h = harness()
    h.manager.watch(1)
    await h.flush()
    expect(h.ids()).toEqual([]) // watching, but no sweep until something is pushed

    h.triggerActivity() // 'exists' push → start(1)
    await h.flush()
    expect(h.ids()).toEqual([1])

    h.complete(1)
    await h.flush()
    h.manager.unwatch(1)
    await h.flush()
  })

  it('coalesces a burst of pushes into a single sweep via start() dedupe', async () => {
    const h = harness()
    h.manager.watch(1)
    await h.flush()

    h.triggerActivity() // starts sweep 1
    h.triggerActivity() // deduped — sweep 1 still running
    h.triggerActivity()
    await h.flush()
    expect(h.calls).toHaveLength(1)

    h.complete(1)
    await h.flush()
    h.manager.unwatch(1)
    await h.flush()
  })

  it('a re-watch after unwatch opens a fresh connection', async () => {
    const h = harness()
    h.manager.watch(1)
    await h.flush()
    h.manager.unwatch(1)
    await h.flush() // runner settles, watcher entry cleared

    h.manager.watch(1) // controller was cleared → a fresh start works
    await h.flush()
    expect(h.watchCalls).toHaveLength(2)
    h.manager.unwatch(1)
    await h.flush()
  })

  it('unwatch returns false for an account that is not watched', () => {
    const h = harness()
    expect(h.manager.unwatch(42)).toBe(false)
  })
})

describe('createSyncManager — watch reconnect/backoff (#86)', () => {
  it('reconnects after failed connects, growing the backoff, and connects on a later attempt', async () => {
    const h = harness({ failOpens: 2 }) // first two connects throw, the third succeeds
    h.manager.watch(1)
    await h.flush()

    expect(h.opens()).toBe(3) // retried until a connection opened
    expect(h.sleeps()).toEqual([1000, 2000]) // exponential backoff between attempts
    expect(h.watchCalls).toHaveLength(1) // watching on the successful connect
    h.manager.unwatch(1)
    await h.flush()
  })

  it('caps the backoff at the maximum after repeated failures', async () => {
    const h = harness({ failOpens: 11 }) // enough doublings to saturate the 5-min cap
    h.manager.watch(1)
    await h.flush()

    const s = h.sleeps()
    expect(h.opens()).toBe(12)
    expect(s.slice(0, 3)).toEqual([1000, 2000, 4000])
    expect(s[s.length - 1]).toBe(5 * 60_000) // saturated at the cap
    expect(Math.max(...s)).toBe(5 * 60_000) // never exceeds it
    h.manager.unwatch(1)
    await h.flush()
  })

  it('reconnects after an unexpected close, resetting the backoff on each successful connect', async () => {
    const h = harness({ closeFirst: 1 }) // first watch resolves (dropped socket), second holds
    h.manager.watch(1)
    await h.flush()

    expect(h.opens()).toBe(2) // reconnected after the drop
    expect(h.watchCalls).toHaveLength(2)
    expect(h.sleeps()).toEqual([1000]) // one backoff, at BASE — the reconnect reset it
    h.manager.unwatch(1)
    await h.flush()
  })

  it('unwatch during a backoff wait stops the loop without another reconnect', async () => {
    const h = harness({ failOpens: 100, blockingSleep: true }) // always fails; parked in backoff
    h.manager.watch(1)
    await h.flush()
    expect(h.opens()).toBe(1) // first connect failed, now waiting to retry
    expect(h.sleeps()).toEqual([1000])

    expect(h.manager.unwatch(1)).toBe(true) // abort mid-backoff
    await h.flush()
    expect(h.opens()).toBe(1) // the loop broke — never attempted again
  })
})

describe('createSyncManager — re-arm watchers on OS wake / network restore (#86)', () => {
  it('reconnects every active watcher on a fresh connection, aborting the stale ones', async () => {
    const h = harness()
    h.manager.watch(1)
    h.manager.watch(2)
    await h.flush()
    expect(h.opens()).toBe(2) // one dedicated IDLE connection per watched account
    expect(h.watchCalls).toHaveLength(2)
    const staleSignals = h.watchCalls.map((c) => c.signal)

    h.manager.rearmWatchers() // OS resume / renderer 'online'
    await h.flush()

    expect(staleSignals.every((s) => s?.aborted)).toBe(true) // old connections dropped
    expect(h.opens()).toBe(4) // both reconnected at once, not after a backoff
    expect(h.watchCalls).toHaveLength(4)

    // still watched afterwards — a fresh entry replaced each, so unwatch stops them
    expect(h.manager.unwatch(1)).toBe(true)
    expect(h.manager.unwatch(2)).toBe(true)
    await h.flush()
  })

  it('is a no-op when nothing is watched', async () => {
    const h = harness()
    h.manager.rearmWatchers()
    await h.flush()
    expect(h.opens()).toBe(0)
    expect(h.watchCalls).toHaveLength(0)
  })

  it('rescues a watcher parked in reconnect backoff, retrying at once', async () => {
    const h = harness({ failOpens: 1, blockingSleep: true }) // first connect fails → parked in backoff
    h.manager.watch(1)
    await h.flush()
    expect(h.opens()).toBe(1) // failed once, now blocked in the backoff wait
    expect(h.watchCalls).toHaveLength(0) // never reached the watch

    h.manager.rearmWatchers() // abort the wait and reconnect immediately
    await h.flush()
    expect(h.opens()).toBe(2) // retried at once instead of waiting the backoff out
    expect(h.watchCalls).toHaveLength(1) // the second connect succeeded → watching
    h.manager.unwatch(1)
    await h.flush()
  })
})

describe('createSyncManager — per-account connection limit (#86)', () => {
  it('lets the watch and a sweep hold a connection at once, and frees each sweep permit', async () => {
    // Cap 2: the held-open IDLE watch takes one permit; a sweep must still get the other
    // (a lower cap would starve the sweep), and must give it back so the next sweep can run.
    const h = harness({ maxConnectionsPerAccount: 2 })
    h.manager.watch(1)
    await h.flush()
    expect(h.opens()).toBe(1) // the watch connection holds permit #1

    h.triggerActivity() // push → sweep acquires permit #2 (at the cap) alongside the watch
    await h.flush()
    expect(h.ids()).toEqual([1]) // the sweep ran — it was not starved by the watch
    h.complete(1) // sweep done → its permit is released
    await h.flush()

    h.triggerActivity() // another sweep must be able to re-acquire the freed slot
    await h.flush()
    expect(h.ids()).toEqual([1, 1]) // it ran — the permit was released, not leaked
    h.complete(1)
    await h.flush()
    h.manager.unwatch(1)
    await h.flush()
  })
})

describe('createSyncManager — global sync-state indicator (#86)', () => {
  it('rolls idle → syncing → idle across a clean sweep', async () => {
    const h = harness()
    h.manager.start(1)
    await h.flush()
    expect(h.conn()).toEqual(['syncing']) // a sweep is in flight
    h.complete(1)
    await h.flush()
    expect(h.conn()).toEqual(['syncing', 'idle']) // finished cleanly → back to idle
  })

  it('surfaces error when a sweep fails, and no error on cancel', async () => {
    const failed = harness({ failOpens: 1 }) // the sweep's openImap throws
    failed.manager.start(1)
    await failed.flush()
    expect(failed.conn()).toEqual(['syncing', 'error']) // the failure surfaced

    const cancelled = harness()
    cancelled.manager.start(1)
    await cancelled.flush()
    cancelled.manager.cancel(1) // a cancel is a clean stop, not an error
    await cancelled.flush()
    expect(cancelled.conn()).toEqual(['syncing', 'idle']) // returns to idle, never 'error'
  })

  it('shows error while a push reconnect is failing, then idle once it connects', async () => {
    const h = harness({ failOpens: 1 }) // first watch connect fails, the retry succeeds
    h.manager.watch(1)
    await h.flush()
    // failed connect → error, then the backoff retry connects → idle (no sweep, so never 'syncing')
    expect(h.conn()).toEqual(['error', 'idle'])
    h.manager.unwatch(1)
    await h.flush()
  })

  it('deduplicates: two overlapping sweeps emit one syncing and one idle', async () => {
    const h = harness({ concurrency: 2 })
    h.manager.start(1)
    h.manager.start(2)
    await h.flush()
    expect(h.conn()).toEqual(['syncing']) // both accounts syncing → a single state
    h.complete(1)
    await h.flush()
    expect(h.conn()).toEqual(['syncing']) // one still running → no spurious re-emit
    h.complete(2)
    await h.flush()
    expect(h.conn()).toEqual(['syncing', 'idle']) // only the last one clears to idle
  })
})

describe('createSyncManager — on-open body fetch (#29)', () => {
  it('opens the message folder read-only, fetches the body, then closes and logs out', async () => {
    const h = harness()
    h.seedFolder({ id: 10, name: 'INBOX' })
    h.seedMessage({ id: 1, account_id: 1, folder_id: 10, uid: 5, body_fetched: 0 })

    await h.manager.fetchBody(1)

    expect(h.opens()).toBe(1)
    expect(h.mailboxOpens()).toEqual([{ path: 'INBOX', readOnly: true }]) // never marks \Seen
    expect(h.bodyFetches().map((t) => t.id)).toEqual([1])
    expect(h.mailboxCloses()).toBe(1)
    expect(h.logouts()).toBe(1)
  })

  it('skips (no connection) when the body is already cached', async () => {
    const h = harness()
    h.seedFolder({ id: 10, name: 'INBOX' })
    h.seedMessage({ id: 1, account_id: 1, folder_id: 10, uid: 5, body_fetched: 1 })

    await h.manager.fetchBody(1)
    expect(h.opens()).toBe(0)
    expect(h.bodyFetches()).toHaveLength(0)
  })

  it('skips when the message has no server UID to fetch by', async () => {
    const h = harness()
    h.seedFolder({ id: 10, name: 'INBOX' })
    h.seedMessage({ id: 1, account_id: 1, folder_id: 10, uid: null, body_fetched: 0 })

    await h.manager.fetchBody(1)
    expect(h.opens()).toBe(0)
  })

  it('skips an unknown message', async () => {
    const h = harness()
    await h.manager.fetchBody(404)
    expect(h.opens()).toBe(0)
  })

  it('skips when the folder row is missing (nothing to select)', async () => {
    const h = harness()
    h.seedMessage({ id: 1, account_id: 1, folder_id: 10, uid: 5, body_fetched: 0 }) // no folder seeded
    await h.manager.fetchBody(1)
    expect(h.opens()).toBe(0)
  })

  it('still closes the mailbox and logs out when the body fetch throws', async () => {
    const h = harness({ failBodyFetch: true })
    h.seedFolder({ id: 10, name: 'INBOX' })
    h.seedMessage({ id: 1, account_id: 1, folder_id: 10, uid: 5, body_fetched: 0 })

    await expect(h.manager.fetchBody(1)).rejects.toThrow() // rethrown for the IPC handler to log
    expect(h.mailboxCloses()).toBe(1) // finally ran — no leaked mailbox
    expect(h.logouts()).toBe(1) // finally ran — no leaked connection/permit
  })
})

describe('createSyncManager — reply context dofetch (#158)', () => {
  it('dofetches the ENVELOPE (folder read-only) by UID, then closes + logs out, merging its Cc', async () => {
    const h = harness({ replyEnvelope: { cc: [{ address: 'c@x.com' }] } })
    h.seedFolder({ id: 10, name: 'INBOX' })
    h.seedMessage({ id: 1, account_id: 1, folder_id: 10, uid: 5, message_id: '<m@x>' })

    const ctx = await h.manager.fetchReplyContext(1)

    expect(h.mailboxOpens()).toEqual([{ path: 'INBOX', readOnly: true }]) // never marks \Seen
    expect(h.replyFetches()).toEqual([{ uid: 5 }])
    expect(h.mailboxCloses()).toBe(1)
    expect(h.logouts()).toBe(1)
    expect(ctx?.cc).toEqual([{ name: null, address: 'c@x.com' }]) // taken from the fetched envelope
    expect(ctx?.messageId).toBe('<m@x>') // threading still from the row
  })

  it('builds from the row without opening a connection when the message has no UID (offline/draft)', async () => {
    const h = harness()
    h.seedFolder({ id: 10, name: 'INBOX' })
    h.seedMessage({ id: 1, account_id: 1, folder_id: 10, uid: null, from_address: 'a@x.com' })

    const ctx = await h.manager.fetchReplyContext(1)
    expect(h.opens()).toBe(0) // nothing to fetch → no socket
    expect(ctx?.from).toEqual([{ name: null, address: 'a@x.com' }])
    expect(ctx?.cc).toEqual([]) // no envelope → no fresh Cc
  })

  it('degrades to the row (resolves, does not throw) and still cleans up when the dofetch fails', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const h = harness({ failReplyFetch: true })
    h.seedFolder({ id: 10, name: 'INBOX' })
    h.seedMessage({ id: 1, account_id: 1, folder_id: 10, uid: 5, from_address: 'a@x.com' })

    const ctx = await h.manager.fetchReplyContext(1) // resolves — a reply must not be blocked
    expect(ctx?.from).toEqual([{ name: null, address: 'a@x.com' }]) // row fallback
    expect(ctx?.cc).toEqual([])
    expect(h.mailboxCloses()).toBe(1) // finally ran — no leaked mailbox
    expect(h.logouts()).toBe(1) // finally ran — no leaked connection/permit
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })

  it('returns null for an unknown message, without opening a connection', async () => {
    const h = harness()
    expect(await h.manager.fetchReplyContext(404)).toBeNull()
    expect(h.opens()).toBe(0)
  })

  it('returns null when the folder row is missing (nothing to select)', async () => {
    const h = harness()
    h.seedMessage({ id: 1, account_id: 1, folder_id: 10, uid: 5 }) // no folder seeded
    expect(await h.manager.fetchReplyContext(1)).toBeNull()
    expect(h.opens()).toBe(0)
  })
})

describe('createSyncManager — save draft (#159)', () => {
  it('APPENDs the built MIME (\\Draft) to the account Drafts folder, then sweeps it in', async () => {
    const h = harness()
    h.seedDraftsFolder(1, { id: 20, name: '[Gmail]/Drafts', role: 'drafts' })

    const res = await h.manager.saveDraft(1, { to: ['x@x.com'], subject: 'wip', text: 'later' })
    expect(res).toEqual({ ok: true })

    const [append] = h.appends()
    expect(append.path).toBe('[Gmail]/Drafts') // the account's \Drafts mailbox
    expect(append.flags).toEqual(['\\Draft']) // marks the appended message a draft
    expect(append.size).toBeGreaterThan(0) // real compiled MIME bytes, not an empty buffer
    expect(h.logouts()).toBe(1) // connection released in finally

    await h.flush()
    expect(h.ids()).toEqual([1]) // start() kicked a sweep so the draft lands in the feed
    h.complete(1)
    await h.flush()
  })

  it('returns an error result (no connection) when no Drafts folder has synced yet', async () => {
    const h = harness() // no seedDraftsFolder → getByRole('drafts') is undefined
    const res = await h.manager.saveDraft(1, { to: ['x@x.com'], subject: 's', text: 'b' })

    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.message).toMatch(/Drafts folder/) // the composer surfaces the reason
    expect(h.opens()).toBe(0) // bailed before opening a connection
    expect(h.appends()).toHaveLength(0)
  })

  it('returns an error result but still logs out (and sweeps nothing) when the APPEND fails', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const h = harness({ failAppend: true })
    h.seedDraftsFolder(1, { id: 20, name: 'Drafts', role: 'drafts' })

    const res = await h.manager.saveDraft(1, { to: ['x@x.com'], subject: 's', text: 'b' })
    expect(res.ok).toBe(false)
    expect(h.logouts()).toBe(1) // finally released the connection despite the failure

    await h.flush()
    expect(h.ids()).toEqual([]) // no sweep kicked when the APPEND never landed
    spy.mockRestore()
  })
})

describe('createSyncManager — delete draft (#159)', () => {
  it('expunges the draft from the server (read-write) then drops the local row', async () => {
    const h = harness()
    h.seedFolder({ id: 10, name: '[Gmail]/Drafts' })
    h.seedMessage({ id: 1, account_id: 1, folder_id: 10, uid: 7 })

    await h.manager.deleteDraft(1)

    // read-write (readOnly undefined, not true) — an expunge can't run under EXAMINE
    expect(h.mailboxOpens()).toEqual([{ path: '[Gmail]/Drafts', readOnly: undefined }])
    expect(h.messageDeletes()).toEqual([{ range: '7', uid: true }]) // \Deleted + expunge, by UID
    expect(h.mailboxCloses()).toBe(1)
    expect(h.removed()).toEqual([1]) // local row dropped — only after the server expunge succeeded
    expect(h.logouts()).toBe(1)
  })

  it('is a no-op for an unknown message — no connection, no local delete', async () => {
    const h = harness()
    await h.manager.deleteDraft(404)
    expect(h.opens()).toBe(0)
    expect(h.removed()).toEqual([])
  })

  it('drops the local row without a connection when the draft never synced (no UID)', async () => {
    const h = harness()
    h.seedFolder({ id: 10, name: 'Drafts' })
    h.seedMessage({ id: 1, account_id: 1, folder_id: 10, uid: null })

    await h.manager.deleteDraft(1)
    expect(h.opens()).toBe(0) // nothing on the server to expunge
    expect(h.removed()).toEqual([1]) // still cleared locally
  })

  it('keeps the local row when the server expunge fails (a later sync reconciles)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const h = harness({ failDelete: true })
    h.seedFolder({ id: 10, name: 'Drafts' })
    h.seedMessage({ id: 1, account_id: 1, folder_id: 10, uid: 7 })

    await h.manager.deleteDraft(1) // never throws — send/save fire-and-forget it
    expect(h.removed()).toEqual([]) // row kept — dropping it would lose a draft still on the server
    expect(h.mailboxCloses()).toBe(1) // inner finally ran — no leaked mailbox
    expect(h.logouts()).toBe(1) // outer finally ran — no leaked connection/permit
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})

describe('createSyncManager — apply flags (#32)', () => {
  it('opens the folder read-write and STOREs the add/remove deltas by UID, then releases', async () => {
    const h = harness()
    await h.manager.applyFlags(1, {
      folder: 'INBOX',
      uid: 7,
      add: ['\\Seen'],
      remove: ['\\Flagged']
    })

    expect(h.mailboxOpens()).toEqual([{ path: 'INBOX', readOnly: undefined }]) // rw, not EXAMINE
    expect(h.flagStores()).toEqual([
      { op: 'add', range: '7', flags: ['\\Seen'], uid: true },
      { op: 'remove', range: '7', flags: ['\\Flagged'], uid: true }
    ])
    expect(h.mailboxCloses()).toBe(1)
    expect(h.logouts()).toBe(1) // connection + permit released
  })

  it('issues only the side that has flags (an add-only change runs no remove)', async () => {
    const h = harness()
    await h.manager.applyFlags(1, { folder: 'INBOX', uid: 9, add: ['\\Seen'], remove: [] })
    expect(h.flagStores()).toEqual([{ op: 'add', range: '9', flags: ['\\Seen'], uid: true }])
  })

  it('throws on a STORE failure so the outbox retries, still closing the connection', async () => {
    const h = harness({ failFlagStore: true })
    await expect(
      h.manager.applyFlags(1, { folder: 'INBOX', uid: 7, add: ['\\Seen'], remove: [] })
    ).rejects.toThrow()
    expect(h.mailboxCloses()).toBe(1) // inner finally ran — no leaked mailbox
    expect(h.logouts()).toBe(1) // outer finally ran — no leaked connection/permit
  })
})

describe('createSyncManager — apply labels (#35)', () => {
  it('STOREs X-GM-LABELS (useLabels) for the add/remove deltas by UID, then releases', async () => {
    // Same runStore path as applyFlags, but with `useLabels: true` — so the fake routes the STOREs
    // into labelStores. Their presence there IS the proof imapflow was told to target X-GM-LABELS.
    const h = harness()
    await h.manager.applyLabels(1, {
      folder: 'INBOX',
      uid: 7,
      add: ['Work'],
      remove: ['Receipts']
    })

    expect(h.mailboxOpens()).toEqual([{ path: 'INBOX', readOnly: undefined }]) // rw, not EXAMINE
    expect(h.labelStores()).toEqual([
      { op: 'add', range: '7', flags: ['Work'], uid: true },
      { op: 'remove', range: '7', flags: ['Receipts'], uid: true }
    ])
    expect(h.flagStores()).toHaveLength(0) // routed as labels, never as plain flags
    expect(h.mailboxCloses()).toBe(1)
    expect(h.logouts()).toBe(1) // connection + permit released
  })
})

describe('createSyncManager — apply move (#32)', () => {
  it('opens the source folder read-write and MOVEs the UID to the target, then releases', async () => {
    const h = harness()
    await h.manager.applyMove(1, {
      sourceFolder: 'INBOX',
      uid: 7,
      targetFolder: '[Gmail]/Trash'
    })

    expect(h.mailboxOpens()).toEqual([{ path: 'INBOX', readOnly: undefined }]) // rw, not EXAMINE
    expect(h.moves()).toEqual([{ range: '7', destination: '[Gmail]/Trash', uid: true }])
    expect(h.mailboxCloses()).toBe(1)
    expect(h.logouts()).toBe(1) // connection + permit released
  })

  it('throws on a MOVE failure so the outbox retries, still closing the connection', async () => {
    const h = harness({ failMove: true })
    await expect(
      h.manager.applyMove(1, { sourceFolder: 'INBOX', uid: 7, targetFolder: 'Archive' })
    ).rejects.toThrow()
    expect(h.mailboxCloses()).toBe(1) // inner finally ran — no leaked mailbox
    expect(h.logouts()).toBe(1) // outer finally ran — no leaked connection/permit
  })

  it('treats a targetAccountId equal to the source account as an in-account MOVE', async () => {
    // moves.ts only tags cross-account destinations, but the executor guards on `!== accountId` too —
    // a same-account target must take the atomic MOVE path, never the copy-then-delete saga.
    const h = harness()
    await h.manager.applyMove(1, {
      sourceFolder: 'INBOX',
      uid: 7,
      targetFolder: 'Archive',
      targetAccountId: 1
    })
    expect(h.moves()).toEqual([{ range: '7', destination: 'Archive', uid: true }])
    expect(h.sourceFetches()).toHaveLength(0) // no fetch → no saga
  })
})

describe('createSyncManager — apply cross-account move (#32.3)', () => {
  it('fetches the source RFC822, APPENDs it to the target, then expunges the source', async () => {
    const h = harness()
    await h.manager.applyMove(1, {
      sourceFolder: 'INBOX',
      uid: 7,
      targetFolder: '[Gmail]/All Mail',
      targetAccountId: 2
    })

    expect(h.opens()).toBe(2) // one connection per account
    expect(h.mailboxOpens()).toEqual([{ path: 'INBOX', readOnly: undefined }]) // source rw for the delete
    expect(h.sourceFetches()).toEqual([{ uid: 7 }]) // full source pulled first
    const [append] = h.appends()
    expect(append.path).toBe('[Gmail]/All Mail') // copied to the target account's folder
    expect(append.flags).toEqual([]) // flags reset on the copy
    expect(append.size).toBeGreaterThan(0) // the fetched bytes, not an empty buffer
    expect(h.messageDeletes()).toEqual([{ range: '7', uid: true }]) // source expunged only after the copy
    expect(h.logouts()).toBe(2) // both connections released
  })

  it('does NOT delete the source when the APPEND fails — no data loss, and it throws to retry', async () => {
    const h = harness({ failAppend: true })
    await expect(
      h.manager.applyMove(1, {
        sourceFolder: 'INBOX',
        uid: 7,
        targetFolder: 'INBOX',
        targetAccountId: 2
      })
    ).rejects.toThrow()

    expect(h.sourceFetches()).toEqual([{ uid: 7 }]) // fetched…
    expect(h.appends()).toHaveLength(0) // …append threw before recording
    expect(h.messageDeletes()).toHaveLength(0) // source left intact — the message is never lost
    expect(h.logouts()).toBe(2) // both connections still released
  })

  it('throws without appending or deleting when the source message is gone', async () => {
    const h = harness({ failCrossFetch: true })
    await expect(
      h.manager.applyMove(1, {
        sourceFolder: 'INBOX',
        uid: 7,
        targetFolder: 'INBOX',
        targetAccountId: 2
      })
    ).rejects.toThrow()

    expect(h.sourceFetches()).toEqual([{ uid: 7 }]) // tried to fetch
    expect(h.appends()).toHaveLength(0) // nothing to copy
    expect(h.messageDeletes()).toHaveLength(0) // nothing expunged
    expect(h.opens()).toBe(1) // bailed before opening the target connection
    expect(h.logouts()).toBe(1) // only the source connection was opened + released
  })
})

describe('POP3 wiring (#91)', () => {
  /** A minimal manager wired for one pop3 account, with counters for both protocols. */
  function pop3Harness(): {
    manager: SyncManager
    openPop3Fake: ReturnType<typeof vi.fn>
    imapOpens: () => number
    emitted: Array<{ channel: string; payload: unknown }>
  } {
    let imapOpens = 0
    const emitted: Array<{ channel: string; payload: unknown }> = []
    const fakeWindow = {
      webContents: {
        send: (channel: string, payload: unknown): void => void emitted.push({ channel, payload })
      }
    } as unknown as BrowserWindow
    const openPop3Fake = vi.fn(async () => {
      throw new Error('pop3 connect refused') // the path's error handling is what we assert
    })
    const manager = createSyncManager({
      dao: {
        accounts: { get: (id: number) => ({ id, provider: 'pop3' }) }
      } as unknown as Dao,
      store: {} as SecretStore,
      attachmentStore: { save: () => '/x' } as unknown as SyncManagerDeps['attachmentStore'],
      getWindow: () => fakeWindow,
      openImap: (async () => {
        imapOpens += 1
        throw new Error('IMAP must not open for a pop3 account')
      }) as unknown as SyncManagerDeps['openImap'],
      openPop3: openPop3Fake as unknown as SyncManagerDeps['openPop3']
    })
    return { manager, openPop3Fake, imapOpens: (): number => imapOpens, emitted }
  }

  it('routes a pop3 account through the pop3 path — no IMAP open, no watch, progress emitted', async () => {
    const { manager, imapOpens, emitted } = pop3Harness()

    manager.start(7)
    await vi.waitFor(() => {
      // The pop3 branch logs the failure and emits a terminal progress event.
      expect(
        emitted.some(
          (e) =>
            e.channel === 'sync:progress' &&
            (e.payload as { accountId: number; done: boolean }).accountId === 7 &&
            (e.payload as { done: boolean }).done
        )
      ).toBe(true)
    })
    expect(imapOpens()).toBe(0) // the IMAP client was never opened for a pop3 account

    // No IDLE watch for pop3 accounts — the request is a no-op.
    manager.watch(7)
    await new Promise((r) => setTimeout(r, 20))
    expect(imapOpens()).toBe(0)
    manager.cancel(7) // hygiene: disarm the poll timer
  })

  it('cancelling a pop3 account disarms its poll timer', async () => {
    const { manager, openPop3Fake } = pop3Harness()
    manager.start(9)
    expect(manager.cancel(9)).toBe(true)
    // The poll was disarmed: without it the failing connect stops being retried, so
    // the call count freezes.
    const calls = openPop3Fake.mock.calls.length
    await new Promise((r) => setTimeout(r, 30))
    expect(openPop3Fake.mock.calls.length).toBe(calls)
  })
})
