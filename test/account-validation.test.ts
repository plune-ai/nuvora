import { describe, it, expect } from 'vitest'
import { validateManualAccount } from '../src/shared/account-validation'
import { problemField } from '../src/renderer/src/onboarding/provider-actions'
import type { ManualAccountInput } from '../src/shared/ipc'

function base(): ManualAccountInput {
  return {
    email: 'user@example.com',
    username: 'user@example.com',
    password: 'secret',
    imap: { host: 'imap.example.com', port: 993, secure: true },
    smtp: { host: 'smtp.example.com', port: 465, secure: true }
  }
}

describe('validateManualAccount', () => {
  it('accepts a well-formed account', () => {
    expect(validateManualAccount(base())).toEqual([])
  })

  it('rejects a malformed email', () => {
    expect(validateManualAccount({ ...base(), email: 'not-an-email' })).toContain(
      'Enter a valid email address'
    )
  })

  it('rejects an out-of-range port', () => {
    const errs = validateManualAccount({ ...base(), imap: { host: 'h', port: 0, secure: true } })
    expect(errs.some((e) => e.includes('IMAP port'))).toBe(true)
  })

  it('rejects a missing password and a whitespace-only host', () => {
    const errs = validateManualAccount({
      ...base(),
      password: '',
      smtp: { host: '   ', port: 465, secure: true }
    })
    expect(errs).toContain('Password is required')
    expect(errs).toContain('SMTP host is required')
  })

  // The onboarding form shows each problem under the input it belongs to, and it has
  // only these sentences to match on — the validator is shared with main and returns
  // prose, not codes. If a message is reworded here, this fails rather than the form
  // quietly dropping the error into its catch-all list.
  it('produces only problems the onboarding form can put next to a field', () => {
    const errs = validateManualAccount({
      email: 'nope',
      username: '  ',
      password: '',
      imap: { host: '', port: 0, secure: true },
      smtp: { host: '', port: 99999, secure: true }
    })
    expect(errs).toHaveLength(7)
    expect(errs.map(problemField)).toEqual([
      'email',
      'username',
      'password',
      'imapHost',
      'imapPort',
      'smtpHost',
      'smtpPort'
    ])
  })
})
