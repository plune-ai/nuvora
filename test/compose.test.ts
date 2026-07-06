import { describe, expect, it } from 'vitest'
import {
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
