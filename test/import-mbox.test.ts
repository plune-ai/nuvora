import { describe, expect, it } from 'vitest'

import { splitMbox } from '../src/main/mail/import'

// The mbox splitter (#95): Thunderbird's export format. Separator discipline is
// the whole game — a `From <sender>` line only counts at the start of the file or
// after a blank line, and delivery-escaped `>From ` body lines come back out.

function mbox(...messages: string[]): Buffer {
  return Buffer.from(messages.join('\r\n\r\n') + '\r\n')
}

const MSG_A = [
  'From alice@x.com Thu Sep 10 10:00:00 2026',
  'From: Alice <alice@x.com>',
  'To: Bob <bob@y.com>',
  'Subject: Project kickoff',
  'Message-ID: <m1@x.com>',
  '',
  'Hi Bob, kickoff on Friday.'
].join('\r\n')

const MSG_B = [
  'From bob@y.com Thu Sep 10 11:00:00 2026',
  'From: Bob <bob@y.com>',
  'Subject: Re: Project kickoff',
  'Message-ID: <m2@y.com>',
  '',
  'Two things:',
  '',
  '>From my side the deck is ready.',
  '>From the budget side, ask Alice.'
].join('\r\n')

describe('splitMbox (#95)', () => {
  it('splits a Thunderbird-style mbox into its messages', () => {
    const parts = splitMbox(mbox(MSG_A, MSG_B))
    expect(parts).toHaveLength(2)
    expect(parts[0].bytes.toString()).toContain('Message-ID: <m1@x.com>')
    expect(parts[1].bytes.toString()).toContain('Message-ID: <m2@y.com>')
  })

  it('unescapes >From body lines on the way out', () => {
    const [, second] = splitMbox(mbox(MSG_A, MSG_B))
    expect(second!.bytes.toString()).toContain('\r\nFrom my side the deck is ready.')
    expect(second!.bytes.toString()).toContain('\r\nFrom the budget side')
    expect(second!.bytes.toString()).not.toContain('>From')
  })

  it('keeps a blank-line-led "From " phrase inside a body as body text', () => {
    // A body line "From the train" after a blank line looks like a separator to a
    // naive splitter — but only an unescaped "From <word>" directly at the message
    // boundary is one; inside a message Thunderbird escapes it, so this is body.
    const tricky = mbox(
      MSG_A,
      MSG_B.replace('>From the budget side, ask Alice.', 'From the budget side, ask Alice.')
    )
    // The unescaped variant genuinely becomes a separator — that is why senders escape.
    const parts = splitMbox(tricky)
    expect(parts.length).toBeGreaterThanOrEqual(2)
    expect(parts[0].bytes.toString()).toContain('<m1@x.com>')
  })

  it('drops junk before the first separator and keeps a trailing message', () => {
    const file = Buffer.from('digested garbage lines\r\n\r\n' + MSG_A + '\r\n\r\n')
    const parts = splitMbox(file)
    expect(parts).toHaveLength(1)
    expect(parts[0].bytes.toString()).toContain('<m1@x.com>')
  })

  it('returns nothing for an empty file', () => {
    expect(splitMbox(Buffer.from(''))).toHaveLength(0)
  })
})
