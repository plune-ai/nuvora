/**
 * Offline outbox for outbound mail (#31): every send is persisted to `outbox_queue` first, so a
 * message is never lost to a dropped connection, then delivery is attempted and replayed with
 * backoff until it lands.
 *
 * Scope note: this slice wraps *sending* only. Queueing flag/move/delete operations (and the
 * server-is-truth read-state conflict resolution) ride with the mailbox-actions issue (#32); the
 * `type` column already allows `'move'|'delete'|'flag'`, so those enqueue paths slot in later with
 * no schema change. The engine here is generic — a background `drain()` over pending rows — so
 * extending it to other op types is adding a branch in `sendOnce`, not a new mechanism.
 *
 * Delivery is a standalone SMTP transport (`send.ts`), independent of the IMAP connection pool the
 * sync manager owns, so the outbox is a plain module rather than living on the manager.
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
  /** Injected for tests (a fake clock). Defaults to a self-unref'ing `setTimeout` (never blocks exit). */
  schedule?: (fn: () => void, ms: number) => void
}

export interface Outbox {
  /**
   * Persist a composed message and try to deliver it immediately. Delivered → `queued:false` with
   * the recipients; a transient failure → `queued:true` (it replays with backoff); a hard failure →
   * `ok:false` and the row is dropped (the composer keeps the draft to fix and resend).
   */
  enqueueAndSend(accountId: number, message: ComposedMessage): Promise<SendMessageResult>
  /**
   * Replay the queue: attempt every pending row once, reschedule a backoff retry if any remain.
   * `resetBackoff` restarts the exponential wait from scratch — call it when connectivity was just
   * restored (OS wake / network online) so a long-backed-off queue retries at once, like #86 re-arm.
   */
  drain(opts?: { resetBackoff?: boolean }): Promise<void>
}

export function createOutbox(deps: OutboxDeps): Outbox {
  const { dao, store } = deps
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

  const emitCounts = (): void => {
    deps.emit({
      queued: dao.outbox.listByStatus('pending').length,
      sending: dao.outbox.listByStatus('sending').length,
      failed: dao.outbox.listByStatus('failed').length
    })
  }

  const parsePayload = (raw: string): ComposedMessage | null => {
    try {
      return JSON.parse(raw) as ComposedMessage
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

  /** Attempt one queued row and apply the background retry policy (transient retries, hard fails). */
  const processRow = async (item: OutboxItem): Promise<void> => {
    const account = dao.accounts.get(item.account_id)
    if (!account) {
      // The account was deleted (FK cascade normally removes the row; defensive belt-and-braces).
      dao.outbox.update(item.id, { status: 'failed', last_error: 'account no longer exists' })
      emitCounts()
      return
    }
    const message = parsePayload(item.payload)
    if (!message) {
      dao.outbox.update(item.id, { status: 'failed', last_error: 'corrupt payload' })
      emitCounts()
      return
    }

    dao.outbox.update(item.id, { status: 'sending' })
    emitCounts()
    const attempt = await sendOnce(account, message)
    const attempts = item.attempts + 1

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

  // Startup recovery: a crash mid-send leaves a row stuck in `sending` that would never retry.
  // Reset those to `pending` so they replay. ponytail: at-least-once — a crash after the server
  // accepted but before we removed the row re-sends on retry; losing mail is worse than a rare dup.
  // Add Message-ID dedup only if duplicate deliveries are ever reported.
  for (const stuck of dao.outbox.listByStatus('sending')) {
    dao.outbox.update(stuck.id, { status: 'pending' })
  }

  return { enqueueAndSend, drain }
}
