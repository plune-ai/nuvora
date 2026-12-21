import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import { connectPop3 } from '@main/pop3/client'
import type { ConnectionTestResult, ManualAccountInput, ServerProbe } from '@shared/ipc'

/**
 * Live login probe for a manual account (#20).
 *
 * Attempts a real IMAP login and an SMTP handshake with the entered credentials
 * so the user learns their settings are wrong *before* the account is saved. A
 * failed probe is an expected outcome (typo, bad password), so it comes back as
 * data — {@link ServerProbe} — never a thrown error.
 */

// Cap how long a bad host/port can stall the probe. The default IMAP/SMTP
// timeouts are minutes — far too long for an interactive form.
const CONNECT_TIMEOUT_MS = 10_000

/** Injected server calls so the probe can be unit-tested without real sockets. */
export interface ProbeDeps {
  connectImap(input: ManualAccountInput): Promise<void>
  verifySmtp(input: ManualAccountInput): Promise<void>
  /** #91: POP3 accounts probe their incoming server with the POP3 client, not imapflow. */
  connectPop3Probe(input: ManualAccountInput): Promise<void>
}

async function realConnectImap(input: ManualAccountInput): Promise<void> {
  const client = new ImapFlow({
    host: input.imap.host,
    port: input.imap.port,
    secure: input.imap.secure,
    auth: { user: input.username, pass: input.password },
    logger: false,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS
  })
  try {
    await client.connect()
  } finally {
    // Always release the socket, whether or not login succeeded.
    await client.logout().catch(() => client.close())
  }
}

async function realVerifySmtp(input: ManualAccountInput): Promise<void> {
  const transport = nodemailer.createTransport({
    host: input.smtp.host,
    port: input.smtp.port,
    secure: input.smtp.secure,
    auth: { user: input.username, pass: input.password },
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS
  })
  try {
    await transport.verify()
  } finally {
    transport.close()
  }
}

async function realConnectPop3(input: ManualAccountInput): Promise<void> {
  const client = await connectPop3({
    host: input.imap.host,
    port: input.imap.port,
    secure: input.imap.secure,
    user: input.username,
    password: input.password,
    timeoutMs: CONNECT_TIMEOUT_MS
  })
  await client.quit()
}

const DEFAULT_DEPS: ProbeDeps = {
  connectImap: realConnectImap,
  verifySmtp: realVerifySmtp,
  connectPop3Probe: realConnectPop3
}

/** Probe the incoming server (IMAP or POP3, #91) and SMTP concurrently; both outcomes are data. */
export async function testConnection(
  input: ManualAccountInput,
  deps: ProbeDeps = DEFAULT_DEPS
): Promise<ConnectionTestResult> {
  const incoming =
    input.protocol === 'pop3' ? deps.connectPop3Probe(input) : deps.connectImap(input)
  const [imap, smtp] = await Promise.all([toProbe(incoming), toProbe(deps.verifySmtp(input))])
  return { imap, smtp }
}

function toProbe(run: Promise<void>): Promise<ServerProbe> {
  return run.then(
    (): ServerProbe => ({ ok: true }),
    (err: unknown): ServerProbe => ({ ok: false, code: errorCode(err), message: errorMessage(err) })
  )
}

function errorCode(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as { code?: unknown; authenticationFailed?: unknown }
    if (typeof e.code === 'string') return e.code
    if (e.authenticationFailed) return 'AUTH'
  }
  return 'PROBE_FAILED'
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
