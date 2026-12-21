import { describe, expect, it } from 'vitest'

import type { Account } from '../src/main/db/models'
import type { SecretStore } from '../src/main/accounts/secrets'
import { openImap, type OpenImapDeps } from '../src/main/sync/connection'

// openImap builds an ImapFlow and connects it. We inject a capturing client factory
// (and, for OAuth, a fake token call) so the auth branching is asserted with no real
// socket, network or Electron — the returned client is never actually used.

type CreateClient = NonNullable<OpenImapDeps['createClient']>

function account(overrides: Partial<Account> = {}): Account {
  return {
    id: 1,
    email: 'user@example.com',
    display_name: null,
    provider: 'imap',
    auth_type: 'password',
    imap_host: 'imap.example.com',
    imap_port: 993,
    imap_secure: 1,
    smtp_host: null,
    smtp_port: null,
    smtp_secure: 1,
    created_at: '',
    updated_at: '',
    ...overrides
  }
}

function store(secrets: Record<number, string> = {}): SecretStore {
  return {
    get: (id) => secrets[id] ?? null,
    set: () => {},
    remove: () => {}
  }
}

/** A createClient that records the options it was built with and whether connect ran. */
function capture(): {
  createClient: CreateClient
  options: () => Parameters<CreateClient>[0]
  connected: () => boolean
} {
  let opts: Parameters<CreateClient>[0] | undefined
  let connected = false
  return {
    createClient: (options) => {
      opts = options
      return { connect: async () => void (connected = true) } as unknown as ReturnType<CreateClient>
    },
    options: () => {
      if (!opts) throw new Error('createClient was not called')
      return opts
    },
    connected: () => connected
  }
}

describe('openImap', () => {
  it('connects a password account with its stored password', async () => {
    const cap = capture()
    await openImap(account({ auth_type: 'password' }), store({ 1: 'hunter2' }), {
      createClient: cap.createClient
    })

    expect(cap.connected()).toBe(true)
    const opts = cap.options()
    expect(opts.auth).toEqual({ user: 'user@example.com', pass: 'hunter2' })
    expect(opts.host).toBe('imap.example.com')
    expect(opts.port).toBe(993)
    expect(opts.secure).toBe(true)
  })

  it('connects an OAuth account with a XOAUTH2 access token', async () => {
    const cap = capture()
    await openImap(
      account({ auth_type: 'oauth2', provider: 'gmail', email: 'me@gmail.com' }),
      store(),
      {
        createClient: cap.createClient,
        getAccessToken: async () => ({ user: 'me@gmail.com', accessToken: 'ya29.token' })
      }
    )

    expect(cap.options().auth).toEqual({ user: 'me@gmail.com', accessToken: 'ya29.token' })
  })

  it('keeps the push watcher alive: enables QRESYNC and an IDLE keepalive (#84/#86)', async () => {
    const cap = capture()
    await openImap(account({ auth_type: 'password' }), store({ 1: 'hunter2' }), {
      createClient: cap.createClient
    })
    const opts = cap.options()
    expect(opts.qresync).toBe(true) // VANISHED rides the CHANGEDSINCE fetch (#84)
    // imapflow breaks + re-issues IDLE every maxIdleTime, refreshing it before the ~29-min
    // server timeout (#86). Kept well under 29 min for NAT/firewall margin.
    expect(opts.maxIdleTime).toBeGreaterThan(0)
    expect(opts.maxIdleTime).toBeLessThanOrEqual(29 * 60_000)
  })

  it('throws when a password account has no stored secret', async () => {
    const cap = capture()
    await expect(
      openImap(account({ auth_type: 'password' }), store(), { createClient: cap.createClient })
    ).rejects.toThrow(/no stored password/i)
    expect(cap.connected()).toBe(false) // never reached the connect
  })
})
