import { describe, expect, it } from 'vitest'
import type { InboxMessage } from '../src/shared/ipc'
import { applyFlagsEvent } from '../src/renderer/src/inbox/flags'

// Pure list-patching for the `mail:flags` push (#32): update one row's read/star state in place,
// leaving order and every other row untouched — the renderer has no DOM under Vitest, so the logic
// is extracted here and the .tsx that wires it is glue.

function msg(id: number, seen: boolean, flagged: boolean): InboxMessage {
  return {
    id,
    accountId: 1,
    threadId: null,
    subject: `s${id}`,
    fromName: null,
    fromAddress: null,
    date: null,
    seen,
    flagged,
    hasAttachments: false,
    snippet: null,
    labels: []
  }
}

describe('applyFlagsEvent', () => {
  it('updates the read/star state of the matching row, leaving the rest untouched', () => {
    const list = [msg(1, false, false), msg(2, false, false), msg(3, true, false)]
    const next = applyFlagsEvent(list, { messageId: 2, seen: true, flagged: true })

    expect(next[1]).toMatchObject({ id: 2, seen: true, flagged: true })
    expect(next[0]).toBe(list[0]) // other rows keep their identity (no needless re-render)
    expect(next[2]).toBe(list[2])
    expect(next.map((m) => m.id)).toEqual([1, 2, 3]) // order preserved
  })

  it('returns the same array reference when the message is not in the feed', () => {
    const list = [msg(1, false, false)]
    expect(applyFlagsEvent(list, { messageId: 99, seen: true, flagged: false })).toBe(list)
  })

  it('does not mutate the input array or its rows', () => {
    const list = [msg(1, false, false)]
    applyFlagsEvent(list, { messageId: 1, seen: true, flagged: true })
    expect(list[0]).toMatchObject({ seen: false, flagged: false }) // original untouched
  })
})
