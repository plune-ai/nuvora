/**
 * XOAUTH2-authenticated IMAP/SMTP for OAuth accounts (#25).
 *
 * Builds `imapflow` / `nodemailer` clients that log in with a SASL XOAUTH2 access
 * token (from the AuthProvider) instead of a password, and a `verifyOAuthConnection`
 * that probes both — the OAuth analogue of the password-path `probe.ts`. On an
 * authentication failure a leg force-refreshes the token and retries exactly once, so
 * a token that expired mid-use recovers without user action.
 *
 * Transports and the token calls are injected, so the verify logic (retry, error
 * mapping) is unit-tested with no real sockets, network or Electron.
 *
 * Out of scope (own issues): the live sync engine that keeps connections open and
 * single-flights refreshes across many operations (#26).
 */

import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import type { ConnectionTestResult, ServerProbe } from '@shared/ipc'
import type { Account } from '@main/db/models'
import type { SecretStore } from './secrets'
import { getAccessToken, forceRefresh, type AccessToken } from './auth-provider'

export type { AccessToken }

/** Cap how long a bad host/port can stall a leg (mirrors probe.ts). */
const CONNECT_TIMEOUT_MS = 10_000

export interface OAuthConnectDeps {
  getAccessToken?: typeof getAccessToken
  forceRefresh?: typeof forceRefresh
  connectImap?: (account: Account, token: AccessToken) => Promise<void>
  verifySmtp?: (account: Account, token: AccessToken) => Promise<void>
}

async function realConnectImap(account: Account, token: AccessToken): Promise<void> {
  const client = new ImapFlow({
    host: account.imap_host ?? '', // OAuth accounts always have hosts set at onboarding;
    port: account.imap_port ?? 0, // a null here is a malformed row → connect fails as data.
    secure: !!account.imap_secure,
    auth: { user: token.user, accessToken: token.accessToken },
    logger: false,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS
  })
  try {
    await client.connect()
  } finally {
    await client.logout().catch(() => client.close())
  }
}

async function realVerifySmtp(account: Account, token: AccessToken): Promise<void> {
  const transport = nodemailer.createTransport({
    host: account.smtp_host ?? '',
    port: account.smtp_port ?? 0,
    secure: !!account.smtp_secure,
    auth: { type: 'OAuth2', user: token.user, accessToken: token.accessToken },
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS
  })
  try {
    await transport.verify()
  } finally {
    transport.close()
  }
}

const DEFAULT_DEPS: Required<OAuthConnectDeps> = {
  getAccessToken,
  forceRefresh,
  connectImap: realConnectImap,
  verifySmtp: realVerifySmtp
}

/**
 * An authentication failure worth a token refresh: imapflow surfaces
 * `authenticationFailed` / `AUTHENTICATIONFAILED`; a nodemailer SMTP auth reject is
 * `responseCode` 535 / `code: 'EAUTH'`. Host/network errors are NOT auth failures.
 */
export function isAuthError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { authenticationFailed?: unknown; code?: unknown; responseCode?: unknown }
  return (
    !!e.authenticationFailed ||
    e.code === 'AUTHENTICATIONFAILED' ||
    e.code === 'EAUTH' ||
    e.responseCode === 535
  )
}

/** Run a leg with a valid token; on an auth failure, force-refresh and retry once. */
async function withRefreshRetry(
  account: Account,
  store: SecretStore,
  deps: Required<OAuthConnectDeps>,
  run: (token: AccessToken) => Promise<void>
): Promise<void> {
  const token = await deps.getAccessToken(account, store)
  try {
    await run(token)
  } catch (err) {
    if (!isAuthError(err)) throw err // host/network — surfaced without a refresh
    const fresh = await deps.forceRefresh(account, store)
    await run(fresh) // exactly one retry
  }
}

/**
 * Probe IMAP + SMTP for an OAuth account with XOAUTH2, concurrently; both outcomes are
 * data ({@link ServerProbe}), never a thrown error. Each leg refresh-retries on auth
 * failure. The template the sync engine (#26) will consume for live connections.
 *
 * ponytail: if the token is expired, the two legs may both refresh concurrently (last
 * `store.set` wins) — harmless for a one-shot verify. Single-flight refresh is #26's
 * concern, when connections are long-lived.
 */
export async function verifyOAuthConnection(
  account: Account,
  store: SecretStore,
  deps: OAuthConnectDeps = {}
): Promise<ConnectionTestResult> {
  const d: Required<OAuthConnectDeps> = { ...DEFAULT_DEPS, ...deps }
  const [imap, smtp] = await Promise.all([
    toProbe(withRefreshRetry(account, store, d, (t) => d.connectImap(account, t))),
    toProbe(withRefreshRetry(account, store, d, (t) => d.verifySmtp(account, t)))
  ])
  return { imap, smtp }
}

function toProbe(run: Promise<void>): Promise<ServerProbe> {
  return run.then(
    (): ServerProbe => ({ ok: true }),
    (err: unknown): ServerProbe => ({ ok: false, code: errorCode(err), message: errorMessage(err) })
  )
}

function errorCode(err: unknown): string {
  if (isAuthError(err)) return 'AUTH'
  if (err && typeof err === 'object') {
    const e = err as { code?: unknown }
    if (typeof e.code === 'string') return e.code
  }
  return 'PROBE_FAILED'
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
