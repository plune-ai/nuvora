import { describe, expect, it } from 'vitest'
import {
  draftFromComposed,
  emptyDraft,
  parseRecipients,
  toComposedMessage,
  validateDraft,
  type ComposeDraft
} from '../src/renderer/src/inbox/compose'

// Pure compose logic for the plain-text composer (#157). The `Compose` component is untested glue
// (no DOM under Vitest), so recipient parsing, validation and the draft→wire mapping are checked here.

const draft = (over: Partial<ComposeDraft> = {}): ComposeDraft => ({
  ...emptyDraft(1),
  to: 'to@x.com',
  ...over
})

describe('parseRecipients', () => {
  it('splits on comma, semicolon and newline, trimming each', () => {
    expect(parseRecipients('a@x.com, b@x.com; c@x.com\nd@x.com')).toEqual([
      'a@x.com',
      'b@x.com',
      'c@x.com',
      'd@x.com'
    ])
  })
  it('drops empty and whitespace-only fragments (trailing separators, blank lines)', () => {
    expect(parseRecipients('a@x.com, , ;\n  \nb@x.com,')).toEqual(['a@x.com', 'b@x.com'])
  })
  it('is empty for a blank field', () => {
    expect(parseRecipients('   ')).toEqual([])
    expect(parseRecipients('')).toEqual([])
  })
})

describe('validateDraft', () => {
  it('passes a draft with an account and at least one recipient', () => {
    expect(validateDraft(draft())).toBeNull()
  })
  it('rejects when no account is chosen', () => {
    expect(validateDraft(draft({ accountId: null }))).toMatch(/account/i)
  })
  it('rejects when there are no recipients (blank or separators only)', () => {
    expect(validateDraft(draft({ to: '' }))).toMatch(/recipient/i)
    expect(validateDraft(draft({ to: ' ,; ' }))).toMatch(/recipient/i)
  })
})

describe('toComposedMessage', () => {
  it('maps recipients, subject and plain-text body, omitting empty cc/bcc/attachments', () => {
    const msg = toComposedMessage(
      draft({ to: 'a@x.com, b@x.com', subject: 'hi', body: 'hello there' })
    )
    expect(msg).toEqual({
      to: ['a@x.com', 'b@x.com'],
      subject: 'hi',
      text: 'hello there'
    })
    expect(msg).not.toHaveProperty('cc')
    expect(msg).not.toHaveProperty('bcc')
    expect(msg).not.toHaveProperty('attachments')
  })

  it('carries reply threading headers (In-Reply-To / References) when the draft is a reply', () => {
    const msg = toComposedMessage(
      draft({ inReplyTo: '<m1@x>', references: '<m0@x> <m1@x>', body: 'reply body' })
    )
    expect(msg.inReplyTo).toBe('<m1@x>')
    expect(msg.references).toBe('<m0@x> <m1@x>')
  })

  it('omits the threading headers for a plain compose (no reply)', () => {
    const msg = toComposedMessage(draft())
    expect(msg).not.toHaveProperty('inReplyTo')
    expect(msg).not.toHaveProperty('references')
  })

  it('carries cc, bcc and attachments (as filename + path) when present', () => {
    const msg = toComposedMessage(
      draft({
        cc: 'c@x.com',
        bcc: 'b1@x.com; b2@x.com',
        attachments: [
          { path: '/tmp/doc.pdf', filename: 'doc.pdf', size: 10 },
          { path: '/tmp/pic.png', filename: 'pic.png', size: null }
        ]
      })
    )
    expect(msg.cc).toEqual(['c@x.com'])
    expect(msg.bcc).toEqual(['b1@x.com', 'b2@x.com'])
    expect(msg.attachments).toEqual([
      { filename: 'doc.pdf', path: '/tmp/doc.pdf' },
      { filename: 'pic.png', path: '/tmp/pic.png' }
    ])
  })
})

describe('draftFromComposed (#37)', () => {
  it('round-trips a draft through the wire form so a scheduled send can be reopened', () => {
    const original = draft({
      to: 'a@x.com, b@x.com',
      cc: 'c@x.com',
      bcc: 'd@x.com',
      subject: 'Quarterly',
      body: 'text body'
    })

    const reopened = draftFromComposed(1, toComposedMessage(original))

    expect(reopened).toEqual({
      accountId: 1,
      to: 'a@x.com, b@x.com',
      cc: 'c@x.com',
      bcc: 'd@x.com',
      subject: 'Quarterly',
      body: 'text body',
      attachments: []
    })
  })

  it('keeps the threading headers so a scheduled reply still threads', () => {
    const original = draft({ inReplyTo: '<orig@x>', references: '<a@x> <orig@x>' })
    const reopened = draftFromComposed(1, toComposedMessage(original))

    expect(reopened.inReplyTo).toBe('<orig@x>')
    expect(reopened.references).toBe('<a@x> <orig@x>')
  })

  it('restores attachments by path, with the size lost to the round-trip', () => {
    const original = draft({
      attachments: [{ path: '/tmp/report.pdf', filename: 'report.pdf', size: 2048 }]
    })

    const reopened = draftFromComposed(1, toComposedMessage(original))

    // The wire form carries filename + path only (all a re-send needs), so size comes back null.
    expect(reopened.attachments).toEqual([
      { path: '/tmp/report.pdf', filename: 'report.pdf', size: null }
    ])
  })

  it('drops a path-less attachment — the draft list is files on disk', () => {
    const reopened = draftFromComposed(1, {
      to: ['a@x.com'],
      subject: 's',
      attachments: [{ filename: 'inline.png', content: 'base64…' }]
    })

    expect(reopened.attachments).toEqual([])
  })

  it('tolerates a message with no optional fields at all', () => {
    const reopened = draftFromComposed(2, { to: [], subject: '' })

    expect(reopened).toEqual({
      accountId: 2,
      to: '',
      cc: '',
      bcc: '',
      subject: '',
      body: '',
      attachments: []
    })
  })
})

describe('signature bodies (#39)', () => {
  const signature = {
    id: 1,
    accountId: 1,
    name: 'Work',
    bodyText: 'Ada Lovelace\nAnalytical Engines Ltd',
    bodyHtml: '<b>Ada Lovelace</b><br>Analytical Engines Ltd',
    isDefault: true
  }

  it('leaves a message without a signature as plain text only', () => {
    const msg = toComposedMessage(draft({ body: 'hello' }))
    expect(msg.text).toBe('hello')
    expect(msg.html).toBeUndefined() // no signature → nothing to make it multipart
  })

  it('appends the text form after the RFC 3676 delimiter', () => {
    const msg = toComposedMessage(draft({ body: 'hello', signature }))
    expect(msg.text).toBe('hello\n\n-- \nAda Lovelace\nAnalytical Engines Ltd')
  })

  it('builds an HTML part from the escaped body plus the signature markup', () => {
    const msg = toComposedMessage(draft({ body: 'line one\nline two', signature }))
    expect(msg.html).toBe(
      '<div>line one<br>line two</div><br><b>Ada Lovelace</b><br>Analytical Engines Ltd'
    )
  })

  it('escapes the body so typed markup can never reach the HTML part', () => {
    // The whole safety story of "HTML signature over a plain-text composer": only the signature
    // contributes markup, and the body is escaped on the way in.
    const msg = toComposedMessage(
      draft({ body: '<script>alert(1)</script> & "quotes"', signature })
    )
    expect(msg.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot;')
    expect(msg.html).not.toContain('<script>')
  })

  it('stays plain text when the signature has no HTML form', () => {
    const msg = toComposedMessage(
      draft({ body: 'hi', signature: { ...signature, bodyHtml: '  ' } })
    )
    expect(msg.html).toBeUndefined()
    expect(msg.text).toContain('Ada Lovelace') // the text form still applies
  })

  it('leaves the body alone when the signature has no text form', () => {
    const msg = toComposedMessage(draft({ body: 'hi', signature: { ...signature, bodyText: '' } }))
    expect(msg.text).toBe('hi')
  })

  it('treats an explicitly cleared signature as none', () => {
    const msg = toComposedMessage(draft({ body: 'hi', signature: null }))
    expect(msg.text).toBe('hi')
    expect(msg.html).toBeUndefined()
  })
})
