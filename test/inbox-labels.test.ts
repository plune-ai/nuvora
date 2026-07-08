import { describe, expect, it } from 'vitest'
import type { InboxMessage } from '../src/shared/ipc'
import { addableLabels, applyLabelsEvent } from '../src/renderer/src/inbox/labels'

// Pure list-patching for the `mail:labels` push (#35) plus the add-picker's set difference: the
// renderer has no DOM under Vitest, so the logic is extracted here and the .tsx that wires it (chips,
// editor) is glue — the mirror of inbox-flags.test.ts.

function msg(id: number, labels: string[]): InboxMessage {
  return {
    id,
    accountId: 1,
    threadId: null,
    subject: `s${id}`,
    fromName: null,
    fromAddress: null,
    date: null,
    seen: false,
    flagged: false,
    hasAttachments: false,
    snippet: null,
    labels
  }
}

describe('applyLabelsEvent', () => {
  it('replaces the label set of the matching row, leaving the rest untouched', () => {
    const list = [msg(1, []), msg(2, ['Work']), msg(3, ['Receipts'])]
    const next = applyLabelsEvent(list, { messageId: 2, labels: ['Work', 'Urgent'] })

    expect(next[1]).toMatchObject({ id: 2, labels: ['Work', 'Urgent'] })
    expect(next[0]).toBe(list[0]) // other rows keep their identity (no needless re-render)
    expect(next[2]).toBe(list[2])
    expect(next.map((m) => m.id)).toEqual([1, 2, 3]) // order preserved
  })

  it('returns the same array reference when the message is not in the feed', () => {
    const list = [msg(1, ['Work'])]
    expect(applyLabelsEvent(list, { messageId: 99, labels: ['Work'] })).toBe(list)
  })

  it('does not mutate the input array or its rows', () => {
    const list = [msg(1, ['Work'])]
    applyLabelsEvent(list, { messageId: 1, labels: [] })
    expect(list[0].labels).toEqual(['Work']) // original untouched
  })
})

describe('addableLabels', () => {
  it('returns the catalog labels the message does not already carry, in catalog order', () => {
    expect(addableLabels(['Work', 'Receipts', 'Urgent'], ['Receipts'])).toEqual(['Work', 'Urgent'])
  })

  it('is empty when the message already carries every catalog label', () => {
    expect(addableLabels(['Work'], ['Work'])).toEqual([])
  })

  it('is the whole catalog when the message carries none of it', () => {
    expect(addableLabels(['Work', 'Receipts'], [])).toEqual(['Work', 'Receipts'])
  })

  it('is case-sensitive — Gmail label names differ by case', () => {
    expect(addableLabels(['Work', 'work'], ['Work'])).toEqual(['work'])
  })
})
