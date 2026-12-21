import { describe, expect, it } from 'vitest'

import { messageIdFromHash } from '../src/renderer/src/inbox/message-route'

// The message-window route (#97): the hash a popped-out window is opened with.

describe('messageIdFromHash (#97)', () => {
  it('parses the #message=<id> route', () => {
    expect(messageIdFromHash('#message=42')).toBe(42)
    expect(messageIdFromHash('#message=0')).toBe(0)
  })

  it('refuses anything that is not exactly a message id', () => {
    expect(messageIdFromHash('')).toBeNull()
    expect(messageIdFromHash('#message=')).toBeNull()
    expect(messageIdFromHash('#message=abc')).toBeNull()
    expect(messageIdFromHash('#message=1&extra=2')).toBeNull()
    expect(messageIdFromHash('#theme')).toBeNull()
  })
})
