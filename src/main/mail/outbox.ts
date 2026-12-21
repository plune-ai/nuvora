import { logger } from '@main/logger'
/**
 * Offline outbox for outbound operations (#31, #32): every send (and, since #32, every read/star
 * flag change) is persisted to `outbox_queue` first, so it is never lost to a dropped connection,
 * then delivery is attempted and replayed with backoff until it lands.
 *
 * `drain()` dispatches a row by its `type`: `'send'` delivers over SMTP (`send.ts`, standalone of
 * the IMAP pool — why the outbox is a plain module, not on the sync manager); `'flag'` runs an
 * injected IMAP STORE (`applyFlags`), `'move'` an injected IMAP MOVE (`applyMove`), and `'label'` an
 * injected X-GM-LABELS STORE (`applyLabels`, #35) — all provided by the manager which owns the
 * connection pool. Flag, move and label ops are best-effort: on give-up the row is dropped, not
 * `failed` — a lost flag/label is reconciled by the #83 CONDSTORE sweep (re-capturing X-GM-LABELS),
 * and a lost move simply leaves the server copy untouched (recovered on a full resync). None is lost
 * mail, so the `failed` count (the error indicator) stays about *mail that didn't send*.
 */
import type { Dao } from '@main/db/dao'
import type { OutboxItem } from '@main/db/models'
import type { SecretStore } from '@main/accounts/secrets'
import type { ComposedMessage, OutboxCounts, SendMessageResult } from '@shared/ipc'
import { sendMessage as realSendMessage, SendError, type SendResult } from './send'

/** Give-up threshold: a transient send retried this many times without success becomes `failed`. */
const MAX_SEND_ATTEMPTS = 5
/** First retry wait after a transient failure. */
const RETRY_BASE_MS = 5_000
/** Ceiling for the exponential retry backoff (mirrors the #86 push-reconnect cap). */
const RETRY_MAX_MS = 5 * 60_000

/** One SMTP delivery attempt, classified. Persistence policy is the caller's (differs by path). */
type Attempt =
  | { kind: 'sent'; result: SendResult }
  /** Worth retrying — offline / network blip. Stays in the outbox. */
  | { kind: 'transient'; message: string }
  /** Retrying won't help — bad credentials or a rejected recipient. */
  | { kind: 'hard'; errorKind: 'auth' | 'permanent'; message: string }

/**
 * A queued IMAP flag change (#32): STORE `add`/`remove` flags on `folder`'s message `uid`. The
 * folder path + UID (not the local row id) are stored so the op is self-contained — it still
 * applies after the local row is gone, and the sweep reconciles regardless.
 */
export interface FlagChange {
  /** IMAP folder path, e.g. `INBOX`. */
  folder: string
  uid: number
  /** IMAP flags to add, e.g. `['\\Seen']`. */
  add: string[]
  /** IMAP flags to remove. */
  remove: string[]
}

/**
 * A queued IMAP move (#32): relocate message `uid` from `sourceFolder` to `targetFolder`. Folder
 * paths (not the local row id) are stored so the op is self-contained — it still applies after the
 * caller optimistically dropped the local row, and the destination folder's next sweep re-creates
 * the row with its new server UID.
 *
 * Two flavours, both behind the same `'move'` type and executor (#32.2, #32.3):
 * - **In-account** (`targetAccountId` absent): a single atomic IMAP `MOVE` on one connection —
 *   delete → Trash, archive → Archive, or a move to any folder of the same account.
 * - **Cross-account** (`targetAccountId` set): the folders live on different servers, so there is no
 *   `MOVE`. The executor runs a fetch-source → APPEND-target → DELETE-source saga instead.
 */
export interface MoveChange {
  /** IMAP folder path the message currently lives in. */
  sourceFolder: string
  uid: number
  /** IMAP folder path to move it to (on the target account when cross-account). */
  targetFolder: string
  /**
   * Cross-account move only: the destination account id. Absent for an in-account move (the common
   * case) — its presence is exactly what selects the copy-then-delete path in the executor.
   */
  targetAccountId?: number
}

/**
 * A queued Gmail label change (#35): STORE `add`/`remove` X-GM-LABELS on `folder`'s message `uid`.
 * Same self-contained shape as {@link FlagChange} (folder path + UID, not the local row id — so it
 * still applies after the caller's optimistic local write, and the sweep reconciles regardless), but
 * the executor runs it through imapflow's `useLabels` so the strings are Gmail label *names*, not
 * IMAP flags.
 */
export interface LabelChange {
  /** IMAP folder path the message lives in, e.g. `INBOX`. */
  folder: string
  uid: number
  /** Gmail label names to add, e.g. `['Work']`. */
  add: string[]
  /** Gmail label names to remove. */
  remove: string[]
}

export interface OutboxDeps {
  dao: Dao
  store: SecretStore
  /** Push the rolled-up queue counts to the renderer's indicator. Injected so it can no-op with no window. */
  emit: (counts: OutboxCounts) => void
  /** Injected for tests. Defaults to the real SMTP {@link realSendMessage}. */
  sendMessage?: (
    account: NonNullable<ReturnType<Dao['accounts']['get']>>,
    store: SecretStore,
    message: ComposedMessage
  ) => Promise<SendResult>
  /**
   * Apply a queued IMAP flag change on a pooled connection (#32). Injected by the sync manager,
   * which owns the IMAP connection pool. Must throw on failure so the row is retried. Absent (a
   * send-only outbox) → `'flag'` rows can't drain and are dropped after the retry cap.
   */
  applyFlags?: (accountId: number, change: FlagChange) => Promise<void>
  /**
   * Apply a queued IMAP move on a pooled connection (#32). Injected by the sync manager. Must throw
   * on failure so the row is retried. Absent (a send-only outbox) → `'move'` rows drop after the cap.
   */
  applyMove?: (accountId: number, change: MoveChange) => Promise<void>
  /**
   * Apply a queued Gmail label change on a pooled connection (#35). Injected by the sync manager.
   * Must throw on failure so the row is retried. Absent (a send-only outbox) → `'label'` rows drop
   * after the cap. Best-effort like flag/move — the sweep re-captures X-GM-LABELS as server-of-truth.
   */
  applyLabels?: (accountId: number, change: LabelChange) => Promise<void>
  /** Injected for tests (a fake clock). Defaults to a self-unref'ing `setTimeout` (never blocks exit). */
  schedule?: (fn: () => void, ms: number) => void
  /** The clock, injected so scheduled-send tests run against a frozen time (#37). Defaults to `Date.now`. */
  now?: () => number
}

export interface Outbox {
  /**
   * Persist a composed message and try to deliver it immediately. Delivered → `queued:false` with
   * the recipients; a transient failure → `queued:true` (it replays with backoff); a hard failure →
   * `ok:false` and the row is dropped (the composer keeps the draft to fix and resend).
   */
  enqueueAndSend(accountId: number, message: ComposedMessage): Promise<SendMessageResult>
  /**
   * Queue a server-side flag change (read/star) and kick a drain (#32). Fire-and-forget: the local
   * row is already updated optimistically by the caller, so this only persists the IMAP STORE — it
   * delivers now when online, else queues and replays with the shared backoff.
   */
  enqueueFlag(accountId: number, change: FlagChange): void
  /**
   * Queue a server-side move (delete → Trash / archive) and kick a drain (#32). Fire-and-forget:
   * the caller already dropped the local row optimistically, so this only persists + delivers the
   * MOVE — it runs now when online, else queues and replays with the shared backoff.
   */
  enqueueMove(accountId: number, change: MoveChange): void
  /**
   * Queue a Gmail label add/remove and kick a drain (#35). Fire-and-forget, same contract as
   * {@link enqueueFlag}: the caller already updated the local `message_labels` optimistically, so
   * this only persists + delivers the X-GM-LABELS STORE — now when online, else queued with backoff.
   */
  enqueueLabel(accountId: number, change: LabelChange): void
  /**
   * Replay the queue: attempt every pending row once, reschedule a backoff retry if any remain.
   * `resetBackoff` restarts the exponential wait from scratch — call it when connectivity was just
   * restored (OS wake / network online) so a long-backed-off queue retries at once, like #86 re-arm.
   */
  drain(opts?: { resetBackoff?: boolean }): Promise<void>
  /**
   * Queue a message for delivery at `sendAt` (epoch ms) instead of now (#37). The row is persisted
   * as `'scheduled'`, which keeps it out of {@link drain} — and out of the retry-arming check at the
   * end of one — until {@link sweepScheduled} releases it. Returns the queue row id (the handle for
   * cancelling / editing) or null when the time is in the past or the account is unknown.
   */
  scheduleSend(accountId: number, message: ComposedMessage, sendAt: number): number | null
  /** Every message waiting to go out, soonest first (#37) — the "Scheduled" view. */
  listScheduled(): ScheduledSend[]
  /**
   * Drop a scheduled message and hand its content back, so the caller can reopen it in the composer
   * (editing = cancel + reopen). Returns null when the id isn't a scheduled row — including when it
   * has already been released for delivery, which is exactly when cancelling must not appear to work.
   */
  cancelScheduled(id: number): ScheduledSend | null
  /**
   * Release every scheduled message whose time has come: flip it to `'pending'` and drain. Returns
   * how many were released, so an idle tick can stay silent.
   */
  sweepScheduled(): Promise<number>
}

/** A queued message waiting for its send time (#37) — the row id is the cancel/edit handle. */
export interface ScheduledSend {
  id: number
  accountId: number
  /** Epoch ms it goes out. */
  sendAt: number
  message: ComposedMessage
}

export function createOutbox(deps: OutboxDeps): Outbox {
  const { dao, store } = deps
  const now = deps.now ?? Date.now
  const runSend = deps.sendMessage ?? ((a, s, m) => realSendMessage(a, s, m))
  const schedule =
    deps.schedule ??
    ((fn, ms): void => {
      const t = setTimeout(fn, ms)
      t.unref?.() // a pending retry must never keep the process (or a test runner) alive
    })

  let draining = false
  let retryArmed = false
  let backoff = RETRY_BASE_MS

  // The indicator is about outbound *mail*: only `'send'` rows count. Flag STOREs (#32) share the
  // queue for persistence + retry but are best-effort background (the #83 sweep reconciles them), so
  // they never light up the pill — a star toggled offline shouldn't read as "unsent mail".
  const countSends = (status: string): number =>
    dao.outbox.listByStatus(status).filter((i) => i.type === 'send').length
  const emitCounts = (): void => {
    deps.emit({
      queued: countSends('pending'),
      sending: countSends('sending'),
      failed: countSends('failed')
    })
  }

  const parsePayload = (raw: string): unknown => {
    try {
      return JSON.parse(raw)
    } catch {
      return null
    }
  }

  /** Deliver once and classify the failure; no DB writes (each caller applies its own policy). */
  const sendOnce = async (
    account: NonNullable<ReturnType<Dao['accounts']['get']>>,
    message: ComposedMessage
  ): Promise<Attempt> => {
    try {
      return { kind: 'sent', result: await runSend(account, store, message) }
    } catch (e) {
      if (e instanceof SendError) {
        if (e.kind === 'transient') return { kind: 'transient', message: e.message }
        return { kind: 'hard', errorKind: e.kind, message: e.message } // 'auth' | 'permanent'
      }
      const reason = e instanceof Error ? e.message : String(e)
      return { kind: 'hard', errorKind: 'permanent', message: reason }
    }
  }

  /** Apply one queued flag change (#32). Any failure is retriable — a flag never hard-fails; the
   *  sweep reconciles what we can't STORE, so we just retry a bounded number of times then drop. */
  const flagOnce = async (
    accountId: number,
    change: FlagChange
  ): Promise<{ ok: true } | { ok: false; message: string }> => {
    if (!deps.applyFlags) return { ok: false, message: 'no flag executor' } // prod always injects it
    try {
      await deps.applyFlags(accountId, change)
      return { ok: true }
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) }
    }
  }

  /** Apply one queued move (#32), same best-effort contract as {@link flagOnce}: any failure is
   *  retriable, and after the cap the row is dropped (the sweep re-syncs the source/destination). */
  const moveOnce = async (
    accountId: number,
    change: MoveChange
  ): Promise<{ ok: true } | { ok: false; message: string }> => {
    if (!deps.applyMove) return { ok: false, message: 'no move executor' } // prod always injects it
    try {
      await deps.applyMove(accountId, change)
      return { ok: true }
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) }
    }
  }

  /** Apply one queued label change (#35), same best-effort contract as {@link flagOnce}: any failure
   *  is retriable, and after the cap the row is dropped (the sweep re-captures X-GM-LABELS). */
  const labelOnce = async (
    accountId: number,
    change: LabelChange
  ): Promise<{ ok: true } | { ok: false; message: string }> => {
    if (!deps.applyLabels) return { ok: false, message: 'no label executor' } // prod always injects it
    try {
      await deps.applyLabels(accountId, change)
      return { ok: true }
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) }
    }
  }

  /** Terminal disposition for a row that can't even be attempted (account gone / corrupt payload):
   *  only a send is preserved as `failed` (never lose mail); best-effort ops (flag/move) are dropped,
   *  the #83 sweep reconciles what we couldn't apply. */
  const dropOrFail = (item: OutboxItem, reason: string): void => {
    if (item.type === 'send') dao.outbox.update(item.id, { status: 'failed', last_error: reason })
    else dao.outbox.remove(item.id)
    emitCounts()
  }

  /** Attempt one queued row and apply the background retry policy, dispatched by the op `type`. */
  const processRow = async (item: OutboxItem): Promise<void> => {
    const account = dao.accounts.get(item.account_id)
    // The account was deleted (FK cascade normally removes the row; defensive belt-and-braces).
    if (!account) return dropOrFail(item, 'account no longer exists')
    const payload = parsePayload(item.payload)
    if (payload == null) return dropOrFail(item, 'corrupt payload')

    dao.outbox.update(item.id, { status: 'sending' })
    emitCounts()
    const attempts = item.attempts + 1

    // Best-effort ops (#32, #35): a flag STORE, a move, or a Gmail label STORE. Same policy — retry a
    // bounded number of times, then DROP (never `failed`); the #83 sweep is server-of-truth and
    // reconciles a change that never landed, so a give-up is not lost mail.
    if (item.type === 'flag' || item.type === 'move' || item.type === 'label') {
      const outcome =
        item.type === 'flag'
          ? await flagOnce(item.account_id, payload as FlagChange)
          : item.type === 'label'
            ? await labelOnce(item.account_id, payload as LabelChange)
            : await moveOnce(item.account_id, payload as MoveChange)
      if (outcome.ok) dao.outbox.remove(item.id)
      else if (attempts < MAX_SEND_ATTEMPTS)
        dao.outbox.update(item.id, { status: 'pending', attempts, last_error: outcome.message })
      else {
        // Leave a trace: the user's action silently didn't reach the server until the next sweep.
        logger.warn(`[outbox] dropping ${item.type} after ${attempts} attempts: ${outcome.message}`)
        dao.outbox.remove(item.id)
      }
      emitCounts()
      return
    }

    const attempt = await sendOnce(account, payload as ComposedMessage)
    if (attempt.kind === 'sent') {
      dao.outbox.remove(item.id)
    } else if (attempt.kind === 'transient' && attempts < MAX_SEND_ATTEMPTS) {
      dao.outbox.update(item.id, { status: 'pending', attempts, last_error: attempt.message })
    } else {
      // Hard failure, or a transient past the attempt cap → give up. The message is preserved as a
      // `failed` row (visible in the indicator) rather than silently dropped — never lose mail.
      dao.outbox.update(item.id, { status: 'failed', attempts, last_error: attempt.message })
    }
    emitCounts()
  }

  const armRetry = (): void => {
    if (retryArmed) return // one timer in flight at a time; it re-drains every pending row
    retryArmed = true
    const wait = backoff
    backoff = Math.min(backoff * 2, RETRY_MAX_MS)
    // Returning the drain promise is a no-op under the real `setTimeout` (it ignores the return) but
    // lets a fake clock `await` the retry in tests. drain never rejects, so no unhandled rejection.
    schedule(() => {
      retryArmed = false
      return drain()
    }, wait)
  }

  async function drain(opts: { resetBackoff?: boolean } = {}): Promise<void> {
    if (opts.resetBackoff) backoff = RETRY_BASE_MS
    if (draining) return // single-flight: a concurrent trigger no-ops; the running pass sees new rows
    draining = true
    try {
      // Attempt every currently-pending row once. Re-query each round so rows enqueued mid-drain are
      // picked up, but `attempted` guarantees a just-failed row isn't retried without a backoff wait.
      const attempted = new Set<number>()
      for (;;) {
        const batch = dao.outbox.listByStatus('pending').filter((i) => !attempted.has(i.id))
        if (batch.length === 0) break
        for (const item of batch) {
          attempted.add(item.id)
          await processRow(item)
        }
      }
    } finally {
      draining = false
    }
    // Anything still pending is a transient failure awaiting retry → arm one backoff timer; a clean
    // (or only-failed) queue resets the wait so the next outage starts from the base interval.
    if (dao.outbox.listByStatus('pending').length > 0) armRetry()
    else backoff = RETRY_BASE_MS
  }

  const enqueueAndSend = async (
    accountId: number,
    message: ComposedMessage
  ): Promise<SendMessageResult> => {
    const account = dao.accounts.get(accountId)
    if (!account) return { ok: false, kind: 'permanent', message: `Unknown account ${accountId}` }

    // Persist directly as `sending` (we attempt at once) — no `pending` blip a concurrent drain
    // could grab. create→update are synchronous, so the row is `sending` before the first await.
    const id = dao.outbox.create({
      account_id: accountId,
      type: 'send',
      payload: JSON.stringify(message),
      status: 'sending'
    })
    emitCounts()

    const attempt = await sendOnce(account, message)
    if (attempt.kind === 'sent') {
      dao.outbox.remove(id)
      emitCounts()
      return {
        ok: true,
        messageId: attempt.result.messageId,
        accepted: attempt.result.accepted,
        rejected: attempt.result.rejected
      }
    }
    if (attempt.kind === 'transient') {
      // Offline / blip: keep it queued and arm the backoff retry, then tell the composer "queued".
      dao.outbox.update(id, { status: 'pending', attempts: 1, last_error: attempt.message })
      emitCounts()
      armRetry()
      return { ok: true, queued: true }
    }
    // Hard failure: drop the row (the composer still holds the draft) and surface the reason.
    dao.outbox.remove(id)
    emitCounts()
    return { ok: false, kind: attempt.errorKind, message: attempt.message }
  }

  const enqueueFlag = (accountId: number, change: FlagChange): void => {
    // Persist as `pending` (the caller already applied the change locally, so there's no synchronous
    // result to await), then kick a drain: delivers now if online, else queues with the backoff.
    dao.outbox.create({
      account_id: accountId,
      type: 'flag',
      payload: JSON.stringify(change),
      status: 'pending'
    })
    emitCounts()
    void drain()
  }

  const enqueueMove = (accountId: number, change: MoveChange): void => {
    // Same shape as enqueueFlag: the caller already dropped the local row, so persist as `pending`
    // and kick a drain — delivers the MOVE now if online, else queues with the shared backoff.
    dao.outbox.create({
      account_id: accountId,
      type: 'move',
      payload: JSON.stringify(change),
      status: 'pending'
    })
    emitCounts()
    void drain()
  }

  const enqueueLabel = (accountId: number, change: LabelChange): void => {
    // Same shape as enqueueFlag: the caller already updated message_labels optimistically, so persist
    // as `pending` and kick a drain — delivers the X-GM-LABELS STORE now if online, else queues.
    dao.outbox.create({
      account_id: accountId,
      type: 'label',
      payload: JSON.stringify(change),
      status: 'pending'
    })
    emitCounts()
    void drain()
  }

  // #37: scheduled send. The row carries its own delivery time and sits in `'scheduled'`, invisible
  // to drain() — including drain's "still pending → arm a retry" check, which would otherwise keep a
  // backoff timer armed for a message due next week. sweepScheduled is the only thing that releases it.
  const toScheduled = (item: OutboxItem): ScheduledSend | null => {
    const message = parsePayload(item.payload)
    if (message == null || item.send_at == null) return null
    return {
      id: item.id,
      accountId: item.account_id,
      sendAt: item.send_at,
      message: message as ComposedMessage
    }
  }

  const scheduleSend = (
    accountId: number,
    message: ComposedMessage,
    sendAt: number
  ): number | null => {
    if (!dao.accounts.get(accountId)) return null
    // Trust boundary, mirroring the snooze service (#36): a past or non-finite time would sit
    // scheduled until the next sweep and then fire "late but immediately", which reads as a bug.
    if (!Number.isFinite(sendAt) || sendAt <= now()) return null
    return dao.outbox.create({
      account_id: accountId,
      type: 'send',
      payload: JSON.stringify(message),
      status: 'scheduled',
      send_at: sendAt
    })
  }

  const listScheduled = (): ScheduledSend[] =>
    dao.outbox
      .listByStatus('scheduled')
      .map(toScheduled)
      .filter((s): s is ScheduledSend => s !== null)
      .sort((a, b) => a.sendAt - b.sendAt)

  const cancelScheduled = (id: number): ScheduledSend | null => {
    const item = dao.outbox.get(id)
    // Only a still-scheduled row can be cancelled: once the sweep flips it to `pending` it may
    // already be in flight, and "cancelled" would be a lie.
    if (!item || item.status !== 'scheduled') return null
    const scheduled = toScheduled(item)
    dao.outbox.remove(id)
    return scheduled
  }

  const sweepScheduled = async (): Promise<number> => {
    // `send_at ?? 0` releases a scheduled row that somehow lost its time (it can't be listed, so it
    // could never be cancelled either): sending it late beats leaving mail stuck forever.
    const due = dao.outbox.listByStatus('scheduled').filter((i) => (i.send_at ?? 0) <= now())
    if (due.length === 0) return 0
    // Hand them to the normal delivery path: `pending` + a drain is exactly what an offline send
    // does when it comes back, so retries, backoff and the failed-count indicator all apply.
    for (const item of due) dao.outbox.update(item.id, { status: 'pending' })
    emitCounts()
    await drain()
    return due.length
  }

  // Startup recovery: a crash mid-send leaves a row stuck in `sending` that would never retry.
  // Reset those to `pending` so they replay. ponytail: at-least-once — a crash after the server
  // accepted but before we removed the row re-sends on retry; losing mail is worse than a rare dup.
  // Add Message-ID dedup only if duplicate deliveries are ever reported.
  for (const stuck of dao.outbox.listByStatus('sending')) {
    dao.outbox.update(stuck.id, { status: 'pending' })
  }

  return {
    enqueueAndSend,
    enqueueFlag,
    enqueueMove,
    enqueueLabel,
    drain,
    scheduleSend,
    listScheduled,
    cancelScheduled,
    sweepScheduled
  }
}
