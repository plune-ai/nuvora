import { describe, expect, it } from 'vitest'
import {
  mergeReplyContext,
  parseToSnapshot,
  toEmailAddresses,
  type MessageEnvelope
} from '../src/main/sync/reply-context'
import type { Account, Message } from '../src/main/db/models'

// The pure envelope+row → ReplyContext mapping (#158). The connection/fetch IO around it (the
// manager's fetchReplyContext) is covered by sync-manager.test.ts; here we pin the merge and its
// offline (envelope-null) fallback to the stored row.

const account = { id: 3, email: 'me@x.com' } as Account

function msg(over: Partial<Message> = {}): Message {
  return {
    from_name: 'Alice',
    from_address: 'alice@x.com',
    to_addresses: JSON.stringify([{ name: 'Me', address: 'me@x.com' }]),
    subject: 'Hi',
    date: 123,
    message_id: '<m1@x>',
    reference_ids: '<m0@x>',
    body_text: 'body',
    ...over
  } as Message
}

describe('toEmailAddresses', () => {
  it('maps entries, trims names, nulls a missing name, and drops entries without an address', () => {
    expect(
      toEmailAddresses([
        { address: 'a@x.com' },
        { name: '  Bob  ', address: 'b@x.com' },
        { name: 'no address' } // dropped — nothing to send to
      ])
    ).toEqual([
      { name: null, address: 'a@x.com' },
      { name: 'Bob', address: 'b@x.com' }
    ])
  })

  it('returns [] for an absent list', () => {
    expect(toEmailAddresses(undefined)).toEqual([])
  })
})

describe('parseToSnapshot', () => {
  it('parses the stored {name,address}[] snapshot', () => {
    expect(parseToSnapshot(JSON.stringify([{ name: 'Me', address: 'me@x.com' }]))).toEqual([
      { name: 'Me', address: 'me@x.com' }
    ])
  })

  it('is best-effort: [] for null, malformed JSON, or a non-array', () => {
    expect(parseToSnapshot(null)).toEqual([])
    expect(parseToSnapshot('{not json')).toEqual([])
    expect(parseToSnapshot('{"not":"an array"}')).toEqual([])
  })
})

describe('mergeReplyContext', () => {
  it('takes addressing (incl. a draft Bcc) from the envelope and threading/body from the row', () => {
    const envelope: MessageEnvelope = {
      from: [{ name: 'Alice', address: 'alice@x.com' }],
      replyTo: [{ address: 'list@x.com' }],
      to: [{ name: 'Me', address: 'me@x.com' }],
      cc: [{ name: 'Carol', address: 'carol@x.com' }],
      // Only a stored draft's envelope carries Bcc — it must survive to restore the draft (#159).
      bcc: [{ address: 'secret@x.com' }]
    }
    expect(mergeReplyContext(msg(), account, envelope)).toEqual({
      accountId: 3,
      accountEmail: 'me@x.com',
      from: [{ name: 'Alice', address: 'alice@x.com' }],
      replyTo: [{ name: null, address: 'list@x.com' }],
      to: [{ name: 'Me', address: 'me@x.com' }],
      cc: [{ name: 'Carol', address: 'carol@x.com' }],
      bcc: [{ name: null, address: 'secret@x.com' }],
      subject: 'Hi',
      date: 123,
      messageId: '<m1@x>',
      references: '<m0@x>',
      bodyText: 'body'
    })
  })

  it('degrades to the stored row when there is no envelope (offline): From + To snapshot, empty Cc/Reply-To', () => {
    const r = mergeReplyContext(msg(), account, null)
    expect(r.from).toEqual([{ name: 'Alice', address: 'alice@x.com' }])
    expect(r.to).toEqual([{ name: 'Me', address: 'me@x.com' }])
    expect(r.cc).toEqual([])
    expect(r.replyTo).toEqual([])
    expect(r.bcc).toEqual([])
    // threading + body still come from the row, so a reply threads correctly even offline
    expect(r.messageId).toBe('<m1@x>')
    expect(r.references).toBe('<m0@x>')
    expect(r.bodyText).toBe('body')
  })

  it('offline with no stored From/To yields empty lists, not a crash', () => {
    const r = mergeReplyContext(msg({ from_address: null, to_addresses: null }), account, null)
    expect(r.from).toEqual([])
    expect(r.to).toEqual([])
  })

  it('falls back to the row From when the envelope has none', () => {
    const r = mergeReplyContext(msg(), account, { from: [], to: [{ address: 'x@x.com' }] })
    expect(r.from).toEqual([{ name: 'Alice', address: 'alice@x.com' }])
    expect(r.to).toEqual([{ name: null, address: 'x@x.com' }])
  })
})
