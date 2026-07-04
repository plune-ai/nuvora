/**
 * Sync manager (#82): the main-process driver behind {@link syncAccount}.
 *
 * `start(accountId)` is fire-and-forget — it enqueues the account and, when a slot is
 * free (SYNC_CONCURRENCY at a time), opens a real authenticated IMAP connection (#77),
 * sweeps the account (#78/#79/#81) streaming progress to the window over the #89 push
 * pipe, and logs out. `cancel(accountId)` aborts an in-flight or still-queued sweep; the
 * per-page checkpointing in `syncAccount` keeps the partial state resumable, so a later
 * `start` picks up where it stopped. Auto-started after an account is added
 * (accounts/ipc.ts).
 *
 * The IMAP open and the orchestrator are injected (defaulting to the real ones) so the
 * queue + cancel registry unit-test with fakes — no socket, Electron or DB engine.
 */
import type { BrowserWindow } from 'electron'
import { IpcChannel, type SyncProgressEvent } from '@shared/ipc'
import type { Dao } from '@main/db/dao'
import type { SecretStore } from '@main/accounts/secrets'
import { emitToWindow } from '@main/ipc'
import { openImap } from './connection'
import { SyncCancelledError, syncAccount, type SyncClient } from './engine'

/** ponytail: one account at a time — sequential, one live connection. Raise if throughput needs it. */
const SYNC_CONCURRENCY = 1

export interface SyncManagerDeps {
  dao: Dao
  store: SecretStore
  /** Resolve the window to emit progress into; null when none is open. */
  getWindow: () => BrowserWindow | null
  /** Injected for tests (fake IMAP). Defaults to the real {@link openImap}. */
  openImap?: typeof openImap
  /** Injected for tests. Defaults to the real {@link syncAccount}. */
  syncAccount?: typeof syncAccount
  /** Max accounts swept concurrently. Defaults to {@link SYNC_CONCURRENCY}. */
  concurrency?: number
}

export interface SyncManager {
  /** Enqueue an initial sync for an account (fire-and-forget; deduped while active). */
  start(accountId: number): void
  /** Abort an account's in-flight or queued sync. Returns true if one was found. */
  cancel(accountId: number): boolean
}

export function createSyncManager(deps: SyncManagerDeps): SyncManager {
  const openConn = deps.openImap ?? openImap
  const runSync = deps.syncAccount ?? syncAccount
  const limit = Math.max(1, deps.concurrency ?? SYNC_CONCURRENCY)

  const controllers = new Map<number, AbortController>()
  const queue: number[] = []
  let running = 0

  const emit = (progress: SyncProgressEvent): void => {
    const win = deps.getWindow()
    if (win) emitToWindow(win, IpcChannel.SyncProgress, progress)
  }

  const pump = (): void => {
    while (running < limit && queue.length > 0) {
      const accountId = queue.shift()!
      running += 1
      void runOne(accountId).finally(() => {
        running -= 1
        controllers.delete(accountId)
        pump()
      })
    }
  }

  const runOne = async (accountId: number): Promise<void> => {
    const controller = controllers.get(accountId)
    if (!controller || controller.signal.aborted) return // cancelled before it started
    const account = deps.dao.accounts.get(accountId)
    if (!account) return

    let client: Awaited<ReturnType<typeof openImap>> | undefined
    try {
      client = await openConn(account, deps.store)
      await runSync(client as unknown as SyncClient, deps.dao, account, {
        signal: controller.signal,
        onProgress: emit
      })
    } catch (error) {
      // A cancel is a clean stop (the checkpoint is intact); anything else is logged and
      // dropped — a failed sweep also leaves a valid checkpoint, so the next start resumes
      // it (reconnect/backoff is #86). Either way, clear the account's progress in the UI.
      if (!(error instanceof SyncCancelledError)) {
        console.error(`[sync] account ${accountId} failed:`, error)
      }
      emit({ accountId, folder: null, folderIndex: 0, folderCount: 0, stored: 0, done: true })
    } finally {
      if (client) {
        try {
          await client.logout()
        } catch {
          client.close()
        }
      }
    }
  }

  return {
    start(accountId: number): void {
      if (controllers.has(accountId)) return // already queued or running — dedupe
      controllers.set(accountId, new AbortController())
      queue.push(accountId)
      pump()
    },
    cancel(accountId: number): boolean {
      const controller = controllers.get(accountId)
      if (!controller) return false
      controller.abort()
      const queued = queue.indexOf(accountId)
      if (queued !== -1) {
        // Never started → its runOne (and cleanup) won't fire; drop it here.
        queue.splice(queued, 1)
        controllers.delete(accountId)
      }
      return true
    }
  }
}
