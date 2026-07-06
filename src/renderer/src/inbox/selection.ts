/**
 * Multi-select state for the inbox feed (#32.4) — kept as a pure module because the renderer has
 * no DOM under Vitest, so the selection logic (toggle / shift-range / prune) is what gets unit-
 * tested; the checkboxes and bulk bar that drive it are untested glue in `MessageList`/`InboxApp`.
 *
 * `anchor` is the last row the user toggled — a shift-click extends the selection from it to the
 * clicked row, matching how every mail client and file manager behaves.
 */
export interface SelectionState {
  ids: Set<number>
  anchor: number | null
}

export const emptySelection: SelectionState = { ids: new Set(), anchor: null }

/** Ctrl/plain checkbox click: flip one row and make it the new range anchor. */
export function toggle(state: SelectionState, id: number): SelectionState {
  const ids = new Set(state.ids)
  if (ids.has(id)) ids.delete(id)
  else ids.add(id)
  return { ids, anchor: id }
}

/**
 * Shift-click: add every row between the current anchor and `id` (inclusive) in the feed's visible
 * order. With no anchor (or an anchor no longer visible) it degrades to a plain toggle-on of `id`.
 * The anchor is left untouched so a second shift-click re-extends from the same origin.
 */
export function selectRange(state: SelectionState, id: number, ordered: number[]): SelectionState {
  const from = state.anchor == null ? -1 : ordered.indexOf(state.anchor)
  const to = ordered.indexOf(id)
  if (from === -1 || to === -1) {
    const ids = new Set(state.ids)
    ids.add(id)
    return { ids, anchor: id }
  }
  const [lo, hi] = from <= to ? [from, to] : [to, from]
  const ids = new Set(state.ids)
  for (let i = lo; i <= hi; i++) ids.add(ordered[i])
  return { ids, anchor: state.anchor }
}

/** Drop a row that left the feed (a `mail:removed` push). Same-ref when it wasn't selected. */
export function prune(state: SelectionState, id: number): SelectionState {
  if (!state.ids.has(id)) return state
  const ids = new Set(state.ids)
  ids.delete(id)
  return { ids, anchor: state.anchor === id ? null : state.anchor }
}

/**
 * The rows an action fired from `id`'s row should hit: the whole selection when `id` is part of it,
 * otherwise just `id`. Lets one context menu serve both a single right-clicked row and a bulk gesture.
 */
export function resolveTargets(ids: Set<number>, id: number): number[] {
  return ids.has(id) ? [...ids] : [id]
}
