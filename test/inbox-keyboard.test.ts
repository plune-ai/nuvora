import { describe, expect, it } from 'vitest'

import { moveFocus } from '../src/renderer/src/inbox/keyboard'

// Feed movement (#41), which is also the arrow-key navigation #32.4 deferred. Which keystroke
// means what moved to the configurable scheme (shortcuts.test.ts, #42); what's left here is where
// a move lands. `isTypingTarget` needs real DOM elements, and there's no DOM env under Vitest.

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
