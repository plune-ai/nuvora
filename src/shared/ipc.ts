/**
 * Cross-process contract for IPC.
 *
 * Lives in `src/shared` because the same channel names and payload types must be
 * referenced from three processes — main (`ipcMain.handle` / `webContents.send`),
 * preload (`ipcRenderer` bridge) and, transitively, the renderer. This module is
 * the single source of truth that keeps the boundaries in sync.
 *
 * Keep this module free of `electron`, Node and DOM imports: it is compiled into
 * every target (node + web).
 */

/** IPC channel names. Reference these constants instead of bare strings. */
export const IpcChannel = {
  /** Request/response: renderer asks main for static app/runtime facts. */
  GetInfo: 'app:getInfo',
  /** Push (main → renderer): new message(s) arrived for an account. */
  MailNew: 'mail:new'
} as const

/** Union of all known IPC channel names. */
export type IpcChannelName = (typeof IpcChannel)[keyof typeof IpcChannel]

/** App/runtime facts the renderer may show (e.g. an about box). */
export interface AppInfo {
  appVersion: string
  electronVersion: string
  /** `process.platform` value (kept a plain string — this module is Node/DOM-free). */
  platform: string
}

/**
 * Payload for {@link IpcChannel.MailNew}.
 *
 * ponytail: provisional shape — enough to wire the push pipe end to end. The final
 * new-mail envelope is owned by the sync issues (#79 parse/upsert, #85 IMAP IDLE);
 * widen it there rather than guessing the full message model now.
 */
export interface MailNewEvent {
  accountId: string
  /** How many new messages the sync just surfaced. */
  count: number
}

/**
 * Request/response contract: channel → `{ request, response }`.
 *
 * Drives the typed `invoke` on the renderer side and `handle` on the main side.
 * Keys mirror the request/response entries of {@link IpcChannel}.
 */
export interface IpcRequestMap {
  'app:getInfo': { request: void; response: AppInfo }
}

/**
 * Push contract: channel → payload sent from main to the renderer.
 *
 * Keys mirror the push entries of {@link IpcChannel}.
 */
export interface IpcEventMap {
  'mail:new': MailNewEvent
}
