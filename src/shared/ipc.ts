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
  /** Request/response: resolve server settings from an email domain (#90). */
  AccountAutoconfig: 'account:autoconfig',
  /** Request/response: probe IMAP + SMTP login for a manual account (#20). */
  AccountTestConnection: 'account:testConnection',
  /** Request/response: persist a validated manual account (#20). */
  AccountAdd: 'account:add',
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

/** An IMAP or SMTP endpoint the user entered (or autoconfig resolved). */
export interface ServerConfig {
  host: string
  port: number
  /** Implicit TLS (IMAPS/SMTPS). In the DB this maps to imap_secure/smtp_secure (1|0). */
  secure: boolean
}

/**
 * What the onboarding form submits for a manual (password) account.
 *
 * `password` travels to main only for the live login probe and the safeStorage
 * stub — it is never written to the `accounts` row (secret persistence is #24/#72).
 */
export interface ManualAccountInput {
  email: string
  displayName?: string
  /** Login username; usually equal to `email`, but providers vary. */
  username: string
  password: string
  imap: ServerConfig
  smtp: ServerConfig
}

/** Outcome of probing a single server. Expected failures are data, not throws. */
export type ServerProbe = { ok: true } | { ok: false; code: string; message: string }

/** Result of {@link IpcChannel.AccountTestConnection}: one probe per server. */
export interface ConnectionTestResult {
  imap: ServerProbe
  smtp: ServerProbe
}

/** Result of {@link IpcChannel.AccountAdd}. Duplicate email is a data outcome. */
export type AddAccountResult =
  { ok: true; accountId: number } | { ok: false; code: string; message: string }

/**
 * Result of {@link IpcChannel.AccountAutoconfig}: server settings guessed from the
 * email domain, plus whether the provider mandates OAuth. The OAuth flow itself is
 * Sprint 1.2 — here we only surface the branch so the form can steer the user.
 */
export interface AutoconfigResult {
  found: boolean
  /** Where the settings came from: bundled table, Thunderbird ISPDB, or nothing. */
  source: 'builtin' | 'ispdb' | 'none'
  imap?: ServerConfig
  smtp?: ServerConfig
  /** Provider expects OAuth2 rather than a password (flow handled in #1.2). */
  oauthRequired: boolean
  /** Human-facing provider name when known (e.g. 'Gmail'). */
  displayName?: string
}

/**
 * Request/response contract: channel → `{ request, response }`.
 *
 * Drives the typed `invoke` on the renderer side and `handle` on the main side.
 * Keys mirror the request/response entries of {@link IpcChannel}.
 */
export interface IpcRequestMap {
  'app:getInfo': { request: void; response: AppInfo }
  'account:autoconfig': { request: { email: string }; response: AutoconfigResult }
  'account:testConnection': { request: ManualAccountInput; response: ConnectionTestResult }
  'account:add': { request: ManualAccountInput; response: AddAccountResult }
}

/**
 * Push contract: channel → payload sent from main to the renderer.
 *
 * Keys mirror the push entries of {@link IpcChannel}.
 */
export interface IpcEventMap {
  'mail:new': MailNewEvent
}
