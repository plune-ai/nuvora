import { describe, expect, it, vi } from 'vitest'

import { testConnection } from '../src/main/accounts/probe'
import { validateManualAccount } from '../src/shared/account-validation'
import type { ManualAccountInput } from '../src/shared/ipc'

// POP3 wiring (#91): the probe branches to the POP3 client for pop3 accounts, and the
// validation labels follow the chosen receive protocol.

const base: ManualAccountInput = {
  email: 'me@x.com',
  username: 'me@x.com',
  password: 'secret',
  imap: { host: 'pop.x.com', port: 995, secure: true },
  smtp: { host: 'smtp.x.com', port: 465, secure: true }
}

describe('testConnection — POP3 branch (#91)', () => {
  it('routes the incoming probe through the POP3 client for pop3 accounts', async () => {
    const connectImap = vi.fn()
    const connectPop3Probe = vi.fn(async () => {})
    const verifySmtp = vi.fn(async () => {})

    await testConnection(
      { ...base, protocol: 'pop3' },
      { connectImap, connectPop3Probe, verifySmtp }
    )

    expect(connectPop3Probe).toHaveBeenCalledTimes(1)
    expect(connectImap).not.toHaveBeenCalled()
  })

  it('keeps the IMAP probe for imap accounts', async () => {
    const connectImap = vi.fn(async () => {})
    const connectPop3Probe = vi.fn()
    const verifySmtp = vi.fn(async () => {})

    await testConnection(base, { connectImap, connectPop3Probe, verifySmtp })

    expect(connectImap).toHaveBeenCalledTimes(1)
    expect(connectPop3Probe).not.toHaveBeenCalled()
  })

  it('surfaces a POP3 auth failure as data on the imap leg', async () => {
    const result = await testConnection(
      { ...base, protocol: 'pop3' },
      {
        connectImap: vi.fn(),
        connectPop3Probe: async () => {
          throw new Error('POP3 pass failed: -ERR bad password')
        },
        verifySmtp: vi.fn(async () => {})
      }
    )
    expect(result.imap.ok).toBe(false)
    expect(result.imap.message).toContain('bad password')
    expect(result.smtp.ok).toBe(true)
  })
})

describe('validateManualAccount — protocol labels (#91)', () => {
  it('names POP3 in the incoming-server errors for pop3 accounts', () => {
    const errors = validateManualAccount({
      ...base,
      protocol: 'pop3',
      imap: { host: '', port: 0, secure: true }
    })
    expect(errors.some((e) => e.startsWith('POP3 host is required'))).toBe(true)
    expect(errors.some((e) => e.includes('POP3 port'))).toBe(true)
  })

  it('keeps the IMAP label for imap accounts', () => {
    const errors = validateManualAccount({
      ...base,
      imap: { host: '', port: 0, secure: true }
    })
    expect(errors.some((e) => e.startsWith('IMAP host is required'))).toBe(true)
  })
})
