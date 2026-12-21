import type { ManualAccountInput } from './ipc'

/**
 * Manual-account form validation, shared by both sides of the IPC boundary.
 *
 * The renderer runs it for instant feedback; the main process re-runs it before
 * touching the DB because the renderer is an untrusted input source. Keeping one
 * implementation means the two can never drift. Pure and dependency-free so it
 * compiles into every target.
 */

// Deliberately loose: one @, a dot in the domain. Real deliverability is proven
// by the login probe, not a regex.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function checkPort(label: string, value: number, errors: string[]): void {
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    errors.push(`${label} port must be a number between 1 and 65535`)
  }
}

/** Returns a list of human-readable problems; an empty array means valid. */
export function validateManualAccount(input: ManualAccountInput): string[] {
  const errors: string[] = []
  if (!EMAIL_RE.test(input.email.trim())) errors.push('Enter a valid email address')
  if (!input.username.trim()) errors.push('Username is required')
  if (!input.password) errors.push('Password is required')
  // #91: the incoming-server label follows the chosen receive protocol.
  const incoming = input.protocol === 'pop3' ? 'POP3' : 'IMAP'
  if (!input.imap.host.trim()) errors.push(`${incoming} host is required`)
  checkPort(incoming, input.imap.port, errors)
  if (!input.smtp.host.trim()) errors.push('SMTP host is required')
  checkPort('SMTP', input.smtp.port, errors)
  return errors
}
