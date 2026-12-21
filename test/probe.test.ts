import { describe, it, expect, vi } from 'vitest'
import { testConnection } from '../src/main/accounts/probe'
import type { ManualAccountInput } from '../src/shared/ipc'

const input: ManualAccountInput = {
  email: 'u@example.com',
  username: 'u@example.com',
  password: 'pw',
  imap: { host: 'imap.example.com', port: 993, secure: true },
  smtp: { host: 'smtp.example.com', port: 465, secure: true }
}

describe('testConnection', () => {
  it('reports ok when both servers accept the login', async () => {
    const deps = { connectImap: vi.fn(async () => {}), verifySmtp: vi.fn(async () => {}) }
    const res = await testConnection(input, deps)
    expect(res.imap).toEqual({ ok: true })
    expect(res.smtp).toEqual({ ok: true })
    expect(deps.connectImap).toHaveBeenCalledWith(input)
  })

  it('maps an IMAP failure to a data result carrying its code', async () => {
    const err = Object.assign(new Error('auth failed'), { code: 'AUTHENTICATIONFAILED' })
    const deps = {
      connectImap: vi.fn(async () => {
        throw err
      }),
      verifySmtp: vi.fn(async () => {})
    }
    const res = await testConnection(input, deps)
    expect(res.imap).toEqual({ ok: false, code: 'AUTHENTICATIONFAILED', message: 'auth failed' })
    expect(res.smtp.ok).toBe(true)
  })

  it('falls back to PROBE_FAILED when the error carries no code', async () => {
    const deps = {
      connectImap: vi.fn(async () => {}),
      verifySmtp: vi.fn(async () => {
        throw new Error('boom')
      })
    }
    const res = await testConnection(input, deps)
    expect(res.smtp).toEqual({ ok: false, code: 'PROBE_FAILED', message: 'boom' })
  })
})
