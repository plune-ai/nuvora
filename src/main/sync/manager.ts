import { logger } from '@main/logger'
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
 * `watch(accountId)` / `unwatch(accountId)` add live push (#85): a *separate* held-open IMAP
 * connection sits in IMAP IDLE on INBOX (`./idle`), and each server push (new mail / expunge)
 * triggers a `start` — an incremental catch-up. It is a distinct connection so IDLE never
 * blocks the sweep's command connection, and `start`'s dedupe coalesces a burst into one pass.
 * The watch self-heals (#86): a dropped socket or failed connect reconnects after an
 * exponential backoff (`unwatch` stops it), while imapflow's `maxIdleTime` (#connection) re-issues
 * IDLE before the server's ~29-min timeout — so the two together keep push alive without a poll.
 * `rearmWatchers()` forces every watcher to reconnect at once when connectivity changed under a
 * live socket (OS wake / network restore, #86) — a frozen socket can outlive the backoff otherwise.
 * Every connection an account opens (sweep or watch) first takes a per-account permit from a
 * connection limiter (`./connection-limit`, #86), so overlap can never exceed the provider's cap.
 * The manager also rolls every account's sweep + push-connection health into one **global**
 * sync-state (`idle` / `syncing` / `error`) pushed over `sync:connection` (#86) for the UI indicator.
 *
 * The IMAP open, the orchestrator and the IDLE watch are injected (defaulting to the real
 * ones) so the queue + cancel + watch registries unit-test with fakes — no socket, Electron
 * or DB engine.
 */
import type { BrowserWindow } from 'electron'
import {
  IpcChannel,
  type ComposedMessage,
  type ConnectionStateEvent,
  type ReplyContext,
  type SaveDraftResult,
  type SyncProgressEvent
} from '@shared/ipc'
import type { Dao } from '@main/db/dao'
import type { Account } from '@main/db/models'
import type { SecretStore } from '@main/accounts/secrets'
import { emitToWindow } from '@main/ipc'
import { buildMimeMessage } from '@main/mail/send'
import type { FlagChange, LabelChange, MoveChange } from '@main/mail/outbox'
import { ensureBody, type AttachmentStore, type BodyClient } from './bodies'
import { mergeReplyContext, REPLY_ENVELOPE_QUERY, type EnvelopeClient } from './reply-context'
import { openImap } from './connection'
import { openPop3 } from '@main/pop3/connection'
import { pop3SyncAccount } from '@main/pop3/sync'
import type { Pop3Client } from '@main/pop3/client'
import { createConnectionLimiter } from './connection-limit'
import { SyncCancelledError, syncAccount, type SyncClient } from './engine'
import { watchFolder, type WatchClient } from './idle'

/** ponytail: one account at a time — sequential, one live connection. Raise if throughput needs it. */
const SYNC_CONCURRENCY = 1

/** Push-watcher reconnect backoff (#86): exponential from BASE, doubling up to MAX. */
const POP3_POLL_MS = 5 * 60_000

const WATCH_BACKOFF_BASE_MS = 1_000
const WATCH_BACKOFF_MAX_MS = 5 * 60_000

/**
 * Cap on simultaneous IMAP connections per account (#86): one held-open IDLE watch + one sweep
 * + one connection of headroom for a reconnect/re-arm overlap. Well under every provider's
 * per-account cap (Gmail ~15). Must stay ≥ 2 — the watch holds a permit for its whole life, so a
 * lower cap would starve the sweep of the account's only slot.
 */
const MAX_CONNECTIONS_PER_ACCOUNT = 3

/** A never-aborting signal for connection waits with no cancellation seam (#29 on-open body fetch). */
const NEVER_ABORT = new AbortController().signal

/** The IMAP APPEND surface for saving a draft (#159); `ImapFlow` satisfies it structurally. */
interface AppendClient {
  append(path: string, content: Buffer, flags: string[], idate: Date): Promise<unknown>
}

/** The IMAP delete surface for removing a draft (#159); `ImapFlow` satisfies it structurally. */
interface DeleteClient {
  /** Read-write SELECT (not EXAMINE) — an expunge needs write access. */
  mailboxOpen(path: string): Promise<unknown>
  messageDelete(range: string, options: { uid: true }): Promise<unknown>
  mailboxClose(): Promise<void>
}

/**
 * The IMAP STORE surface for a read/star flag change (#32) or a Gmail label change (#35); `ImapFlow`
 * satisfies it structurally. `useLabels` (#35) targets X-GM-LABELS instead of message flags — omitted
 * (falsy) for a flag STORE, `true` for a label STORE.
 */
interface FlagStoreClient {
  /** Read-write SELECT (not EXAMINE) — a STORE needs write access. */
  mailboxOpen(path: string): Promise<unknown>
  messageFlagsAdd(
    range: string,
    flags: string[],
    options: { uid: true; useLabels?: boolean }
  ): Promise<unknown>
  messageFlagsRemove(
    range: string,
    flags: string[],
    options: { uid: true; useLabels?: boolean }
  ): Promise<unknown>
  mailboxClose(): Promise<void>
}

/** The IMAP MOVE surface for an in-account delete/archive/move (#32); `ImapFlow` satisfies it. */
interface MoveClient {
  /** Read-write SELECT of the source folder (not EXAMINE) — a MOVE expunges from it. */
  mailboxOpen(path: string): Promise<unknown>
  messageMove(range: string, destination: string, options: { uid: true }): Promise<unknown>
  mailboxClose(): Promise<void>
}

/**
 * The source-account surface for a cross-account move (#32.3): fetch the message's full RFC822 to
 * copy it, then expunge it once the target has it. Read-write open (the delete needs write access).
 * No `mailboxClose` — `messageDelete` expunges by UID without it, and the following `logout` closes
 * the mailbox anyway. The target account only needs {@link AppendClient}; `ImapFlow` satisfies both.
 */
interface CrossMoveSourceClient {
  mailboxOpen(path: string): Promise<unknown>
  fetchOne(
    seq: number,
    query: { source: true },
    options: { uid: true }
  ): Promise<{ source?: Buffer } | false>
  messageDelete(range: string, options: { uid: true }): Promise<unknown>
}

/** The IMAP mailbox-mutation surface for folder CRUD (#35); `ImapFlow` satisfies it structurally. */
interface MailboxAdminClient {
  /** All three are standalone commands — no SELECT/`mailboxOpen` needed. */
  mailboxCreate(path: string): Promise<unknown>
  mailboxRename(path: string, newPath: string): Promise<unknown>
  mailboxDelete(path: string): Promise<unknown>
}

/** A backoff wait that resolves early if the signal aborts, so `unwatch` stops the loop at once. */
function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export interface SyncManagerDeps {
  dao: Dao
  store: SecretStore
  /** Writes fetched attachment bytes to disk (#80); used by the on-open body fetch (#29). */
  attachmentStore: AttachmentStore
  /** Resolve the window to emit progress into; null when none is open. */
  getWindow: () => BrowserWindow | null
  /** Injected for tests (fake IMAP). Defaults to the real {@link openImap}. */
  openImap?: typeof openImap
  /**
   * Injected for tests (#91). Defaults to the real POP3 connector — used only for
   * provider 'pop3' accounts, whose "sweep" is a UIDL download and which have no IDLE
   * (they poll on a timer instead).
   */
  openPop3?: (account: Account) => Promise<Pop3Client>
  /** Injected for tests. Defaults to the real {@link syncAccount}. */
  syncAccount?: typeof syncAccount
  /** Injected for tests (fake IDLE). Defaults to the real {@link watchFolder}. */
  watchFolder?: typeof watchFolder
  /** Injected for tests (fake body fetch). Defaults to the real {@link ensureBody} (#29). */
  ensureBody?: typeof ensureBody
  /** Injected for tests. Defaults to a real abortable delay (the reconnect backoff wait). */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  /**
   * Called with the ids of mail that arrived during a sweep (#38) — the inbox-rule hook. Injected
   * so the sync layer never imports the rule engine; absent (a rules-free manager) is a no-op.
   */
  onNewMessages?: (messageIds: number[]) => void
  /** Max accounts swept concurrently. Defaults to {@link SYNC_CONCURRENCY}. */
  concurrency?: number
  /** Max simultaneous IMAP connections per account. Defaults to {@link MAX_CONNECTIONS_PER_ACCOUNT}. */
  maxConnectionsPerAccount?: number
}

export interface SyncManager {
  /** Enqueue an initial sync for an account (fire-and-forget; deduped while active). */
  start(accountId: number): void
  /** Abort an account's in-flight or queued sync. Returns true if one was found. */
  cancel(accountId: number): boolean
  /** Begin IMAP-IDLE push on a dedicated connection (fire-and-forget; deduped while active). */
  watch(accountId: number): void
  /** Stop an account's push watcher and close its connection. True if one was active. */
  unwatch(accountId: number): boolean
  /**
   * Re-arm every active watcher now: drop its (possibly frozen) connection and reconnect
   * immediately with the backoff reset. Call when connectivity likely changed out from under
   * a live socket — OS wake or network restore (#86) — so push recovers at once instead of
   * waiting out a backoff or a slept socket's slow TCP timeout.
   */
  rearmWatchers(): void
  /**
   * Fetch and cache a message's full body + attachments on demand — the reading pane's
   * open-a-message trigger (#29). No-op when the body is already cached or the message has no
   * server UID. Opens a short-lived connection under the per-account cap (#86), selects the
   * message's folder, and delegates to {@link ensureBody} (#80). Best-effort: a fetch failure
   * throws to the caller (the IPC handler logs it) and leaves the body un-cached to retry later.
   */
  fetchBody(messageId: number): Promise<void>
  /** #230: the raw RFC 822 source of a message, for .eml export; null when un-fetchable. */
  fetchRawSource(messageId: number): Promise<Buffer | null>
  /**
   * Resolve a message's reply/forward addressing context (#158) for the composer. The local row
   * keeps only `from` + a `to` snapshot, so this dofetches the original's ENVELOPE (cc + reply-to)
   * over a short-lived connection under the per-account cap. Degrades to the stored row (no fresh
   * cc/reply-to) when the message has no server UID or the fetch fails — a reply must never be
   * blocked by being offline. Null only when the message/account/folder no longer exists.
   */
  fetchReplyContext(messageId: number): Promise<ReplyContext | null>
  /**
   * Save a composed message as an IMAP draft (#159): build its MIME (no send) and APPEND it with
   * the `\Draft` flag to the account's Drafts folder, then kick a sweep so it surfaces in the
   * drafts feed. Expected failures (no Drafts folder synced, offline, auth) come back as a
   * {@link SaveDraftResult} `ok:false` — a save is never a thrown IPC error.
   */
  saveDraft(accountId: number, message: ComposedMessage): Promise<SaveDraftResult>
  /**
   * Delete a stored draft (#159): expunge it from the server's Drafts folder and drop the local
   * row. Best-effort and idempotent — a gone/never-synced draft just clears locally; a server
   * failure leaves the row for a later sync to reconcile. Never throws (the send/save flow fires
   * and forgets it).
   */
  deleteDraft(messageId: number): Promise<void>
  /**
   * Apply a queued read/star flag change to the server (#32): open the folder read-write and STORE
   * the flag deltas on the message UID. The outbox's `'flag'` executor — unlike the fire-and-forget
   * draft ops, this **throws** on failure so the outbox retries (offline / transient), and the #83
   * sweep reconciles anything that never lands. Idempotent (STORE of an already-set flag is a no-op).
   */
  applyFlags(accountId: number, change: FlagChange): Promise<void>
  /**
   * Apply a queued Gmail label change to the server (#35): the outbox's `'label'` executor. Same
   * folder-open + STORE dance as {@link applyFlags} but through imapflow's `useLabels`, so it targets
   * X-GM-LABELS instead of message flags. **Throws** on failure so the outbox retries; the #83 sweep
   * re-captures X-GM-LABELS as server-of-truth for anything that never lands.
   */
  applyLabels(accountId: number, change: LabelChange): Promise<void>
  /**
   * Apply a queued move to the server (#32): open the source folder read-write and MOVE the message
   * UID to the target folder (delete → Trash, archive → Archive; same account). The outbox's `'move'`
   * executor — like {@link applyFlags} it **throws** on failure so the outbox retries, and the sweep
   * of the source/destination folders reconciles a move that never lands.
   */
  applyMove(accountId: number, change: MoveChange): Promise<void>
  /**
   * Create a mailbox on the server (#35): `CREATE` the folder over a pooled connection. A standalone
   * command — no folder is opened. **Throws** on failure (invalid name, `ALREADYEXISTS`, no
   * permission) so the folder service surfaces it to the user; the local row is the service's to add
   * once this resolves. The next sweep's `syncFolder` reconciles the row's UIDVALIDITY etc.
   */
  createFolder(accountId: number, name: string): Promise<void>
  /**
   * Rename a mailbox on the server (#35): `RENAME` `path` → `newPath`. **Throws** on failure (target
   * exists, source gone, no permission). The service updates the local row's name once this resolves.
   */
  renameFolder(accountId: number, path: string, newPath: string): Promise<void>
  /**
   * Delete a mailbox on the server (#35): `DELETE` the folder. **Throws** on failure (the server
   * refuses INBOX / a non-empty parent, no permission). The service drops the local row — which
   * cascades to its messages + attachments (and their FTS index) — once this resolves.
   */
  deleteFolder(accountId: number, name: string): Promise<void>
}

export function createSyncManager(deps: SyncManagerDeps): SyncManager {
  const openConn = deps.openImap ?? openImap
  const runSync = deps.syncAccount ?? syncAccount
  const runWatch = deps.watchFolder ?? watchFolder
  const runEnsureBody = deps.ensureBody ?? ensureBody
  const sleep = deps.sleep ?? delay
  const limit = Math.max(1, deps.concurrency ?? SYNC_CONCURRENCY)
  // Per-account connection cap (#86): every openImap for an account takes a permit, freed on
  // logout — so sweep + watch + reconnect overlap can never exceed a provider's per-account limit.
  const connLimiter = createConnectionLimiter(
    Math.max(2, deps.maxConnectionsPerAccount ?? MAX_CONNECTIONS_PER_ACCOUNT)
  )

  const controllers = new Map<number, AbortController>()
  const queue: number[] = []
  let running = 0

  // Live-push watchers (#85): one dedicated IDLE connection per watched account.
  type Watcher = { controller: AbortController; client?: Awaited<ReturnType<typeof openImap>> }
  const watchers = new Map<number, Watcher>()

  const emit = (progress: SyncProgressEvent): void => {
    const win = deps.getWindow()
    if (win) emitToWindow(win, IpcChannel.SyncProgress, progress)
  }

  // #86 global sync-state rollup for the UI indicator: `syncing` while any sweep is in flight,
  // `error` when the latest sweep or push connection failed and hasn't recovered, else `idle`.
  // `connError` doubles as the error flag and its detail (undefined = healthy). Emitted only on a
  // state change (deduped) so a busy sweep — one progress event per page — doesn't spam identical states.
  let connError: string | undefined
  let lastConn: ConnectionStateEvent['state'] | undefined
  const publishConn = (): void => {
    const state: ConnectionStateEvent['state'] =
      running > 0 ? 'syncing' : connError ? 'error' : 'idle'
    if (state === lastConn) return
    const win = deps.getWindow()
    if (!win) return // no window to notify — don't record it as sent, so it emits once one opens
    lastConn = state
    emitToWindow(win, IpcChannel.SyncConnection, {
      state,
      detail: state === 'error' ? connError : undefined
    })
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
    // pump() runs on every start and after each sweep's finally, so this one call covers both
    // the idle→syncing and syncing→idle/error edges of the global indicator (#86).
    publishConn()
  }

  const runOne = async (accountId: number): Promise<void> => {
    const controller = controllers.get(accountId)
    if (!controller || controller.signal.aborted) return // cancelled before it started
    const account = deps.dao.accounts.get(accountId)
    if (!account) return

    const release = await connLimiter.acquire(accountId, controller.signal)
    if (!release) return // cancelled while queued for a connection permit — nothing opened yet

    // #91: POP3 accounts take a UIDL download instead of the IMAP sweep — one synthetic
    // folder, no server flags, no checkpointing (UIDL dedupe is the whole resume story).
    if (account.provider === 'pop3') {
      // Cancelled while queued for the permit → don't open at all (the abort landed
      // between the entry check and here).
      if (controller.signal.aborted) {
        release()
        return
      }
      const pop3 = deps.openPop3 ?? ((a: Account) => openPop3(a, deps.store))
      try {
        const client = await pop3(account)
        try {
          const stored = await pop3SyncAccount(
            { dao: deps.dao, attachmentStore: deps.attachmentStore, connect: async () => client },
            account
          )
          connError = undefined
          // New-mail notification rides the sync:progress emit — feeds reload on it (#82).
          emit({
            accountId,
            folder: 'INBOX',
            folderIndex: 1,
            folderCount: 1,
            stored,
            done: true
          })
        } finally {
          await client.quit().catch(() => client.close())
        }
      } catch (error) {
        if (!(error instanceof SyncCancelledError)) {
          logger.error(`[sync] pop3 account ${accountId} failed:`, error)
          connError = error instanceof Error ? error.message : String(error)
        }
        emit({ accountId, folder: null, folderIndex: 0, folderCount: 0, stored: 0, done: true })
      } finally {
        release()
      }
      return
    }

    let client: Awaited<ReturnType<typeof openImap>> | undefined
    try {
      client = await openConn(account, deps.store)
      await runSync(client as unknown as SyncClient, deps.dao, account, {
        signal: controller.signal,
        onProgress: emit,
        onNewMessages: deps.onNewMessages
      })
      connError = undefined // a clean sweep clears any prior sync/connection error (#86)
    } catch (error) {
      // A cancel is a clean stop (the checkpoint is intact); anything else is logged and
      // dropped — a failed sweep also leaves a valid checkpoint, so the next start resumes
      // it (reconnect/backoff is #86). Either way, clear the account's progress in the UI.
      if (!(error instanceof SyncCancelledError)) {
        logger.error(`[sync] account ${accountId} failed:`, error)
        connError = error instanceof Error ? error.message : String(error) // → global 'error' state (#86)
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
      release() // free the account's connection permit
    }
  }

  const start = (accountId: number): void => {
    if (controllers.has(accountId)) return // already queued or running — dedupe
    controllers.set(accountId, new AbortController())
    queue.push(accountId)
    pump()
    armPop3Poll(accountId)
  }

  // #91: POP3 has no IDLE, so new mail arrives on a poll. One timer per pop3 account,
  // armed the first time it starts — each tick is just start() again (the queue dedupes
  // a tick landing mid-sweep). Cleared with the account's cancel.
  const pop3Polls = new Map<number, ReturnType<typeof setInterval>>()
  const armPop3Poll = (accountId: number): void => {
    if (pop3Polls.has(accountId)) return
    const account = deps.dao.accounts.get(accountId)
    if (!account || account.provider !== 'pop3') return
    const timer = setInterval(() => start(accountId), POP3_POLL_MS)
    // Never hold the process open for a poll: the app's own windows/lifecycle keep it
    // alive in production, and unit tests must not hang on a pending interval (#62).
    timer.unref?.()
    pop3Polls.set(accountId, timer)
  }
  const disarmPop3Poll = (accountId: number): void => {
    const timer = pop3Polls.get(accountId)
    if (timer != null) {
      clearInterval(timer)
      pop3Polls.delete(accountId)
    }
  }

  // #85: hold INBOX open in IDLE on a *dedicated* connection so the server pushes new mail /
  // expunges. Each push → start() (an incremental catch-up), whose dedupe coalesces a burst into
  // one pass. A separate connection means IDLE never blocks the sweep's command connection.
  const startWatch = (accountId: number): void => {
    if (watchers.has(accountId)) return // already watching — dedupe
    const controller = new AbortController()
    const entry: Watcher = { controller }
    watchers.set(accountId, entry)
    void (async (): Promise<void> => {
      const account = deps.dao.accounts.get(accountId)
      if (!account) {
        watchers.delete(accountId)
        return
      }
      // #91: POP3 has no IDLE — these accounts poll (see the pop3 poll below), so a
      // watch request is a no-op rather than a broken IMAP connection attempt.
      if (account.provider === 'pop3') {
        watchers.delete(accountId)
        return
      }
      // #86 reconnect loop: hold IDLE, and on an unexpected drop/failure — not a user unwatch —
      // wait an (abortable) exponential backoff and reconnect. A successful connect resets it, so
      // a long-lived connection that finally drops retries fast while an unreachable server backs off.
      let backoff = WATCH_BACKOFF_BASE_MS
      while (!controller.signal.aborted) {
        const release = await connLimiter.acquire(accountId, controller.signal)
        if (!release) break // aborted while queued for a connection permit
        let client: Awaited<ReturnType<typeof openImap>> | undefined
        try {
          client = await openConn(account, deps.store)
          entry.client = client
          backoff = WATCH_BACKOFF_BASE_MS
          connError = undefined // push connection is live → healthy; clear any prior error (#86)
          publishConn()
          await runWatch(client as unknown as WatchClient, {
            signal: controller.signal,
            onActivity: () => start(accountId)
          })
          // watchFolder resolved: a clean unwatch (aborted → loop exits) or an unexpected 'close'.
        } catch (error) {
          if (!controller.signal.aborted) {
            logger.error(`[sync] watch for account ${accountId} dropped; retrying:`, error)
            connError = error instanceof Error ? error.message : String(error) // → global 'error' (#86)
            publishConn()
          }
        } finally {
          entry.client = undefined
          if (client) {
            try {
              await client.logout()
            } catch {
              client.close()
            }
          }
          release() // free the permit — a backing-off watch holds no connection, so the sweep can use the slot
        }
        if (controller.signal.aborted) break
        await sleep(backoff, controller.signal) // abortable — unwatch during backoff stops here
        backoff = Math.min(backoff * 2, WATCH_BACKOFF_MAX_MS)
      }
      // Clear only if still the active watcher — a later re-watch may have replaced this entry.
      if (watchers.get(accountId) === entry) watchers.delete(accountId)
    })()
  }

  const stopWatch = (accountId: number): boolean => {
    const entry = watchers.get(accountId)
    if (!entry) return false
    // Abort resolves watchFolder's wait; the runner's finally logs the connection out.
    entry.controller.abort()
    return true
  }

  // #86: OS wake / network restore. A slept or dropped socket can stay half-open (no clean
  // 'close') until a slow TCP timeout, and a watcher mid-backoff won't retry until its wait
  // ends — either way push is stalled. Re-arm proactively: abort the stale runner (its finally
  // logs the old connection out) and start a fresh one at once. Deleting before startWatch
  // sidesteps its has() dedupe; the aborted runner's tail sees a different entry and won't touch
  // the new one (same entry-replacement the re-watch path already relies on).
  const rearmWatchers = (): void => {
    for (const accountId of [...watchers.keys()]) {
      const entry = watchers.get(accountId)
      if (!entry) continue
      entry.controller.abort()
      watchers.delete(accountId)
      startWatch(accountId)
    }
  }

  // #29: fetch a message's body on demand when the reading pane opens it. The heavy lifting
  // (FETCH BODY[], MIME parse, attachment write-out) is #80's ensureBody — this only opens a
  // short-lived connection (under the per-account cap) and selects the message's folder for it.
  const fetchBody = async (messageId: number): Promise<void> => {
    const message = deps.dao.messages.get(messageId)
    if (!message || message.body_fetched || message.uid == null) return // already cached / no UID → nothing to open
    const account = deps.dao.accounts.get(message.account_id)
    const folder = deps.dao.folders.get(message.folder_id)
    if (!account || !folder) return

    // Wait on a permit with a never-aborting signal: a UI-triggered open has no cancel seam, and
    // the limiter waits (FIFO) rather than rejecting, so this simply queues behind sweep/watch.
    const release = await connLimiter.acquire(account.id, NEVER_ABORT)
    if (!release) return
    let client: Awaited<ReturnType<typeof openImap>> | undefined
    try {
      client = await openConn(account, deps.store)
      // ensureBody's fetchOne needs the mailbox open (like the sweep's #78 fetch); read-only —
      // opening a body must never implicitly mark it \Seen (that's #32's explicit read action).
      await client.mailboxOpen(folder.name, { readOnly: true })
      try {
        await runEnsureBody(
          client as unknown as BodyClient,
          deps.dao,
          deps.attachmentStore,
          message
        )
      } finally {
        await client.mailboxClose()
      }
    } finally {
      if (client) {
        try {
          await client.logout()
        } catch {
          client.close()
        }
      }
      release() // free the account's connection permit
    }
  }

  // #230: the raw RFC 822 source for .eml export. Same connection choreography as fetchBody
  // (short-lived, read-only, under the per-account cap) but always fetching — the cached parsed
  // body is not the bytes we want, and export must work whether or not the body was ever opened.
  const fetchRawSource = async (messageId: number): Promise<Buffer | null> => {
    const message = deps.dao.messages.get(messageId)
    if (!message || message.uid == null) return null // drafts / never-synced rows have no server bytes
    const account = deps.dao.accounts.get(message.account_id)
    const folder = deps.dao.folders.get(message.folder_id)
    if (!account || !folder) return null

    const release = await connLimiter.acquire(account.id, NEVER_ABORT)
    if (!release) return null
    let client: Awaited<ReturnType<typeof openImap>> | undefined
    try {
      client = await openConn(account, deps.store)
      await client.mailboxOpen(folder.name, { readOnly: true })
      try {
        const fetched = await client.fetchOne(message.uid, { source: true }, { uid: true })
        return (fetched && 'source' in fetched ? fetched.source : null) ?? null
      } finally {
        await client.mailboxClose()
      }
    } catch (error) {
      logger.error(`[sync] raw fetch for message ${messageId} failed:`, error)
      return null
    } finally {
      if (client) {
        try {
          await client.logout()
        } catch {
          client.close()
        }
      }
      release()
    }
  }

  // #158: reply/forward addressing for the composer. The row has only `from` + a `to` snapshot, so
  // Reply All needs the original's cc + reply-to dofetched from its ENVELOPE (a light header-only
  // fetch, no body download). Offline / no-UID / any fetch failure degrades to the stored row — a
  // reply must never be blocked by connectivity — so this resolves as long as the row still exists.
  const fetchReplyContext = async (messageId: number): Promise<ReplyContext | null> => {
    const message = deps.dao.messages.get(messageId)
    if (!message) return null
    const account = deps.dao.accounts.get(message.account_id)
    const folder = deps.dao.folders.get(message.folder_id)
    if (!account || !folder) return null
    // No server UID (draft / never-synced): nothing to fetch — build from the row alone.
    if (message.uid == null) return mergeReplyContext(message, account, null)

    const release = await connLimiter.acquire(account.id, NEVER_ABORT)
    if (!release) return mergeReplyContext(message, account, null)
    let client: Awaited<ReturnType<typeof openImap>> | undefined
    try {
      client = await openConn(account, deps.store)
      await client.mailboxOpen(folder.name, { readOnly: true })
      try {
        const fetched = await (client as unknown as EnvelopeClient).fetchOne(
          message.uid,
          REPLY_ENVELOPE_QUERY,
          { uid: true }
        )
        return mergeReplyContext(message, account, fetched ? (fetched.envelope ?? null) : null)
      } finally {
        await client.mailboxClose()
      }
    } catch (error) {
      // A dofetch failure (offline, auth lapse, gone from server) must not block replying — fall
      // back to the stored row (accurate To, no fresh Cc). The composer opens either way.
      logger.error(`[sync] reply-context fetch failed for message ${messageId}:`, error)
      return mergeReplyContext(message, account, null)
    } finally {
      if (client) {
        try {
          await client.logout()
        } catch {
          client.close()
        }
      }
      release() // free the account's connection permit
    }
  }

  // #159: save a composed message as a draft — build its MIME (no send) and IMAP-APPEND it with the
  // \Draft flag to the account's Drafts folder, then kick a sweep so it lands in the drafts feed.
  // Expected failures are data (SaveDraftResult), never a throw — the composer shows why.
  const saveDraft = async (
    accountId: number,
    message: ComposedMessage
  ): Promise<SaveDraftResult> => {
    const account = deps.dao.accounts.get(accountId)
    if (!account) return { ok: false, message: `Unknown account ${accountId}` }
    const folder = deps.dao.folders.getByRole(accountId, 'drafts')
    if (!folder) return { ok: false, message: 'No Drafts folder has synced for this account yet.' }

    let mime: Buffer
    try {
      mime = await buildMimeMessage(account, message)
    } catch (error) {
      return { ok: false, message: (error as Error)?.message ?? String(error) }
    }

    const release = await connLimiter.acquire(accountId, NEVER_ABORT)
    if (!release) return { ok: false, message: 'Could not open a connection.' }
    let client: Awaited<ReturnType<typeof openImap>> | undefined
    try {
      client = await openConn(account, deps.store)
      // APPEND is a standalone command — no mailboxOpen needed; the \Draft flag marks it a draft.
      await (client as unknown as AppendClient).append(folder.name, mime, ['\\Draft'], new Date())
      start(accountId) // sweep so the appended draft syncs into the drafts feed
      return { ok: true }
    } catch (error) {
      logger.error(`[sync] draft save failed for account ${accountId}:`, error)
      return { ok: false, message: (error as Error)?.message ?? String(error) }
    } finally {
      if (client) {
        try {
          await client.logout()
        } catch {
          client.close()
        }
      }
      release()
    }
  }

  // #159: delete a stored draft — expunge it from the server's Drafts folder and drop the local row.
  // Best-effort and idempotent: a gone/never-synced draft clears locally with no connection; a server
  // failure leaves the row for a later sync to reconcile. Never throws (send/save fire-and-forget it).
  const deleteDraft = async (messageId: number): Promise<void> => {
    const message = deps.dao.messages.get(messageId)
    if (!message) return
    const account = deps.dao.accounts.get(message.account_id)
    const folder = deps.dao.folders.get(message.folder_id)
    // Orphaned locally (account/folder gone) or never synced (no server UID) → just drop the row.
    if (!account || !folder || message.uid == null) {
      deps.dao.messages.remove(messageId)
      return
    }

    const release = await connLimiter.acquire(account.id, NEVER_ABORT)
    if (!release) return
    let client: Awaited<ReturnType<typeof openImap>> | undefined
    try {
      client = await openConn(account, deps.store)
      const rw = client as unknown as DeleteClient
      await rw.mailboxOpen(folder.name) // read-write (not EXAMINE) — an expunge needs write access
      try {
        await rw.messageDelete(String(message.uid), { uid: true })
      } finally {
        await rw.mailboxClose()
      }
      deps.dao.messages.remove(messageId) // drop the local row only after the server expunge succeeds
    } catch (error) {
      // Offline / auth lapse: keep the row so a later sync reconciles (offline queue is #31).
      logger.error(`[sync] draft delete failed for message ${messageId}:`, error)
    } finally {
      if (client) {
        try {
          await client.logout()
        } catch {
          client.close()
        }
      }
      release()
    }
  }

  // #32/#35: the outbox's IMAP-STORE executor for a queued read/star change (`applyFlags`) or a Gmail
  // label change (`applyLabels`). Both open the folder read-write and STORE add/remove deltas on the
  // UID; the only difference is imapflow's `useLabels`, which targets X-GM-LABELS instead of flags.
  // Unlike the draft ops this *throws* on any failure so the outbox retries; a give-up is harmless —
  // the #83 sweep is server-of-truth (it re-captures both flags and labels).
  const runStore = async (
    accountId: number,
    change: FlagChange,
    useLabels: boolean
  ): Promise<void> => {
    const account = deps.dao.accounts.get(accountId)
    if (!account) throw new Error(`Unknown account ${accountId}`)

    const release = await connLimiter.acquire(accountId, NEVER_ABORT)
    if (!release) throw new Error('Could not open a connection.') // surfaces as a transient retry
    let client: Awaited<ReturnType<typeof openImap>> | undefined
    try {
      client = await openConn(account, deps.store)
      const rw = client as unknown as FlagStoreClient
      await rw.mailboxOpen(change.folder) // read-write (not EXAMINE) — a STORE needs write access
      const uid = String(change.uid)
      const opts = { uid: true, useLabels } as const
      try {
        if (change.add.length > 0) await rw.messageFlagsAdd(uid, change.add, opts)
        if (change.remove.length > 0) await rw.messageFlagsRemove(uid, change.remove, opts)
      } finally {
        await rw.mailboxClose()
      }
    } finally {
      if (client) {
        try {
          await client.logout()
        } catch {
          client.close()
        }
      }
      release()
    }
  }
  const applyFlags = (accountId: number, change: FlagChange): Promise<void> =>
    runStore(accountId, change, false)
  // #35: a LabelChange is structurally a FlagChange (folder/uid/add/remove) — the add/remove strings
  // are Gmail label names, delivered with `useLabels` so imapflow STOREs X-GM-LABELS.
  const applyLabels = (accountId: number, change: LabelChange): Promise<void> =>
    runStore(accountId, change, true)

  // #32: the outbox's IMAP-MOVE executor for a queued delete/archive/move. An in-account move is a
  // single atomic MOVE (below); a cross-account one has no MOVE (different servers) and delegates to
  // the copy-then-delete saga. Mirrors applyFlags — *throws* on any failure so the outbox retries.
  const applyMove = async (accountId: number, change: MoveChange): Promise<void> => {
    // Cross-account (#32.3): the only thing that distinguishes it is a target on another account.
    if (change.targetAccountId != null && change.targetAccountId !== accountId) {
      return applyCrossMove(accountId, change.targetAccountId, change)
    }

    const account = deps.dao.accounts.get(accountId)
    if (!account) throw new Error(`Unknown account ${accountId}`)

    const release = await connLimiter.acquire(accountId, NEVER_ABORT)
    if (!release) throw new Error('Could not open a connection.') // surfaces as a transient retry
    let client: Awaited<ReturnType<typeof openImap>> | undefined
    try {
      client = await openConn(account, deps.store)
      const rw = client as unknown as MoveClient
      await rw.mailboxOpen(change.sourceFolder) // read-write (not EXAMINE) — a MOVE expunges the source
      try {
        await rw.messageMove(String(change.uid), change.targetFolder, { uid: true })
      } finally {
        await rw.mailboxClose()
      }
    } finally {
      if (client) {
        try {
          await client.logout()
        } catch {
          client.close()
        }
      }
      release()
    }
  }

  // #35: folder CRUD executors. Each is a standalone IMAP mailbox command (no SELECT), so this shared
  // runner just opens a pooled connection, runs the one command, and cleans up. *Throws* on failure
  // (bad name, ALREADYEXISTS, can't-delete-INBOX) so the folder service surfaces it to the user —
  // unlike the fire-and-forget draft ops, a folder action is a direct user request that must report back.
  const runFolderAdmin = async (
    accountId: number,
    run: (client: MailboxAdminClient) => Promise<unknown>
  ): Promise<void> => {
    const account = deps.dao.accounts.get(accountId)
    if (!account) throw new Error(`Unknown account ${accountId}`)

    const release = await connLimiter.acquire(accountId, NEVER_ABORT)
    if (!release) throw new Error('Could not open a connection.')
    let client: Awaited<ReturnType<typeof openImap>> | undefined
    try {
      client = await openConn(account, deps.store)
      await run(client as unknown as MailboxAdminClient)
    } finally {
      if (client) {
        try {
          await client.logout()
        } catch {
          client.close()
        }
      }
      release()
    }
  }
  const createFolder = (accountId: number, name: string): Promise<void> =>
    runFolderAdmin(accountId, (c) => c.mailboxCreate(name))
  const renameFolder = (accountId: number, path: string, newPath: string): Promise<void> =>
    runFolderAdmin(accountId, (c) => c.mailboxRename(path, newPath))
  const deleteFolder = (accountId: number, name: string): Promise<void> =>
    runFolderAdmin(accountId, (c) => c.mailboxDelete(name))

  // #32.3: move a message to a folder on a *different* account. Folders on different servers can't be
  // MOVEd, so this is a three-step saga: fetch the source's full RFC822 → APPEND it to the target →
  // DELETE it from the source. The order is load-bearing for no-data-loss: APPEND before DELETE means
  // a failed append leaves the source copy intact (retried later), and a failure between them at worst
  // duplicates (both copies exist), never loses the message. Two connections — one permit per account
  // (separate per-account semaphores) — held only as long as each is needed. *Throws* on any failure
  // so the outbox retries.
  const applyCrossMove = async (
    sourceAccountId: number,
    targetAccountId: number,
    change: MoveChange
  ): Promise<void> => {
    const source = deps.dao.accounts.get(sourceAccountId)
    const target = deps.dao.accounts.get(targetAccountId)
    if (!source || !target) throw new Error('Unknown account for cross-account move')

    const srcRelease = await connLimiter.acquire(sourceAccountId, NEVER_ABORT)
    if (!srcRelease) throw new Error('Could not open a source connection.')
    let srcClient: Awaited<ReturnType<typeof openImap>> | undefined
    let tgtRelease: (() => void) | null = null
    let tgtClient: Awaited<ReturnType<typeof openImap>> | undefined
    try {
      srcClient = await openConn(source, deps.store)
      const src = srcClient as unknown as CrossMoveSourceClient
      await src.mailboxOpen(change.sourceFolder) // read-write — we expunge it after the copy lands
      const fetched = await src.fetchOne(change.uid, { source: true }, { uid: true })
      if (!fetched || !fetched.source) {
        throw new Error(`Message ${change.uid} not found in ${change.sourceFolder}`)
      }

      // Only now take the target's permit — hold the two accounts' connections overlapping for the
      // minimum window (just the APPEND), not across the whole fetch.
      tgtRelease = await connLimiter.acquire(targetAccountId, NEVER_ABORT)
      if (!tgtRelease) throw new Error('Could not open a target connection.')
      tgtClient = await openConn(target, deps.store)
      // APPEND is a standalone command (no mailboxOpen); the target's next sweep re-materializes the
      // row with its new UID. ponytail: flags reset (empty []) — a message crossing into another
      // account reads as a fresh arrival there, and preserving \Seen/\Flagged would need a second
      // FETCH FLAGS on the source. Carry them over only if losing read-state on a move is reported.
      await (tgtClient as unknown as AppendClient).append(
        change.targetFolder,
        fetched.source,
        [],
        new Date()
      )

      // Copy landed → expunge the source. A failure here leaves a duplicate, not a loss.
      await src.messageDelete(String(change.uid), { uid: true })
    } finally {
      if (tgtClient) {
        try {
          await tgtClient.logout()
        } catch {
          tgtClient.close()
        }
      }
      if (tgtRelease) tgtRelease()
      if (srcClient) {
        try {
          await srcClient.logout()
        } catch {
          srcClient.close()
        }
      }
      srcRelease()
    }
  }

  return {
    start,
    cancel(accountId: number): boolean {
      const controller = controllers.get(accountId)
      if (!controller) return false
      controller.abort()
      disarmPop3Poll(accountId) // #91: a cancelled pop3 account stops polling
      const queued = queue.indexOf(accountId)
      if (queued !== -1) {
        // Never started → its runOne (and cleanup) won't fire; drop it here.
        queue.splice(queued, 1)
        controllers.delete(accountId)
      }
      return true
    },
    watch: startWatch,
    unwatch: stopWatch,
    rearmWatchers,
    fetchBody,
    fetchRawSource,
    fetchReplyContext,
    saveDraft,
    deleteDraft,
    applyFlags,
    applyLabels,
    applyMove,
    createFolder,
    renameFolder,
    deleteFolder
  }
}
