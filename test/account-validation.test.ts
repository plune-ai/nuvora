import { describe, it, expect } from 'vitest'
import { validateManualAccount } from '../src/shared/account-validation'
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
})
