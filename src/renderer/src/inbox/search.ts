import type { SearchFilters } from '@shared/ipc'

/**
 * Renderer-side pure helpers for full-text search (#33). The React search box / filter bar in
 * InboxApp are untested glue (no DOM under Vitest); the parts with a decision in them — parsing
 * the highlighted excerpt and mapping the filter form to the IPC contract — live here and are
 * unit-tested directly (test/inbox-search.test.ts).
 */

/** One run of an FTS5 snippet: `hit` runs are the matched terms (rendered in <mark>), the rest plain. */
export interface HighlightSegment {
  text: string
  hit: boolean
}

/**
 * Split an FTS5 `snippet()` excerpt into plain / matched runs. The excerpt wraps each hit in the
 * literal `<mark>…</mark>` the DAO asked FTS5 for, but does NOT HTML-escape the surrounding message
 * text — so it must NEVER be handed to `dangerouslySetInnerHTML` (a subject like `<img onerror=…>`
 * would then execute). Instead we return the runs as plain strings the caller renders as React text
 * nodes (auto-escaped), tagging the hit runs so it can wrap just those in <mark>.
 *
 * `<mark>` doubles as our sentinel: `snippet()` always emits balanced pairs, so plain/hit strictly
 * alternate and the run's parity is its original split index.
 * ponytail: message text that literally contains "<mark>" would be mis-split (a stray bold, never an
 * injection — every run is still a text node). Rare and harmless; not worth unique sentinels here.
 */
export function splitHighlight(excerpt: string): HighlightSegment[] {
  const segments: HighlightSegment[] = []
  const parts = excerpt.split(/<mark>|<\/mark>/)
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === '') continue // adjacent delimiters / string edges yield empty runs — drop them
    segments.push({ text: parts[i], hit: i % 2 === 1 })
  }
  return segments
}

/** Raw search-filter form state — every field a string from a native input; '' / false = unset. */
export interface SearchForm {
  /** Selected account id as a string, or '' for all accounts. */
  accountId: string
  /** Selected folder id as a string, or '' for all folders. */
  folderId: string
  /** Inclusive lower-bound day, `YYYY-MM-DD` from an `<input type="date">`, or ''. */
  from: string
  /** Inclusive upper-bound day, `YYYY-MM-DD` from an `<input type="date">`, or ''. */
  to: string
  hasAttachments: boolean
}

export const emptySearchForm: SearchForm = {
  accountId: '',
  folderId: '',
  from: '',
  to: '',
  hasAttachments: false
}

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * Local start-of-day epoch ms for a `YYYY-MM-DD`, or null if unparseable. We build the Date from
 * numeric parts (local time) rather than `new Date('YYYY-MM-DD')`, which JS parses as UTC midnight
 * and would shift the boundary by the timezone offset.
 */
export function dayStartMs(ymd: string): number | null {
  const m = YMD.exec(ymd)
  if (!m) return null
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0).getTime()
}

/** Local end-of-day (inclusive) epoch ms for a `YYYY-MM-DD`, or null if unparseable. */
export function dayEndMs(ymd: string): number | null {
  const m = YMD.exec(ymd)
  if (!m) return null
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999).getTime()
}

/**
 * Map the raw form to the IPC {@link SearchFilters}: blank fields are omitted (no constraint),
 * account/folder become numeric ids, the date range becomes an inclusive local-day ms window
 * (end-of-day for `to`, so picking today still matches mail that arrived earlier today), and
 * `hasAttachments` is set only when ticked.
 */
export function buildFilters(form: SearchForm): SearchFilters {
  const filters: SearchFilters = {}
  if (form.accountId !== '') filters.accountId = Number(form.accountId)
  if (form.folderId !== '') filters.folderId = Number(form.folderId)
  const from = dayStartMs(form.from)
  if (from != null) filters.dateFrom = from
  const to = dayEndMs(form.to)
  if (to != null) filters.dateTo = to
  if (form.hasAttachments) filters.hasAttachments = true
  return filters
}
