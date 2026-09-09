/**
 * Smart lanes, renderer side: how each of the eleven lanes reads, and which ones a user keeps
 * in the sidebar.
 *
 * The ids and their order are canon and come from `@shared/ipc` — the concept (§13.3) and the
 * design system's desktop kit fix both, plus one glyph per lane. Main owns what a lane MEANS
 * (the SQL predicate in `src/main/mail/lanes.ts`); this module owns only label, icon and
 * visibility, which is the whole renderer half of the contract.
 *
 * Visibility is a renderer preference, stored in localStorage the way the theme is (#56) — the
 * mail process never reads it. The decisions are pure and exported so they can be tested; the
 * only storage the sidebar hands them is `window.localStorage`.
 */

import { LANE_IDS, type LaneId } from '@shared/ipc'
import type { IconName } from './icons'

export interface Lane {
  /** Sidebar row text — the concept's own names, sentence case. */
  label: string
  /** Glyph from `icons.tsx`; the design kit fixes one per lane. */
  icon: IconName
  /** In the sidebar for a user who has never touched the setting — see DEFAULT_VISIBLE_LANES. */
  defaultVisible: boolean
}

/** Every lane, keyed by id. Iterate `LANE_IDS` for sidebar order — object key order is not canon. */
export const LANES: Record<LaneId, Lane> = {
  inbox: { label: 'Inbox', icon: 'inbox', defaultVisible: true },
  today: { label: 'Today', icon: 'calendar', defaultVisible: true },
  waiting: { label: 'Waiting', icon: 'clock', defaultVisible: true },
  sent: { label: 'Sent', icon: 'send', defaultVisible: false },
  drafts: { label: 'Drafts', icon: 'file', defaultVisible: true },
  snoozed: { label: 'Snoozed', icon: 'alarmClock', defaultVisible: true },
  mentions: { label: 'Mentions', icon: 'atSign', defaultVisible: false },
  attachments: { label: 'Attachments', icon: 'paperclip', defaultVisible: true },
  newsletters: { label: 'Newsletters', icon: 'mail', defaultVisible: true },
  purchases: { label: 'Purchases', icon: 'shoppingBag', defaultVisible: false },
  travel: { label: 'Travel', icon: 'plane', defaultVisible: false }
}

/**
 * What a new user sees, derived from the table above so the default is stated in one place.
 *
 * Not the concept's onboarding step 5 verbatim — that step lists five picks (Inbox, Needs reply,
 * Attachments, Newsletters, Waiting) and "Needs reply" is not one of the eleven lanes. This set
 * is the seven that the sidebar showed before the rebuild plus the step's intent: Drafts stays
 * visible because it was an unconditional sidebar entry, and dropping it would be a regression.
 */
export const DEFAULT_VISIBLE_LANES: readonly LaneId[] = LANE_IDS.filter(
  (id) => LANES[id].defaultVisible
)

const STORAGE_KEY = 'nv-lanes'

/**
 * The pinned set, always in `LANE_IDS` order — sidebar order is canon, not the user's click
 * order, and filtering the canon list de-dupes and drops unknown ids (a hand-edited value, or a
 * lane that went away) for free.
 *
 * A stored empty array is honoured rather than treated as "unset": the user unpinned everything,
 * and "More lanes" still lists all eleven to pin one back. Only a missing or unparsable value
 * falls back to the defaults.
 */
export function loadVisibleLanes(storage: Pick<Storage, 'getItem'>): readonly LaneId[] {
  const raw = storage.getItem(STORAGE_KEY)
  if (raw == null) return DEFAULT_VISIBLE_LANES
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return DEFAULT_VISIBLE_LANES
  }
  if (!Array.isArray(parsed)) return DEFAULT_VISIBLE_LANES
  return LANE_IDS.filter((id) => parsed.includes(id))
}

export function saveVisibleLanes(
  storage: Pick<Storage, 'setItem'>,
  lanes: readonly LaneId[]
): void {
  storage.setItem(STORAGE_KEY, JSON.stringify(lanes))
}

/** Pin an unpinned lane, unpin a pinned one. Returns a new set, in canon order. */
export function toggleLane(visible: readonly LaneId[], lane: LaneId): readonly LaneId[] {
  const next = new Set(visible)
  // `delete` answers "was it there?", so one call decides which way the toggle goes.
  if (!next.delete(lane)) next.add(lane)
  return LANE_IDS.filter((id) => next.has(id))
}
