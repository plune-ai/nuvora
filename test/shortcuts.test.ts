import { describe, expect, it } from 'vitest'

import {
  ACTION_LABELS,
  bindKey,
  conflictFor,
  DEFAULT_KEYMAP,
  GMAIL_KEYMAP,
  keyLabel,
  loadKeyMap,
  resolveAction,
  saveKeyMap,
  SHORTCUT_ACTIONS,
  type KeyMap
} from '../src/renderer/src/inbox/shortcuts'

// The configurable shortcut scheme (#42). All of it is pure, so the decisions — what a keystroke
// resolves to, what happens when two actions want one key, and what a corrupt stored scheme does —
// are asserted directly.

/** A one-slot in-memory Storage stand-in — Vitest has no DOM here. */
function fakeStorage(initial?: string): Pick<Storage, 'getItem' | 'setItem'> {
  let value = initial
  return {
    getItem: () => value ?? null,
    setItem: (_key, next) => {
      value = next
    }
  }
}

describe('resolveAction', () => {
  it('resolves a bound key to its action', () => {
    expect(resolveAction('r', DEFAULT_KEYMAP)).toBe('reply')
    expect(resolveAction('e', DEFAULT_KEYMAP)).toBe('archive')
    expect(resolveAction('?', DEFAULT_KEYMAP)).toBe('help')
  })

  it('ignores a modified keystroke — those belong to the OS', () => {
    expect(resolveAction('r', DEFAULT_KEYMAP, { ctrlKey: true })).toBeNull()
    expect(resolveAction('r', DEFAULT_KEYMAP, { metaKey: true })).toBeNull()
    expect(resolveAction('r', DEFAULT_KEYMAP, { altKey: true })).toBeNull()
  })

  it('is case-sensitive, so `I` and `i` are different bindings', () => {
    expect(resolveAction('I', GMAIL_KEYMAP)).toBe('markRead')
    expect(resolveAction('i', GMAIL_KEYMAP)).toBeNull()
  })

  it('keeps the arrow keys working even in a scheme that moves with j/k', () => {
    // A scheme that can strand you with no way to move is a scheme that can lock you out.
    expect(resolveAction('ArrowDown', GMAIL_KEYMAP)).toBe('moveDown')
    expect(resolveAction('ArrowUp', GMAIL_KEYMAP)).toBe('moveUp')
    expect(resolveAction('j', GMAIL_KEYMAP)).toBe('moveDown')
  })

  it('lets the scheme win when it claims an arrow key for something else', () => {
    const odd: KeyMap = { ...DEFAULT_KEYMAP, moveDown: 'j', archive: 'ArrowDown' }
    expect(resolveAction('ArrowDown', odd)).toBe('archive')
  })

  it('returns null for an unbound key', () => {
    expect(resolveAction('z', DEFAULT_KEYMAP)).toBeNull()
  })
})

describe('conflictFor / bindKey', () => {
  it('reports which action already holds a key', () => {
    expect(conflictFor(DEFAULT_KEYMAP, 'r', 'archive')).toBe('reply')
    expect(conflictFor(DEFAULT_KEYMAP, 'r', 'reply')).toBeNull() // its own binding isn't a clash
    expect(conflictFor(DEFAULT_KEYMAP, 'z', 'archive')).toBeNull()
  })

  it('clears the previous holder when rebinding, so one key means one thing', () => {
    const next = bindKey(DEFAULT_KEYMAP, 'archive', 'r')

    expect(next.archive).toBe('r')
    expect(next.reply).toBeUndefined() // silently leaving it would make reply look broken
    expect(DEFAULT_KEYMAP.reply).toBe('r') // the input is untouched
  })

  it('rebinding an action to a fresh key leaves everything else alone', () => {
    const next = bindKey(DEFAULT_KEYMAP, 'archive', 'z')
    expect(next.archive).toBe('z')
    expect(next.reply).toBe('r')
  })
})

describe('keyLabel', () => {
  it('renders named keys readably', () => {
    expect(keyLabel('ArrowDown')).toBe('↓')
    expect(keyLabel('Enter')).toBe('Enter')
    expect(keyLabel(' ')).toBe('Space')
    expect(keyLabel('r')).toBe('r')
  })

  it('shows an unbound action as a dash', () => {
    expect(keyLabel(undefined)).toBe('—')
  })
})

describe('presets', () => {
  it('changes movement and open, keeping the bindings Gmail already shares', () => {
    expect(GMAIL_KEYMAP.moveDown).toBe('j')
    expect(GMAIL_KEYMAP.open).toBe('o')
    expect(GMAIL_KEYMAP.reply).toBe(DEFAULT_KEYMAP.reply)
    expect(GMAIL_KEYMAP.archive).toBe(DEFAULT_KEYMAP.archive)
  })

  it('labels every action, so the cheat-sheet can never show a bare identifier', () => {
    for (const action of SHORTCUT_ACTIONS) expect(ACTION_LABELS[action]).toBeTruthy()
  })

  it('binds every default action to a distinct key', () => {
    const keys = Object.values(DEFAULT_KEYMAP)
    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe('loadKeyMap / saveKeyMap', () => {
  it('falls back to the default when nothing is stored', () => {
    expect(loadKeyMap(fakeStorage())).toEqual(DEFAULT_KEYMAP)
  })

  it('round-trips a saved scheme', () => {
    const storage = fakeStorage()
    saveKeyMap(storage, { reply: 'q' })
    expect(loadKeyMap(storage)).toEqual({ reply: 'q' })
  })

  it('drops entries for actions that no longer exist', () => {
    // The stored value outlives app upgrades, so a renamed action must not resurrect a binding.
    const stored = JSON.stringify({ reply: 'q', someOldAction: 'z' })
    expect(loadKeyMap(fakeStorage(stored))).toEqual({ reply: 'q' })
  })

  it('ignores a malformed or empty stored value', () => {
    expect(loadKeyMap(fakeStorage('not json'))).toEqual(DEFAULT_KEYMAP)
    expect(loadKeyMap(fakeStorage('"a string"'))).toEqual(DEFAULT_KEYMAP)
    expect(loadKeyMap(fakeStorage('{}'))).toEqual(DEFAULT_KEYMAP)
    expect(loadKeyMap(fakeStorage(JSON.stringify({ reply: 42 })))).toEqual(DEFAULT_KEYMAP)
  })

  it('survives a storage that throws', () => {
    const broken = {
      getItem: () => {
        throw new Error('disabled')
      },
      setItem: () => {
        throw new Error('quota')
      }
    }
    expect(loadKeyMap(broken)).toEqual(DEFAULT_KEYMAP)
    expect(() => saveKeyMap(broken, DEFAULT_KEYMAP)).not.toThrow()
  })
})
