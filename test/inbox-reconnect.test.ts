import { describe, expect, it } from 'vitest'

import {
  accountRows,
  attentionLine,
  authKind,
  canReconnect,
  describeAccount,
  expiredSentence,
  isAuthFailureKind,
  isAuthFailureMessage,
  providerName
} from '../src/renderer/src/inbox/reconnect'
import type { AccountSummary } from '../src/shared/ipc'

function account(
  over: Partial<AccountSummary> & Pick<AccountSummary, 'id' | 'email'>
): AccountSummary {
  return {
    provider: 'gmail',
    displayName: null,
    unread: 0,
    folders: [],
    labels: [],
    ...over
  }
}

describe('provider facts', () => {
  it('names the OAuth providers and calls everything else IMAP', () => {
    expect(providerName('gmail')).toBe('Google')
    expect(providerName('outlook')).toBe('Microsoft')
    expect(providerName('imap')).toBe('IMAP')
    expect(providerName('whatever')).toBe('IMAP')
  })

  it('only an OAuth account holds a grant a reconnect can renew', () => {
    expect(authKind('gmail')).toBe('oauth')
    expect(authKind('outlook')).toBe('oauth')
    expect(authKind('imap')).toBe('password')
    expect(canReconnect('gmail')).toBe(true)
    expect(canReconnect('imap')).toBe(false)
  })
})

describe('row copy', () => {
  it('describes provider, sign-in kind and what has synced', () => {
    expect(describeAccount(account({ id: 1, email: 'a@work.io', folders: [] }))).toBe(
      'Google · sign-in (OAuth) · no folders synced yet'
    )
    expect(
      describeAccount(
        account({ id: 1, email: 'a@work.io', folders: [{ id: 1, name: 'INBOX', unread: 0 }] })
      )
    ).toBe('Google · sign-in (OAuth) · 1 folder synced')
    expect(
      describeAccount(
        account({
          id: 2,
          email: 'a@fastmail.com',
          provider: 'imap',
          folders: [
            { id: 1, name: 'INBOX', unread: 0 },
            { id: 2, name: 'Sent', unread: 0 }
          ]
        })
      )
    ).toBe('IMAP · password · 2 folders synced')
  })

  it('keeps the designed sentence verbatim for Google and swaps only the provider', () => {
    expect(expiredSentence('gmail')).toBe(
      'Google sign-in expired — reconnect to keep this account syncing.'
    )
    expect(expiredSentence('outlook')).toBe(
      'Microsoft sign-in expired — reconnect to keep this account syncing.'
    )
  })

  it('counts what needs attention without shouting', () => {
    expect(attentionLine(0)).toBe('All accounts are connected.')
    expect(attentionLine(1)).toBe('One account needs attention.')
    expect(attentionLine(3)).toBe('3 accounts need attention.')
  })
})

describe('auth-failure detection', () => {
  it('reads the send verdict straight off the result kind', () => {
    expect(isAuthFailureKind('auth')).toBe(true)
    expect(isAuthFailureKind('transient')).toBe(false)
    expect(isAuthFailureKind('permanent')).toBe(false)
  })

  it('recognises the messages the stack actually produces', () => {
    expect(
      isAuthFailureMessage(
        'Your Google sign-in has expired or was revoked — reconnect the account to continue.'
      )
    ).toBe(true)
    expect(isAuthFailureMessage('Google token endpoint returned 400: invalid_grant')).toBe(true)
    expect(isAuthFailureMessage('AUTHENTICATIONFAILED: Invalid credentials')).toBe(true)
  })

  it('leaves failures a reconnect cannot fix alone', () => {
    expect(isAuthFailureMessage('Could not open a connection.')).toBe(false)
    expect(isAuthFailureMessage('No Drafts folder has synced for this account yet.')).toBe(false)
    expect(isAuthFailureMessage('Unknown account 7')).toBe(false)
  })
})

describe('accountRows', () => {
  const gmail = account({ id: 1, email: 'anna@gmail.com' })
  const work = account({ id: 2, email: 'anna@work.io' })
  const imap = account({ id: 3, email: 'anna@fastmail.com', provider: 'imap' })

  it('flags only the observed account and sorts it first', () => {
    const rows = accountRows([gmail, work, imap], [2])
    expect(rows.map((r) => r.account.email)).toEqual([
      'anna@work.io',
      'anna@fastmail.com',
      'anna@gmail.com'
    ])
    expect(rows[0].needsReconnect).toBe(true)
    expect(rows.filter((r) => r.needsReconnect)).toHaveLength(1)
  })

  it('never flags a password account — no OAuth round-trip repairs a wrong password', () => {
    const rows = accountRows([imap], [3])
    expect(rows[0].needsReconnect).toBe(false)
    expect(rows[0].auth).toBe('password')
  })

  it('is a stable order with nothing flagged', () => {
    const rows = accountRows([work, gmail, imap], [])
    expect(rows.map((r) => r.account.email)).toEqual([
      'anna@fastmail.com',
      'anna@gmail.com',
      'anna@work.io'
    ])
  })
})
