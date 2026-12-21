import { describe, expect, it } from 'vitest'
import type { ReplyContext } from '../src/shared/ipc'
import {
  buildReplyDraft,
  draftFromContext,
  replyRecipients,
  replySubject,
  replyThreading,
  replyTitle
} from '../src/renderer/src/inbox/reply'

// The reply/forward logic (#158) is pure — this is where recipient math, subject prefixing, RFC
// 5322 threading and plain-text quoting are pinned. The composer glue on top is untested (no DOM).

// A fully-populated context; individual tests override the fields they exercise. 1700000000000ms =
// 2023-11-14T22:13:20Z → toUTCString "Tue, 14 Nov 2023 22:13:20 GMT" (used in the quote attribution).
function ctx(overrides: Partial<ReplyContext> = {}): ReplyContext {
  return {
    accountId: 7,
    accountEmail: 'me@x.com',
    from: [{ name: 'Alice', address: 'alice@x.com' }],
    replyTo: [],
    to: [
      { name: 'Me', address: 'me@x.com' },
      { name: 'Bob', address: 'bob@x.com' }
    ],
    cc: [{ name: 'Carol', address: 'carol@x.com' }],
    bcc: [],
    subject: 'Lunch',
    date: 1_700_000_000_000,
    messageId: '<m1@x>',
    references: null,
    bodyText: 'Line one\nLine two',
    ...overrides
  }
}

describe('replySubject', () => {
  it('adds a single Re: for a reply, collapsing existing ones (any case)', () => {
    expect(replySubject('Lunch', 'reply')).toBe('Re: Lunch')
    expect(replySubject('Re: Lunch', 'reply')).toBe('Re: Lunch')
    expect(replySubject('RE: re:  Lunch', 'reply')).toBe('Re: Lunch')
  })

  it('keeps an inner Fwd: when replying (Gmail-style "Re: Fwd: …")', () => {
    expect(replySubject('Fwd: Lunch', 'reply')).toBe('Re: Fwd: Lunch')
  })

  it('adds a single Fwd: for a forward, collapsing Fwd:/Fw:/Forward: but keeping Re:', () => {
    expect(replySubject('Lunch', 'forward')).toBe('Fwd: Lunch')
    expect(replySubject('Fw: Lunch', 'forward')).toBe('Fwd: Lunch')
    expect(replySubject('Forward: Lunch', 'forward')).toBe('Fwd: Lunch')
    expect(replySubject('Re: Lunch', 'forward')).toBe('Fwd: Re: Lunch')
  })

  it('handles a missing subject', () => {
    expect(replySubject(null, 'reply')).toBe('Re: ')
  })
})

describe('replyRecipients', () => {
  it('reply: To is the sender, no Cc', () => {
    const r = replyRecipients(ctx(), 'reply')
    expect(r.to).toEqual([{ name: 'Alice', address: 'alice@x.com' }])
    expect(r.cc).toEqual([])
  })

  it('reply: prefers Reply-To over From when present', () => {
    const r = replyRecipients(ctx({ replyTo: [{ name: 'List', address: 'list@x.com' }] }), 'reply')
    expect(r.to).toEqual([{ name: 'List', address: 'list@x.com' }])
  })

  it('replyAll: Cc is everyone else on the original, minus me and minus the To addresses', () => {
    const r = replyRecipients(ctx(), 'replyAll')
    expect(r.to).toEqual([{ name: 'Alice', address: 'alice@x.com' }]) // From
    // original To+Cc = me (self, dropped), Bob, Carol → Cc = Bob, Carol
    expect(r.cc).toEqual([
      { name: 'Bob', address: 'bob@x.com' },
      { name: 'Carol', address: 'carol@x.com' }
    ])
  })

  it('replyAll: dedupes case-insensitively across To+Cc and against the reply To', () => {
    const r = replyRecipients(
      ctx({
        replyTo: [{ name: 'Alice', address: 'alice@x.com' }],
        to: [{ name: 'Alice dup', address: 'ALICE@x.com' }], // same as To → dropped
        cc: [
          { name: 'Bob', address: 'bob@x.com' },
          { name: 'Bob dup', address: 'BOB@x.com' } // internal dupe → dropped
        ]
      }),
      'replyAll'
    )
    expect(r.cc).toEqual([{ name: 'Bob', address: 'bob@x.com' }])
  })
})

describe('replyThreading', () => {
  it('appends the original Message-ID to its References chain', () => {
    expect(replyThreading(ctx({ references: '<m0@x>' }))).toEqual({
      inReplyTo: '<m1@x>',
      references: '<m0@x> <m1@x>'
    })
  })

  it('starts the chain from the Message-ID when the original had no References', () => {
    expect(replyThreading(ctx({ references: null }))).toEqual({
      inReplyTo: '<m1@x>',
      references: '<m1@x>'
    })
  })

  it('yields empty headers when the original had no Message-ID (nothing to thread on)', () => {
    expect(replyThreading(ctx({ messageId: null, references: null }))).toEqual({
      inReplyTo: '',
      references: ''
    })
  })
})

describe('buildReplyDraft', () => {
  it('reply: prefills sender account, recipients, Re: subject, threading and a quoted body', () => {
    const d = buildReplyDraft(ctx({ references: '<m0@x>' }), 'reply')
    expect(d.accountId).toBe(7) // reply is sent from the account that received it
    expect(d.to).toBe('Alice <alice@x.com>')
    expect(d.cc).toBe('')
    expect(d.subject).toBe('Re: Lunch')
    expect(d.inReplyTo).toBe('<m1@x>')
    expect(d.references).toBe('<m0@x> <m1@x>')
    expect(d.body).toBe(
      '\n\nOn Tue, 14 Nov 2023 22:13:20 GMT, Alice <alice@x.com> wrote:\n> Line one\n> Line two'
    )
  })

  it('replyAll: fills Cc with the other recipients', () => {
    const d = buildReplyDraft(ctx(), 'replyAll')
    expect(d.to).toBe('Alice <alice@x.com>')
    expect(d.cc).toBe('Bob <bob@x.com>, Carol <carol@x.com>')
  })

  it('drops a display name that would break the recipient split (comma/semicolon)', () => {
    const d = buildReplyDraft(ctx({ from: [{ name: 'Doe, John', address: 'jd@x.com' }] }), 'reply')
    expect(d.to).toBe('jd@x.com') // bare address, no unquoted comma to mis-split
  })

  it('forward: no recipients, no threading, Fwd: subject, forwarded-message block', () => {
    const d = buildReplyDraft(ctx(), 'forward')
    expect(d.to).toBe('')
    expect(d.cc).toBe('')
    expect(d.subject).toBe('Fwd: Lunch')
    expect(d.inReplyTo).toBeUndefined() // a forward starts a new thread
    expect(d.references).toBeUndefined()
    expect(d.body).toBe(
      '\n\n---------- Forwarded message ----------\n' +
        'From: Alice <alice@x.com>\n' +
        'Date: Tue, 14 Nov 2023 22:13:20 GMT\n' +
        'Subject: Lunch\n' +
        'To: Me <me@x.com>, Bob <bob@x.com>\n' +
        'Cc: Carol <carol@x.com>\n' +
        '\n' +
        'Line one\nLine two'
    )
  })

  it('quotes an empty body gracefully when it was never fetched', () => {
    const d = buildReplyDraft(ctx({ bodyText: null, date: null }), 'reply')
    expect(d.body).toBe('\n\nAlice <alice@x.com> wrote:\n>')
  })
})

describe('draftFromContext', () => {
  it('restores To/Cc/Bcc, subject and the freshly-fetched body verbatim — no reply math', () => {
    const d = draftFromContext(
      ctx({
        to: [{ name: 'Bob', address: 'bob@x.com' }],
        cc: [{ name: 'Carol', address: 'carol@x.com' }],
        bcc: [{ name: null, address: 'secret@x.com' }]
      }),
      'Draft body as last saved'
    )
    expect(d.accountId).toBe(7)
    expect(d.to).toBe('Bob <bob@x.com>')
    expect(d.cc).toBe('Carol <carol@x.com>')
    // Bcc must survive the round-trip — dropping it silently would leak/lose a recipient (#159).
    expect(d.bcc).toBe('secret@x.com')
    expect(d.subject).toBe('Lunch')
    expect(d.body).toBe('Draft body as last saved')
  })

  it('prefers the passed body over the (possibly stale) context body, and never prefixes the subject', () => {
    const d = draftFromContext(ctx({ subject: 'Re: Lunch', bodyText: 'STALE' }), 'FRESH')
    expect(d.body).toBe('FRESH') // uses the on-open fetched body, not ctx.bodyText
    expect(d.subject).toBe('Re: Lunch') // verbatim — resuming a draft is not replying
  })

  it('carries no threading headers — a resumed draft is not a reply', () => {
    const d = draftFromContext(ctx({ messageId: '<m1@x>', references: '<m0@x>' }), 'body')
    expect(d.inReplyTo).toBeUndefined()
    expect(d.references).toBeUndefined()
  })

  it('degrades to empty fields when subject/body are null and there are no recipients', () => {
    const d = draftFromContext(
      ctx({ to: [], cc: [], bcc: [], subject: null, bodyText: null }),
      null
    )
    expect(d).toEqual({
      accountId: 7,
      to: '',
      cc: '',
      bcc: '',
      subject: '',
      body: '',
      attachments: []
    })
  })
})

describe('replyTitle', () => {
  it('names the dialog per mode', () => {
    expect(replyTitle('reply')).toBe('Reply')
    expect(replyTitle('replyAll')).toBe('Reply all')
    expect(replyTitle('forward')).toBe('Forward')
  })
})
