import { describe, expect, it } from 'vitest'
import { LANE_IDS } from '@shared/ipc'
import {
  emptySelection,
  laneActsLike,
  laneOf,
  prune,
  resolveTargets,
  selectRange,
  toggle
} from '../src/renderer/src/inbox/selection'

// Pure multi-select reducer for the inbox (#32.4) — the renderer has no DOM under Vitest, so the
// selection logic (toggle / shift-range / prune / target-resolution) is tested here and the
// checkboxes + bulk bar that drive it in `MessageList`/`InboxApp` are untested glue.

describe('toggle', () => {
  it('adds a row and makes it the anchor', () => {
    const s = toggle(emptySelection, 5)
    expect([...s.ids]).toEqual([5])
    expect(s.anchor).toBe(5)
  })

  it('removes an already-selected row (still the anchor)', () => {
    const s = toggle(toggle(emptySelection, 5), 5)
    expect([...s.ids]).toEqual([])
    expect(s.anchor).toBe(5)
  })

  it('does not mutate the previous state', () => {
    const a = toggle(emptySelection, 1)
    const b = toggle(a, 2)
    expect([...a.ids]).toEqual([1])
    expect([...b.ids].sort()).toEqual([1, 2])
  })
})

describe('selectRange', () => {
  const ordered = [10, 20, 30, 40, 50]

  it('selects forward from the anchor to the clicked row, inclusive', () => {
    const s = selectRange({ ids: new Set([20]), anchor: 20 }, 40, ordered)
    expect([...s.ids].sort((x, y) => x - y)).toEqual([20, 30, 40])
    expect(s.anchor).toBe(20) // anchor is preserved so a second shift re-extends from it
  })

  it('selects backward when the anchor is below the clicked row', () => {
    const s = selectRange({ ids: new Set([40]), anchor: 40 }, 10, ordered)
    expect([...s.ids].sort((x, y) => x - y)).toEqual([10, 20, 30, 40])
    expect(s.anchor).toBe(40)
  })

  it('merges the range with rows already selected', () => {
    const s = selectRange({ ids: new Set([10, 50]), anchor: 20 }, 30, ordered)
    expect([...s.ids].sort((x, y) => x - y)).toEqual([10, 20, 30, 50])
  })

  it('degrades to a plain add when there is no anchor', () => {
    const s = selectRange(emptySelection, 30, ordered)
    expect([...s.ids]).toEqual([30])
    expect(s.anchor).toBe(30)
  })

  it('degrades to a plain add when the anchor is no longer in the feed', () => {
    const s = selectRange({ ids: new Set([99]), anchor: 99 }, 30, ordered)
    expect([...s.ids].sort((x, y) => x - y)).toEqual([30, 99])
    expect(s.anchor).toBe(30)
  })
})

describe('prune', () => {
  it('drops a removed row and clears the anchor when it was the anchor', () => {
    const s = prune({ ids: new Set([1, 2, 3]), anchor: 2 }, 2)
    expect([...s.ids].sort()).toEqual([1, 3])
    expect(s.anchor).toBeNull()
  })

  it('keeps the anchor when a different row is pruned', () => {
    const s = prune({ ids: new Set([1, 2, 3]), anchor: 1 }, 3)
    expect([...s.ids].sort()).toEqual([1, 2])
    expect(s.anchor).toBe(1)
  })

  it('returns the same reference when the row was not selected (no re-render)', () => {
    const before = { ids: new Set([1, 2]), anchor: 1 }
    expect(prune(before, 9)).toBe(before)
  })
})

describe('resolveTargets', () => {
  it('acts on the whole selection when the row is part of it', () => {
    expect(resolveTargets(new Set([1, 2, 3]), 2).sort()).toEqual([1, 2, 3])
  })

  it('acts on just the row when it is not selected', () => {
    expect(resolveTargets(new Set([1, 2, 3]), 9)).toEqual([9])
  })

  it('acts on just the row when nothing is selected', () => {
    expect(resolveTargets(new Set(), 5)).toEqual([5])
  })
})

// Smart-lane routing: which lane a sidebar selection names, and which existing scope's rules that
// lane borrows. Both are what decides whether the feed calls `listLane` and how the rows behave.

describe('laneOf', () => {
  it('reads the lane out of a lane selection', () => {
    expect(laneOf({ lane: 'waiting' })).toBe('waiting')
  })

  it('accepts every canonical lane id', () => {
    expect(LANE_IDS.map((lane) => laneOf({ lane }))).toEqual([...LANE_IDS])
  })

  it('rejects an id that is not a lane (a stale stored preference)', () => {
    expect(laneOf({ lane: 'spam' })).toBeNull()
  })

  it('is null for the scopes that merely read like lanes', () => {
    expect(laneOf('drafts')).toBeNull()
    expect(laneOf('snoozed')).toBeNull()
    expect(laneOf('attachments')).toBeNull()
  })

  it('is null for account, folder and label selections', () => {
    expect(laneOf(7)).toBeNull()
    expect(laneOf({ folder: 3 })).toBeNull()
    expect(laneOf({ label: 3 })).toBeNull()
  })

  it('is null rather than throwing on null/undefined', () => {
    expect(laneOf(null)).toBeNull()
    expect(laneOf(undefined)).toBeNull()
  })
})

describe('laneActsLike', () => {
  it('gives Drafts the drafts scope rules (composer, no triage)', () => {
    expect(laneActsLike('drafts')).toBe('drafts')
  })

  it('gives Snoozed the snoozed scope rules (wake, do not re-snooze)', () => {
    expect(laneActsLike('snoozed')).toBe('snoozed')
  })

  it('leaves every other lane as ordinary mail', () => {
    const rest = LANE_IDS.filter((lane) => lane !== 'drafts' && lane !== 'snoozed')
    expect(rest.map(laneActsLike)).toEqual(rest.map(() => 'mail'))
    // Sent is mail, not drafts — a sent message is read, starred and archived like any other.
    expect(laneActsLike('sent')).toBe('mail')
  })
})
