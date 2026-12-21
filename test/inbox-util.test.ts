import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  ACCOUNT_COLORS,
  accountColor,
  accountLabel,
  errorText,
  formatMessageTime,
  initial,
  labelColour,
  senderLabel,
  totalUnread
} from '../src/renderer/src/inbox/util'

// Pure presentation logic for the unified inbox (#28). The React components around it are
// untested glue (no DOM under Vitest), so every decision lives here where it can be checked.

describe('accountColor', () => {
  it('is stable, in-palette, and cycles by id', () => {
    expect(accountColor(1)).toBe(ACCOUNT_COLORS[1])
    expect(accountColor(1)).toBe(accountColor(1))
    expect(ACCOUNT_COLORS).toContain(accountColor(999))
    expect(accountColor(1 + ACCOUNT_COLORS.length)).toBe(accountColor(1)) // wraps the palette
  })
  it('never indexes out of range for 0 or large ids', () => {
    for (const id of [0, 1, 7, 8, 100]) expect(ACCOUNT_COLORS).toContain(accountColor(id))
  })
})

// The account palette is spent as `var(--nv-account-N)`, so its values live in tokens.css and a
// name that drifts out of that file paints nothing at all — silently. These two checks are the
// only place that can see both halves.
const TOKENS_CSS = readFileSync(
  new URL('../src/renderer/src/assets/tokens.css', import.meta.url),
  'utf8'
)

/** A stylesheet with its comments removed — a comment ends at the first `*` `/`, as CSS does it. */
function uncommented(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '').trim()
}

/** The custom properties a stylesheet actually declares (commented-out ones don't count). */
function declaredCustomProperties(css: string): Set<string> {
  return new Set(Array.from(uncommented(css).matchAll(/(--[\w-]+)\s*:/g), (m) => m[1]))
}

describe('token contract', () => {
  it('spends only account tokens that tokens.css declares', () => {
    const declared = declaredCustomProperties(TOKENS_CSS)
    expect(new Set(ACCOUNT_COLORS).size).toBe(ACCOUNT_COLORS.length) // no slot declared twice
    for (const value of ACCOUNT_COLORS) {
      const name = /^var\((--nv-account-\d+)\)$/.exec(value)?.[1]
      expect(name, `${value} is not a --nv-account-* token`).toBeDefined()
      expect(declared.has(name!), `${name!} is missing from tokens.css`).toBe(true)
    }
  })

  it('does not see a token tokens.css never declares', () => {
    expect(declaredCustomProperties(TOKENS_CSS).has('--nv-account-99')).toBe(false)
  })

  it('keeps its header comment closed, so the light :root block still parses', () => {
    // A glob in the header ends the comment early; the prose after it is then read as a selector
    // and takes the whole light token block with it. Costs the light theme every colour it has.
    expect(uncommented(TOKENS_CSS).startsWith(':root {')).toBe(true)
    expect(uncommented('/* docs/_ds/**/tokens/ */\n:root {}').startsWith(':root {')).toBe(false)
  })
})

describe('labelColour', () => {
  it('is deterministic per name and always in-palette', () => {
    expect(labelColour('Work')).toBe(labelColour('Work')) // same name → same hue
    for (const name of ['Work', 'Receipts', 'Receipts/2026', '', 'a', '日本語']) {
      expect(ACCOUNT_COLORS).toContain(labelColour(name))
    }
  })
  it('spreads distinct names across more than one hue', () => {
    const hues = new Set(['Work', 'Receipts', 'Travel', 'Family', 'Bills'].map(labelColour))
    expect(hues.size).toBeGreaterThan(1) // not every label collapses to one colour
  })
})

describe('label helpers', () => {
  it('accountLabel prefers a display name, falling back to the email', () => {
    expect(accountLabel({ displayName: 'Ann', email: 'a@x.com' })).toBe('Ann')
    expect(accountLabel({ displayName: null, email: 'a@x.com' })).toBe('a@x.com')
    expect(accountLabel({ displayName: '  ', email: 'a@x.com' })).toBe('a@x.com') // blank ignored
  })
  it('senderLabel prefers name, then address, then a placeholder', () => {
    expect(senderLabel({ fromName: 'Bob', fromAddress: 'b@x.com' })).toBe('Bob')
    expect(senderLabel({ fromName: null, fromAddress: 'b@x.com' })).toBe('b@x.com')
    expect(senderLabel({ fromName: null, fromAddress: null })).toBe('(unknown sender)')
  })
  it('initial is the first upper-case letter or a placeholder', () => {
    expect(initial('ann')).toBe('A')
    expect(initial('  bob')).toBe('B')
    expect(initial('')).toBe('?')
  })
  it('totalUnread sums account badges', () => {
    expect(totalUnread([{ unread: 3 }, { unread: 0 }, { unread: 5 }])).toBe(8)
    expect(totalUnread([])).toBe(0)
  })
})

describe('errorText', () => {
  it('reads .message off an IpcError envelope', () => {
    expect(errorText({ code: 'INTERNAL', message: 'boom' })).toBe('boom')
    expect(errorText(new Error('nope'))).toBe('nope')
  })
  it('stringifies a non-envelope reason', () => {
    expect(errorText('plain string')).toBe('plain string')
    expect(errorText(42)).toBe('42')
    expect(errorText(null)).toBe('null')
  })
})

describe('formatMessageTime', () => {
  const now = new Date(2026, 5, 15, 12, 0, 0).getTime() // 2026-06-15 12:00 local

  it('returns empty for a null date', () => {
    expect(formatMessageTime(null, now)).toBe('')
  })
  it('shows HH:MM for the same day', () => {
    expect(formatMessageTime(new Date(2026, 5, 15, 9, 5, 0).getTime(), now)).toBe('09:05')
  })
  it('shows day + month within the same year', () => {
    expect(formatMessageTime(new Date(2026, 2, 5, 8, 0, 0).getTime(), now)).toBe('5 Mar')
  })
  it('shows day + month + year for older messages', () => {
    expect(formatMessageTime(new Date(2024, 11, 31, 8, 0, 0).getTime(), now)).toBe('31 Dec 2024')
  })
})
