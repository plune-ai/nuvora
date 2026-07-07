import { describe, expect, it } from 'vitest'

import { parseDragId } from '../src/renderer/src/inbox/dnd'

// Pure parse of the drag payload (#35.1). The setMessageDrag/readMessageDrag DataTransfer wrappers are
// untested glue — the renderer has no DOM under Vitest — so the id validation lives here where it counts.
describe('parseDragId', () => {
  it('returns the id for a positive integer payload', () => {
    expect(parseDragId('42')).toBe(42)
    expect(parseDragId('1')).toBe(1)
  })

  it('returns null for empty, non-numeric, zero, negative, or fractional payloads', () => {
    expect(parseDragId('')).toBeNull() // no message drag → foreign/absent payload
    expect(parseDragId('abc')).toBeNull()
    expect(parseDragId('0')).toBeNull() // ids are 1-based row ids; 0 is never valid
    expect(parseDragId('-3')).toBeNull()
    expect(parseDragId('4.5')).toBeNull()
    expect(parseDragId('  ')).toBeNull() // whitespace coerces to 0, not a real id
  })
})
