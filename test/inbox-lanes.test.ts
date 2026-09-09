import { describe, expect, it } from 'vitest'

import { LANE_IDS, type LaneId } from '../src/shared/ipc'
import {
  DEFAULT_VISIBLE_LANES,
  LANES,
  loadVisibleLanes,
  saveVisibleLanes,
  toggleLane
} from '../src/renderer/src/inbox/lanes'

/** A localStorage-shaped fake over a Map — the same shape the theme test uses. */
function fakeStorage(): {
  getItem: (k: string) => string | null
  setItem: (k: string, v: string) => void
} {
  const data = new Map<string, string>()
  return {
    getItem: (k: string): string | null => data.get(k) ?? null,
    setItem: (k: string, v: string): void => void data.set(k, v)
  }
}

describe('smart lane model', () => {
  it('names and draws all eleven canon lanes', () => {
    expect(Object.keys(LANES).sort()).toEqual([...LANE_IDS].sort())
    // The design kit fixes the glyph per lane; a swap here is a design regression, not a detail.
    expect(LANE_IDS.map((id) => LANES[id].icon)).toEqual([
      'inbox',
      'calendar',
      'clock',
      'send',
      'file',
      'alarmClock',
      'atSign',
      'paperclip',
      'mail',
      'shoppingBag',
      'plane'
    ])
    // Two rows wearing one glyph is the regression this pins: Waiting and Snoozed sit next to
    // each other, and Travel sits a few rows from the Signatures footer entry (also a pin).
    expect(new Set(LANE_IDS.map((id) => LANES[id].icon)).size).toBe(LANE_IDS.length)
    expect(LANE_IDS.every((id) => LANES[id].label.trim() !== '')).toBe(true)
  })

  it('shows the seven default lanes and hides the rest', () => {
    expect(DEFAULT_VISIBLE_LANES).toEqual([
      'inbox',
      'today',
      'waiting',
      'drafts',
      'snoozed',
      'attachments',
      'newsletters'
    ])
    // Drafts was an unconditional sidebar entry before the lane rebuild; losing it from the
    // default set is a regression, not a preference.
    expect(DEFAULT_VISIBLE_LANES).toContain('drafts')
    // Must fail if a lane is quietly promoted into the default sidebar.
    expect(DEFAULT_VISIBLE_LANES).not.toContain('sent')
    expect(DEFAULT_VISIBLE_LANES).not.toContain('purchases')
    expect(DEFAULT_VISIBLE_LANES).not.toContain('travel')
  })
})

describe('lane visibility preference', () => {
  it('falls back to the defaults when nothing is stored', () => {
    expect(loadVisibleLanes(fakeStorage())).toEqual(DEFAULT_VISIBLE_LANES)
  })

  it('round-trips a saved set and normalises it to canon order', () => {
    const storage = fakeStorage()
    saveVisibleLanes(storage, ['travel', 'inbox', 'sent'])
    // Stored click order in, sidebar order out — LANE_IDS is the only order there is.
    expect(loadVisibleLanes(storage)).toEqual(['inbox', 'sent', 'travel'])
  })

  it('drops an unknown lane id and keeps the known ones', () => {
    const storage = fakeStorage()
    storage.setItem('nv-lanes', JSON.stringify(['inbox', 'unicorns', 'travel']))
    const loaded = loadVisibleLanes(storage)
    expect(loaded).toEqual(['inbox', 'travel'])
    expect(loaded).not.toContain('unicorns')
  })

  it('honours an empty pinned set instead of resurrecting the defaults', () => {
    const storage = fakeStorage()
    saveVisibleLanes(storage, [])
    expect(loadVisibleLanes(storage)).toEqual([]) // unpinned everything — "More lanes" pins one back
    expect(loadVisibleLanes(storage)).not.toEqual(DEFAULT_VISIBLE_LANES)
  })

  it('falls back to the defaults for a value that is not a lane array', () => {
    const storage = fakeStorage()
    storage.setItem('nv-lanes', 'not json at all')
    expect(loadVisibleLanes(storage)).toEqual(DEFAULT_VISIBLE_LANES)
    storage.setItem('nv-lanes', JSON.stringify({ inbox: true }))
    expect(loadVisibleLanes(storage)).toEqual(DEFAULT_VISIBLE_LANES)
  })

  it('toggles a lane in and out, in canon order, without mutating the input', () => {
    const visible: readonly LaneId[] = ['today', 'inbox']
    const pinned = toggleLane(visible, 'travel')
    expect(pinned).toEqual(['inbox', 'today', 'travel'])
    expect(visible).toEqual(['today', 'inbox']) // the caller's array is untouched

    const unpinned = toggleLane(pinned, 'today')
    expect(unpinned).toEqual(['inbox', 'travel'])
    expect(unpinned).not.toContain('today')

    // Two toggles of the same lane land back where they started.
    expect(toggleLane(unpinned, 'today')).toEqual(pinned)
  })
})
