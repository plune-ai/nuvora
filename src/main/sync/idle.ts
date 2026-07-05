/**
 * Live push watcher over IMAP IDLE (#85).
 *
 * Once a folder is synced, polling for new mail wastes round-trips — IMAP IDLE lets the
 * server *push* instead. `watchFolder` opens one folder read-only and hands the connection
 * to imapflow's auto-IDLE (on by default: after a mailbox is SELECTED and the connection
 * falls idle, imapflow issues `IDLE` and re-enters it after every break). Server pushes then
 * surface as events, which we translate into a single `onActivity` callback:
 *
 *  - **`'exists'`** — the mailbox message count changed. A *rise* (`count > prevCount`) is new
 *    mail; a fall is an expunge, already reported by `'expunge'`, so we ignore it here.
 *  - **`'expunge'`** — a message was removed.
 *
 * The caller (the sync manager) turns one `onActivity` into an incremental catch-up pass, which
 * already handles both new mail (#83) and deletions (#84) — so this module deliberately does not
 * fetch or touch the DB. It is pure event plumbing over a structural client (`ImapFlow` satisfies
 * it), unit-tested with a fake emitter and no socket.
 *
 * Lifecycle: the returned promise stays pending — holding the folder in IDLE — until the caller's
 * `signal` aborts or the connection emits `'close'` (a dropped socket; reconnect/backoff is #86).
 * Every listener is detached on the way out, since the manager reuses `openImap` connections.
 * Running IDLE on its own dedicated connection (the manager's job) keeps it from blocking the
 * command connection the sync loop drives.
 */
import type { ExistsEvent, ExpungeEvent } from 'imapflow'

import type { FolderClient } from './folders'

/** The IMAP surface an IDLE watch drives; `ImapFlow` (an EventEmitter) satisfies it. */
export interface WatchClient extends FolderClient {
  on(event: 'exists', listener: (e: ExistsEvent) => void): unknown
  on(event: 'expunge', listener: (e: ExpungeEvent) => void): unknown
  on(event: 'close', listener: () => void): unknown
  removeListener(event: 'exists', listener: (e: ExistsEvent) => void): unknown
  removeListener(event: 'expunge', listener: (e: ExpungeEvent) => void): unknown
  removeListener(event: 'close', listener: () => void): unknown
}

/** What woke the watch — a folder gained mail (`exists`) or lost one (`expunge`). */
export interface WatchActivity {
  path: string
  reason: 'exists' | 'expunge'
}

export interface WatchOptions {
  /** Folder to hold in IDLE. Defaults to `INBOX` — the one folder that must feel instant. */
  folder?: string
  /** Ends the watch at the next event/abort; the connection is left for the caller to close. */
  signal?: AbortSignal
  /** Called once per relevant server push. The manager debounces via its start() dedupe. */
  onActivity: (activity: WatchActivity) => void
}

/**
 * Open `folder` read-only and keep it in IDLE, invoking `onActivity` on each `'exists'` (new
 * mail) / `'expunge'` (deletion) push, until `signal` aborts or the connection closes. Resolves
 * when the watch ends; never rejects for a normal stop. See the module header for the model.
 */
export async function watchFolder(client: WatchClient, opts: WatchOptions): Promise<void> {
  const { signal, onActivity } = opts
  const folder = opts.folder ?? 'INBOX'
  if (signal?.aborted) return

  await client.mailboxOpen(folder, { readOnly: true })

  // Resolve once — from an abort, a 'close', whichever comes first.
  let stop!: () => void
  const stopped = new Promise<void>((resolve) => {
    stop = resolve
  })

  const onExists = (e: ExistsEvent): void => {
    // A rise means new mail; a fall is an expunge that 'expunge' already reported.
    if (e.count > e.prevCount) onActivity({ path: e.path, reason: 'exists' })
  }
  const onExpunge = (e: ExpungeEvent): void => {
    onActivity({ path: e.path, reason: 'expunge' })
  }
  const onClose = (): void => stop()

  client.on('exists', onExists)
  client.on('expunge', onExpunge)
  client.on('close', onClose)
  signal?.addEventListener('abort', stop, { once: true })

  try {
    await stopped
  } finally {
    client.removeListener('exists', onExists)
    client.removeListener('expunge', onExpunge)
    client.removeListener('close', onClose)
    signal?.removeEventListener('abort', stop)
  }
}
