import { describe, expect, it } from 'vitest'

import {
  isShownFor,
  isTrustedSender,
  listTrusted,
  markShownFor,
  trustSender,
  untrustSender
} from '../src/renderer/src/inbox/privacy-prefs'

// The Privacy Hub preferences (#54): per-message "images shown" memory and the
// trusted-sender allow-list. localStorage faked over a Map.

function fakeStorage(): {
  getItem: (k: string) => string | null
  setItem: (k: string, v: string) => void
} {
  const data = new Map<string, string>()
  return {
    getItem: (k: string): string | null => data.get(k) ?? null,
    setItem: (k: string, v: string): void => void data.set(k, v)
  }
}

describe('per-message memory (#54)', () => {
  it('remembers and re-reads shown message ids', () => {
    const s = fakeStorage()
    expect(isShownFor(s, 42)).toBe(false)
    markShownFor(s, 42)
    expect(isShownFor(s, 42)).toBe(true)
    expect(isShownFor(s, 43)).toBe(false)
  })
})

describe('trusted senders (#54)', () => {
  it('trusts case-insensitively and lists sorted', () => {
    const s = fakeStorage()
    trustSender(s, 'Alice@X.com')
    expect(isTrustedSender(s, 'alice@x.com')).toBe(true)
    expect(isTrustedSender(s, 'ALICE@X.COM')).toBe(true)
    trustSender(s, 'bob@y.com')
    expect(listTrusted(s)).toEqual(['alice@x.com', 'bob@y.com'])
  })

  it('revokes trust and ignores blank addresses', () => {
    const s = fakeStorage()
    trustSender(s, 'alice@x.com')
    untrustSender(s, 'Alice@X.com')
    expect(isTrustedSender(s, 'alice@x.com')).toBe(false)
    trustSender(s, '   ')
    expect(listTrusted(s)).toEqual([])
    expect(isTrustedSender(s, null)).toBe(false)
  })
})
