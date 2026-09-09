import { describe, it, expect } from 'vitest'
import {
  PROVIDERS,
  actionFor,
  describeProbeFailure,
  problemField,
  serverOrigin,
  testSummary
} from '../src/renderer/src/onboarding/provider-actions'

describe('actionFor', () => {
  it('routes Google and Microsoft to their OAuth flows', () => {
    expect(actionFor('google')).toEqual({ kind: 'oauth', start: 'google' })
    expect(actionFor('microsoft')).toEqual({ kind: 'oauth', start: 'microsoft' })
  })
  it('routes Other to the manual form', () => {
    expect(actionFor('other')).toEqual({ kind: 'manual' })
  })
  it('routes not-yet-built providers to a disabled action carrying their issue', () => {
    expect(actionFor('yahoo')).toEqual({ kind: 'disabled', issue: 23 })
    expect(actionFor('exchange')).toEqual({ kind: 'disabled', issue: 92 })
  })
})

describe('PROVIDERS', () => {
  it('lists the usable rows first, then the two that are not built yet', () => {
    expect(PROVIDERS.map((p) => p.id)).toEqual([
      'google',
      'microsoft',
      'other',
      'yahoo',
      'exchange'
    ])
  })
  it('disables exactly the not-yet-built providers', () => {
    expect(PROVIDERS.filter((p) => !p.enabled).map((p) => p.id)).toEqual(['yahoo', 'exchange'])
  })
  it('gives every row a hint and a mark to draw', () => {
    for (const p of PROVIDERS) {
      expect(p.hint).not.toEqual('')
      expect('icon' in p.mark || 'letter' in p.mark).toBe(true)
    }
  })
})

describe('serverOrigin', () => {
  const detected = { host: 'imap.example.com', port: 993, secure: true }
  const current = { host: 'imap.example.com', port: '993', secure: true }

  it('is manual when autoconfig found nothing', () => {
    expect(serverOrigin(undefined, current)).toBe('manual')
  })
  it('is autoconfigured while the values are the ones we filled in', () => {
    expect(serverOrigin(detected, current)).toBe('autoconfigured')
    expect(serverOrigin(detected, { ...current, host: ' imap.example.com ' })).toBe(
      'autoconfigured'
    )
  })
  it('is edited once any of host, port or security differs', () => {
    expect(serverOrigin(detected, { ...current, host: 'mail.example.com' })).toBe('edited')
    expect(serverOrigin(detected, { ...current, port: '143' })).toBe('edited')
    expect(serverOrigin(detected, { ...current, secure: false })).toBe('edited')
  })
})

describe('problemField', () => {
  it('routes each validator problem to the input it belongs to', () => {
    expect(problemField('Enter a valid email address')).toBe('email')
    expect(problemField('Username is required')).toBe('username')
    expect(problemField('Password is required')).toBe('password')
    expect(problemField('IMAP host is required')).toBe('imapHost')
    expect(problemField('IMAP port must be a number between 1 and 65535')).toBe('imapPort')
    expect(problemField('SMTP host is required')).toBe('smtpHost')
    expect(problemField('SMTP port must be a number between 1 and 65535')).toBe('smtpPort')
  })
  it('returns null for a problem that belongs to no single field', () => {
    expect(problemField('Something else went wrong')).toBeNull()
  })
})

describe('describeProbeFailure', () => {
  const imap = { host: 'imap.example.com', port: 993, secure: true }

  it('names the password, not the server, when the login was rejected', () => {
    const f = describeProbeFailure('IMAP', imap, { code: 'AUTH', message: 'auth failed' })
    expect(f).toEqual({
      reason: 'IMAP rejected the password.',
      hint: 'Check the password, or use an app password if your provider needs one.',
      field: 'password'
    })
    expect(describeProbeFailure('SMTP', imap, { code: 'EAUTH', message: 'x' }).field).toBe(
      'password'
    )
  })

  it('names the host when DNS could not resolve it', () => {
    const f = describeProbeFailure(
      'IMAP',
      { ...imap, host: 'imap.fastmial.com' },
      { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND' }
    )
    expect(f.reason).toBe('imap.fastmial.com could not be reached.')
    expect(f.field).toBe('host')
  })

  it('names the port when the connection was refused', () => {
    const f = describeProbeFailure(
      'SMTP',
      { host: 'smtp.example.com', port: 587, secure: false },
      {
        code: 'ECONNREFUSED',
        message: 'connect ECONNREFUSED'
      }
    )
    expect(f.reason).toBe('smtp.example.com refused the connection on port 587.')
    expect(f.field).toBe('port')
  })

  it('explains a port that wants implicit TLS but was set to STARTTLS', () => {
    const f = describeProbeFailure(
      'SMTP',
      { host: 'smtp.fastmail.com', port: 465, secure: false },
      { code: 'ETIMEDOUT', message: 'Greeting never received' }
    )
    expect(f.reason).toBe('Port 465 expects SSL/TLS, not STARTTLS.')
    expect(f.hint).toBe('Either switch security to SSL/TLS, or change the port to 587.')
    expect(f.field).toBe('port')
  })

  it('explains the mirror case: a STARTTLS port set to SSL/TLS', () => {
    const f = describeProbeFailure(
      'IMAP',
      { host: 'imap.example.com', port: 143, secure: true },
      { code: 'EPROTO', message: 'wrong version number' }
    )
    expect(f.reason).toBe('Port 143 expects STARTTLS, not SSL/TLS.')
    expect(f.hint).toBe('Either switch security to STARTTLS, or change the port to 993.')
  })

  it('falls back to a timeout on a port with no implied security', () => {
    const f = describeProbeFailure(
      'IMAP',
      { host: 'imap.example.com', port: 1993, secure: true },
      { code: 'ETIMEDOUT', message: 'timed out' }
    )
    expect(f.reason).toBe('imap.example.com did not answer on port 1993.')
    expect(f.field).toBe('host')
  })

  it('never says only "failed": an unknown code still carries the probe message', () => {
    const f = describeProbeFailure(
      'SMTP',
      { host: 'smtp.example.com', port: 2525, secure: false },
      { code: 'PROBE_FAILED', message: 'Mailbox is over quota' }
    )
    expect(f.reason).toBe('SMTP did not connect: Mailbox is over quota')
    expect(f.field).toBeUndefined()
  })
})

describe('a probe failure never marks a field without words', () => {
  // The form prints `reason` under the input `field` names. A marked input with an empty
  // string next to it is a red border and nothing else — colour as the only marker.
  const imap = { host: 'imap.example.com', port: 993, secure: true }

  it('gives every failure that names a field a sentence to print there', () => {
    for (const code of ['AUTH', 'ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'EPROTO']) {
      const f = describeProbeFailure('IMAP', imap, { code, message: 'raw driver text' })
      expect(f.field).toBeDefined()
      expect(f.reason.trim()).not.toBe('')
    }
  })

  it('names no field when it has no sentence for one, so nothing is marked', () => {
    const f = describeProbeFailure('IMAP', imap, { code: 'PROBE_FAILED', message: 'over quota' })
    expect(f.field).toBeUndefined()
  })
})

describe('testSummary', () => {
  const ok = { ok: true } as const
  const bad = { ok: false, code: 'AUTH', message: 'no' } as const

  it('reports the two servers separately', () => {
    expect(testSummary({ imap: ok, smtp: ok })).toBe('Both servers passed')
    expect(testSummary({ imap: ok, smtp: bad })).toBe('IMAP passed, SMTP failed')
    expect(testSummary({ imap: bad, smtp: ok })).toBe('IMAP failed, SMTP passed')
    expect(testSummary({ imap: bad, smtp: bad })).toBe('Both servers failed')
  })
})
