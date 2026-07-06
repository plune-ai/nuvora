/**
 * Outbound SMTP transport: send one composed message for a stored account (#156, sub-issue of #30).
 *
 * The mirror image of the IMAP `openImap` (`sync/connection.ts`): both resolve the account's
 * SASL auth the same way — an OAuth account gets a fresh XOAUTH2 access token from the
 * AuthProvider (#25/#76), a password account uses the stored SecretStore password — and both
 * inject their client factory so the whole thing unit-tests with no real socket or Electron.
 *
 * Scope is deliberately just the transport. The compose UI + IPC trigger is #157, reply/forward
 * header threading is #158, drafts are #159, and wrapping a send in the offline `outbox_queue`
 * (retry/replay) is #31 — this module only turns (account, message) into an SMTP delivery and
 * classifies the failure for whoever drives it.
 */
import { createTransport } from 'nodemailer'
import type { Transporter, SendMailOptions } from 'nodemailer'
import type SMTPTransport from 'nodemailer/lib/smtp-transport'
import type { Address } from 'nodemailer/lib/mailer'
import type { Account } from '@main/db/models'
import type { SecretStore } from '@main/accounts/secrets'
import { getAccessToken } from '@main/accounts/auth-provider'

/** Mirror the connect timeouts used by the IMAP side (`sync/connection.ts`). */
const CONNECT_TIMEOUT_MS = 10_000

/**
 * A composed message, transport-agnostic on purpose: the renderer (#157) builds this and it
 * crosses IPC, so it must not leak nodemailer types. `to/cc/bcc` are plain address strings
 * (`"a@x.com"` or `"Name <a@x.com>"`). `from` is NOT here — it's the sending account's identity,
 * resolved from the {@link Account}, never chosen by the payload.
 */
export interface ComposedMessage {
  to: string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  text?: string
  html?: string
  attachments?: ComposedAttachment[]
}

/** A file or inline part to attach. `cid` marks an inline image referenced by `cid:` in the HTML. */
export interface ComposedAttachment {
  filename: string
  /** Read from disk (what the download/storage path gives us) … */
  path?: string
  /** … or supply the bytes directly. */
  content?: Buffer | string
  contentType?: string
  /** Content-ID for an inline image (`<img src="cid:...">`). */
  cid?: string
}

export interface SendResult {
  messageId: string
  accepted: string[]
  rejected: string[]
}

/**
 * Why a send failed, so the caller can decide policy: `auth` → re-authenticate (bad password,
 * expired/rejected token), `transient` → safe to retry later (network, timeout, 4xx greylisting),
 * `permanent` → do not retry blindly (bad recipient, message rejected, 5xx).
 */
export type SendErrorKind = 'auth' | 'transient' | 'permanent'

export class SendError extends Error {
  constructor(
    readonly kind: SendErrorKind,
    message: string,
    readonly cause?: unknown
  ) {
    super(message)
    this.name = 'SendError'
  }
}

export interface SendDeps {
  getAccessToken?: typeof getAccessToken
  createTransport?: (options: SMTPTransport.Options) => Transporter<SMTPTransport.SentMessageInfo>
}

/** Resolve the SMTP SASL auth for the account: XOAUTH2 token or stored password (mirrors buildAuth). */
async function buildSmtpAuth(
  account: Account,
  store: SecretStore,
  getToken: typeof getAccessToken
): Promise<SMTPTransport.Options['auth']> {
  if (account.auth_type === 'oauth2') {
    const token = await getToken(account, store)
    return { type: 'OAuth2', user: token.user, accessToken: token.accessToken }
  }
  const password = store.get(account.id)
  if (!password) throw new SendError('auth', `No stored password for account ${account.id}`)
  return { user: account.email, pass: password }
}

/** Map the app-level message to a nodemailer envelope. `from` is the account's own identity. */
function toMailOptions(account: Account, m: ComposedMessage): SendMailOptions {
  return {
    from: account.display_name
      ? { name: account.display_name, address: account.email }
      : account.email,
    to: m.to,
    cc: m.cc,
    bcc: m.bcc,
    subject: m.subject,
    text: m.text,
    html: m.html,
    attachments: m.attachments?.map((a) => ({
      filename: a.filename,
      path: a.path,
      content: a.content,
      contentType: a.contentType,
      cid: a.cid
    }))
  }
}

/** Network/connection-level nodemailer error codes that are worth retrying. */
const TRANSIENT_CODES = new Set([
  'ECONNECTION',
  'ETIMEDOUT',
  'ESOCKET',
  'EDNS',
  'ECONNRESET',
  'EAI_AGAIN'
])

/**
 * Bucket a nodemailer send failure into {@link SendErrorKind}. nodemailer tags SMTP errors with a
 * string `code` and (for server replies) a numeric `responseCode`; we key off both.
 * ponytail: heuristic by code/responseCode — widen the tables if a real provider misclassifies.
 */
function classifySendError(e: unknown): SendError {
  const err = (e ?? {}) as { code?: string; responseCode?: number; message?: string }
  const msg = err.message ?? 'SMTP send failed'
  const rc = err.responseCode
  if (err.code === 'EAUTH' || rc === 534 || rc === 535) return new SendError('auth', msg, e)
  if (
    (err.code && TRANSIENT_CODES.has(err.code)) ||
    (typeof rc === 'number' && rc >= 400 && rc < 500)
  )
    return new SendError('transient', msg, e)
  return new SendError('permanent', msg, e)
}

const addrString = (a: string | Address): string => (typeof a === 'string' ? a : a.address)

/**
 * Send one composed message for `account` over SMTP and return the accepted/rejected recipients.
 * Auth-resolution failures surface as {@link SendError} `'auth'`; delivery failures are classified
 * by {@link classifySendError}. The transport is always closed afterward.
 */
export async function sendMessage(
  account: Account,
  store: SecretStore,
  message: ComposedMessage,
  deps: SendDeps = {}
): Promise<SendResult> {
  const create = deps.createTransport ?? ((options) => createTransport(options))

  let auth: SMTPTransport.Options['auth']
  try {
    auth = await buildSmtpAuth(account, store, deps.getAccessToken ?? getAccessToken)
  } catch (e) {
    // A rejected token refresh (OAuthError) is fundamentally an auth failure too.
    throw e instanceof SendError ? e : new SendError('auth', (e as Error)?.message ?? String(e), e)
  }

  const transport = create({
    host: account.smtp_host ?? '',
    port: account.smtp_port ?? 0,
    secure: !!account.smtp_secure,
    // Never send credentials in the clear: on a submission port (587, secure:false) force the
    // STARTTLS upgrade so a stripped/downgraded connection fails instead of leaking. No-op on 465.
    requireTLS: true,
    auth,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS
  })
  try {
    const info = await transport.sendMail(toMailOptions(account, message))
    return {
      messageId: info.messageId,
      accepted: info.accepted.map(addrString),
      rejected: info.rejected.map(addrString)
    }
  } catch (e) {
    throw classifySendError(e)
  } finally {
    transport.close()
  }
}
