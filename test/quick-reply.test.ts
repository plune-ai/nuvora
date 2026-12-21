import { describe, expect, it } from 'vitest'

import { canSendReply, QUICK_TEMPLATES, withReplyText } from '../src/renderer/src/inbox/quick-reply'
import { emptyDraft, type ComposeDraft } from '../src/renderer/src/inbox/compose'

// The inline reply's own logic (#41). Everything else about a reply — recipients, subject,
// threading headers, quoting — comes from the #158 path and is tested with it; what's new here is
// only where the typed text goes relative to the quote.

const draft = (over: Partial<ComposeDraft> = {}): ComposeDraft => ({
  ...emptyDraft(1),
  to: 'ada@example.com',
  body: '> quoted original',
  ...over
})

describe('withReplyText', () => {
  it('puts the written text above the quote', () => {
    expect(withReplyText(draft(), 'On it.').body).toBe('On it.\n\n> quoted original')
  })

  it('trims the written text but keeps the quote intact', () => {
    expect(withReplyText(draft(), '  On it.  ').body).toBe('On it.\n\n> quoted original')
  })

  it('is just the text when there is no quoted body', () => {
    expect(withReplyText(draft({ body: '' }), 'On it.').body).toBe('On it.')
  })

  it('returns the draft untouched for blank text', () => {
    const original = draft()
    expect(withReplyText(original, '   ')).toBe(original) // same reference — nothing to join
  })

  it('leaves recipients, subject and threading headers alone', () => {
    const original = draft({ subject: 'Re: Invoice', inReplyTo: '<orig@x>' })
    const joined = withReplyText(original, 'Thanks')

    expect(joined.to).toBe('ada@example.com')
    expect(joined.subject).toBe('Re: Invoice')
    expect(joined.inReplyTo).toBe('<orig@x>')
  })
})

describe('canSendReply', () => {
  it('requires something written — recipients and subject come from the message replied to', () => {
    expect(canSendReply('hi')).toBe(true)
    expect(canSendReply('')).toBe(false)
    expect(canSendReply('   \n ')).toBe(false)
  })
})

describe('QUICK_TEMPLATES', () => {
  it('offers a few non-empty canned replies', () => {
    expect(QUICK_TEMPLATES.length).toBeGreaterThan(0)
    for (const t of QUICK_TEMPLATES) expect(t.trim()).not.toBe('')
  })

  it('produces a sendable reply when used as-is', () => {
    for (const t of QUICK_TEMPLATES) expect(canSendReply(t)).toBe(true)
  })
})
