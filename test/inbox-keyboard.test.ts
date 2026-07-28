import { describe, expect, it } from 'vitest'

import { feedAction, moveFocus } from '../src/renderer/src/inbox/keyboard'

// Feed keyboard navigation (#41), which is also the arrow-key navigation #32.4 deferred.
// `isTypingTarget` needs real DOM elements and there's no DOM env under Vitest, so it's exercised
// by hand; the two decisions that are easy to get wrong — where a move lands, and which keystrokes
// count — are here.

describe('moveFocus', () => {
  const ids = [10, 20, 30]

  it('moves to the neighbour in either direction', () => {
    expect(moveFocus(ids, 20, 1)).toBe(30)
    expect(moveFocus(ids, 20, -1)).toBe(10)
  })

  it('starts at an end when nothing is open', () => {
    // Pressing Down in a fresh feed should start at the top, not do nothing.
    expect(moveFocus(ids, null, 1)).toBe(10)
    expect(moveFocus(ids, null, -1)).toBe(30)
  })

  it('clamps at the ends rather than wrapping', () => {
    // Wrapping makes "how far down am I" unknowable by feel.
    expect(moveFocus(ids, 30, 1)).toBeNull()
    expect(moveFocus(ids, 10, -1)).toBeNull()
  })

  it('restarts from the top when the open message has left the feed', () => {
    expect(moveFocus(ids, 999, 1)).toBe(10)
    expect(moveFocus(ids, 999, -1)).toBe(10)
  })

  it('has nowhere to go in an empty feed', () => {
    expect(moveFocus([], null, 1)).toBeNull()
    expect(moveFocus([], 10, -1)).toBeNull()
  })
})

describe('feedAction', () => {
  it('maps arrows and j/k to movement', () => {
    expect(feedAction('ArrowDown')).toEqual({ kind: 'move', delta: 1 })
    expect(feedAction('j')).toEqual({ kind: 'move', delta: 1 })
    expect(feedAction('ArrowUp')).toEqual({ kind: 'move', delta: -1 })
    expect(feedAction('k')).toEqual({ kind: 'move', delta: -1 })
  })

  it('maps Enter to open and r to reply', () => {
    expect(feedAction('Enter')).toEqual({ kind: 'open' })
    expect(feedAction('r')).toEqual({ kind: 'reply' })
  })

  it('ignores a modified keystroke — those belong to the OS and app accelerators', () => {
    expect(feedAction('r', { ctrlKey: true })).toBeNull()
    expect(feedAction('ArrowDown', { metaKey: true })).toBeNull()
    expect(feedAction('j', { altKey: true })).toBeNull()
  })

  it('ignores anything else', () => {
    expect(feedAction('x')).toBeNull()
    expect(feedAction(' ')).toBeNull()
    expect(feedAction('Escape')).toBeNull() // the panes own Escape
  })
})
