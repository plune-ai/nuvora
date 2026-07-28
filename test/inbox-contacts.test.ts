import { describe, expect, it } from 'vitest'

import {
  completeRecipients,
  contactInitials,
  contactLabel,
  contactStats,
  splitRecipients,
  toRecipient
} from '../src/renderer/src/inbox/contacts'
import type { MailContact } from '../src/shared/ipc'

// The contact UI's decisions (#40). The components are untested glue (no DOM under Vitest), so the
// monogram, the recipient formatting and the "which fragment is being typed" split live here.

const contact = (over: Partial<MailContact> = {}): MailContact => ({
  id: 1,
  accountId: 1,
  email: 'ada@example.com',
  name: 'Ada Lovelace',
  messageCount: 0,
  lastSeen: null,
  groupIds: [],
  ...over
})

describe('contactLabel', () => {
  it('prefers the name, falling back to the address', () => {
    expect(contactLabel(contact())).toBe('Ada Lovelace')
    expect(contactLabel(contact({ name: null }))).toBe('ada@example.com')
    expect(contactLabel(contact({ name: '   ' }))).toBe('ada@example.com')
  })
})

describe('contactInitials', () => {
  it('takes the first two words of a name', () => {
    expect(contactInitials(contact())).toBe('AL')
    expect(contactInitials(contact({ name: 'Ada Byron King Lovelace' }))).toBe('AB')
  })

  it('handles a single-word name', () => {
    expect(contactInitials(contact({ name: 'Ada' }))).toBe('A')
  })

  it('falls back to the address when there is no usable name', () => {
    expect(contactInitials(contact({ name: null }))).toBe('A')
    expect(contactInitials(contact({ name: '   ' }))).toBe('A')
  })

  it('never returns empty, even for a blank address', () => {
    expect(contactInitials({ name: null, email: '' })).toBe('?')
  })
})

describe('toRecipient', () => {
  it('formats as `Name <address>`, or the bare address', () => {
    expect(toRecipient(contact())).toBe('Ada Lovelace <ada@example.com>')
    expect(toRecipient(contact({ name: null }))).toBe('ada@example.com')
  })
})

describe('splitRecipients', () => {
  it('treats the last fragment as what is being typed', () => {
    expect(splitRecipients('a@x.com, ad')).toEqual({ settled: ['a@x.com'], typing: 'ad' })
  })

  it('treats a trailing separator as "that one is finished"', () => {
    expect(splitRecipients('a@x.com, ')).toEqual({ settled: ['a@x.com'], typing: '' })
  })

  it('handles an empty field and a single fragment', () => {
    expect(splitRecipients('')).toEqual({ settled: [], typing: '' })
    expect(splitRecipients('ad')).toEqual({ settled: [], typing: 'ad' })
  })

  it('splits on semicolons and newlines too, like the send-time parser', () => {
    expect(splitRecipients('a@x.com; b@x.com\nc')).toEqual({
      settled: ['a@x.com', 'b@x.com'],
      typing: 'c'
    })
  })
})

describe('completeRecipients', () => {
  it('replaces only the fragment being typed', () => {
    expect(completeRecipients('bob@x.com, ad', contact())).toBe(
      'bob@x.com, Ada Lovelace <ada@example.com>, '
    )
  })

  it('completes an empty field', () => {
    expect(completeRecipients('', contact())).toBe('Ada Lovelace <ada@example.com>, ')
  })

  it('appends after a finished address rather than replacing it', () => {
    expect(completeRecipients('bob@x.com, ', contact())).toBe(
      'bob@x.com, Ada Lovelace <ada@example.com>, '
    )
  })

  it('drops a stray empty entry from a doubled separator', () => {
    expect(completeRecipients('bob@x.com,, ad', contact())).toBe(
      'bob@x.com, Ada Lovelace <ada@example.com>, '
    )
  })
})

describe('contactStats', () => {
  it('pluralizes, and says nothing when no mail is stored', () => {
    expect(contactStats(contact({ messageCount: 1 }))).toBe('1 message')
    expect(contactStats(contact({ messageCount: 4 }))).toBe('4 messages')
    expect(contactStats(contact({ messageCount: 0 }))).toBeNull()
  })
})
