import type { ConnectionTestResult, ServerConfig } from '@shared/ipc'
import type { IconName } from '../inbox/icons'

/**
 * The onboarding wizard's pure centre (#136).
 *
 * Everything the wizard *decides* lives here as plain functions so it is unit-testable
 * without a DOM (the renderer has no React test env): which provider maps to which
 * action, whether a server block still holds its autoconfigured values, which field a
 * validation problem belongs to, and how a failed connection probe reads to a human.
 * Side effects stay at the edge, in the components.
 */
export type ProviderId = 'google' | 'microsoft' | 'yahoo' | 'exchange' | 'other'

/** How a row is marked: a Lucide glyph where one fits, else the provider's initial. */
export type ProviderMark = { icon: IconName } | { letter: string }

export interface ProviderRow {
  id: ProviderId
  label: string
  /** One calm line under the label: what this row actually covers. */
  hint: string
  mark: ProviderMark
  /** false → shown but disabled, and says so. */
  enabled: boolean
  /** The button label for an enabled row — "Continue", "Set up", etc. */
  actionLabel?: string
}

export type PickerAction =
  | { kind: 'oauth'; start: 'google' | 'microsoft' }
  | { kind: 'manual' }
  | { kind: 'disabled'; issue: number }

/**
 * Rows in display order: the three you can use, then the two that are not built yet.
 * Grouping them that way is what makes the disabled pair read as "later", not "broken".
 */
export const PROVIDERS: readonly ProviderRow[] = [
  {
    id: 'google',
    label: 'Google',
    hint: 'Gmail and Google Workspace · sign in with Google',
    mark: { letter: 'G' },
    enabled: true,
    actionLabel: 'Continue'
  },
  {
    id: 'microsoft',
    label: 'Microsoft',
    hint: 'Outlook.com and Microsoft 365 · sign in with Microsoft',
    mark: { letter: 'M' },
    enabled: true,
    actionLabel: 'Continue'
  },
  {
    id: 'other',
    label: 'Other mailbox',
    hint: 'IMAP and SMTP, set up by hand or autoconfigured',
    mark: { icon: 'mail' },
    enabled: true,
    actionLabel: 'Set up'
  },
  {
    id: 'yahoo',
    label: 'Yahoo',
    hint: 'Coming later · use Other mailbox for now',
    mark: { letter: 'Y' },
    enabled: false
  },
  {
    id: 'exchange',
    label: 'Exchange',
    hint: 'Coming later · use Other mailbox for now',
    mark: { letter: 'E' },
    enabled: false
  }
]

/** Map a chosen provider to the onboarding action the shell should take. */
export function actionFor(id: ProviderId): PickerAction {
  switch (id) {
    case 'google':
      return { kind: 'oauth', start: 'google' }
    case 'microsoft':
      return { kind: 'oauth', start: 'microsoft' }
    case 'other':
      return { kind: 'manual' }
    case 'yahoo':
      return { kind: 'disabled', issue: 23 }
    case 'exchange':
      return { kind: 'disabled', issue: 92 }
  }
}

/**
 * Where a server block's values came from — the form shows autoconfigured values as
 * filled-in-but-editable, and says so again once you have changed one.
 */
export type ServerOrigin = 'manual' | 'autoconfigured' | 'edited'

/** Port arrives from the form as a string; compare it as one. */
export function serverOrigin(
  detected: ServerConfig | undefined,
  current: { host: string; port: string; secure: boolean }
): ServerOrigin {
  if (!detected) return 'manual'
  const same =
    detected.host === current.host.trim() &&
    String(detected.port) === current.port.trim() &&
    detected.secure === current.secure
  return same ? 'autoconfigured' : 'edited'
}

/** Every input the manual form can put an error under. */
export type FormField =
  | 'email'
  | 'username'
  | 'password'
  | 'imapHost'
  | 'imapPort'
  | 'smtpHost'
  | 'smtpPort'

// `validateManualAccount` (src/shared/account-validation.ts) returns human sentences,
// not codes, and it is shared with main — so the form matches on them here rather than
// changing that contract. test/account-validation.test.ts pins the coupling: every
// problem the validator can produce has to land on a field.
const PROBLEM_FIELDS: readonly (readonly [RegExp, FormField])[] = [
  [/valid email/i, 'email'],
  [/^username/i, 'username'],
  [/^password/i, 'password'],
  [/^IMAP host/i, 'imapHost'],
  [/^IMAP port/i, 'imapPort'],
  [/^SMTP host/i, 'smtpHost'],
  [/^SMTP port/i, 'smtpPort']
]

/** The field a validation problem belongs to, or null when it belongs to the form. */
export function problemField(problem: string): FormField | null {
  return PROBLEM_FIELDS.find(([re]) => re.test(problem))?.[1] ?? null
}

/** A failed probe, rewritten as something you can act on. */
export interface ProbeFailure {
  /** What happened, in one calm sentence. */
  reason: string
  /** What to change, when we can name it. */
  hint?: string
  /** Which of this server's fields to mark, so the error sits by its cause. */
  field?: 'host' | 'port' | 'password'
}

// Ports that speak TLS from the first byte, mapped to their STARTTLS counterpart.
const IMPLICIT_TLS_PORTS: Record<number, number> = { 993: 143, 465: 587 }
// …and the reverse: ports that expect a plaintext greeting, then STARTTLS.
const STARTTLS_PORTS: Record<number, number> = { 143: 993, 587: 465 }

// imapflow's `authenticationFailed` collapses to AUTH in probe.ts; nodemailer sends EAUTH.
const AUTH_CODES = ['AUTH', 'EAUTH', 'AUTHENTICATIONFAILED']
const DNS_CODES = ['ENOTFOUND', 'EAI_AGAIN', 'EDNS']
const TIMEOUT_CODES = ['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ETIMEOUT', 'EGREETINGTIMEOUT']

/**
 * Turn a {@link ServerProbe} failure into a specific sentence.
 *
 * The probe's own `message` comes from imapflow/nodemailer and reads like a stack
 * trace; the codes are Node socket codes. A port/security mismatch is checked here
 * rather than guessed from the code, because it is the one failure the app can name
 * exactly — and it is the commonest one on a hand-typed server block.
 *
 * Never returns a bare "failed": the unmatched case still carries the probe's message.
 */
export function describeProbeFailure(
  server: 'IMAP' | 'SMTP',
  config: { host: string; port: number; secure: boolean },
  probe: { code: string; message: string }
): ProbeFailure {
  const code = probe.code.toUpperCase()
  const host = config.host.trim() || `the ${server.toLowerCase()} host`

  if (AUTH_CODES.includes(code)) {
    return {
      reason: `${server} rejected the password.`,
      hint: 'Check the password, or use an app password if your provider needs one.',
      field: 'password'
    }
  }
  if (DNS_CODES.includes(code)) {
    return { reason: `${host} could not be reached.`, hint: 'Check the host name.', field: 'host' }
  }
  if (code === 'ECONNREFUSED') {
    return {
      reason: `${host} refused the connection on port ${config.port}.`,
      hint: 'Check the port, or the security setting for it.',
      field: 'port'
    }
  }

  const starttlsPort = IMPLICIT_TLS_PORTS[config.port]
  if (!config.secure && starttlsPort !== undefined) {
    return {
      reason: `Port ${config.port} expects SSL/TLS, not STARTTLS.`,
      hint: `Either switch security to SSL/TLS, or change the port to ${starttlsPort}.`,
      field: 'port'
    }
  }
  const implicitPort = STARTTLS_PORTS[config.port]
  if (config.secure && implicitPort !== undefined) {
    return {
      reason: `Port ${config.port} expects STARTTLS, not SSL/TLS.`,
      hint: `Either switch security to STARTTLS, or change the port to ${implicitPort}.`,
      field: 'port'
    }
  }

  if (TIMEOUT_CODES.includes(code)) {
    return {
      reason: `${host} did not answer on port ${config.port}.`,
      hint: 'Check the host and port, or your network connection.',
      field: 'host'
    }
  }
  if (code === 'EPROTO' || code === 'ESOCKET' || code.startsWith('ERR_TLS')) {
    return {
      reason: `${server} could not start a secure connection.`,
      hint: 'Check the security setting for this port.',
      field: 'port'
    }
  }
  return { reason: `${server} did not connect: ${probe.message}` }
}

/** The one-line verdict next to the test button. */
export function testSummary(result: ConnectionTestResult): string {
  if (result.imap.ok && result.smtp.ok) return 'Both servers passed'
  if (result.imap.ok) return 'IMAP passed, SMTP failed'
  if (result.smtp.ok) return 'IMAP failed, SMTP passed'
  return 'Both servers failed'
}
