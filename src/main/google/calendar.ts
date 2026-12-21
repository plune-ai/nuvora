/**
 * Google Calendar reads (#45).
 *
 * The HTTP call is a thin wrapper; the part worth testing is the mapping, which is why parsing is
 * a separate pure function. Calendar's API models all-day events differently from timed ones
 * (`start.date` vs `start.dateTime`), and getting that wrong shows the user the wrong day.
 */

/** An event, reduced to what a sidebar list shows. */
export interface CalendarEvent {
  id: string
  summary: string
  /** Epoch ms. For an all-day event this is local midnight — see {@link parseEvents}. */
  start: number
  end: number
  allDay: boolean
  location: string | null
  /** The organizer or the calendar's own name, for a multi-calendar list. */
  calendar: string | null
  htmlLink: string | null
}

/** The subset of Google's event resource this reads. */
interface RawEvent {
  id?: string
  summary?: string
  location?: string
  htmlLink?: string
  organizer?: { displayName?: string; email?: string }
  status?: string
  start?: { date?: string; dateTime?: string }
  end?: { date?: string; dateTime?: string }
}

/**
 * An all-day event carries `date` as `YYYY-MM-DD` with no zone. Parsing that with `new Date()`
 * would read it as UTC midnight and show it a day early west of Greenwich, so it is built in local
 * time — the day the user means is the day on their wall calendar.
 */
function parseDateOnly(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime()
}

function parseBoundary(edge: { date?: string; dateTime?: string } | undefined): {
  at: number
  allDay: boolean
} | null {
  if (edge?.dateTime) {
    const at = new Date(edge.dateTime).getTime()
    return Number.isFinite(at) ? { at, allDay: false } : null
  }
  if (edge?.date) {
    const at = parseDateOnly(edge.date)
    return at == null ? null : { at, allDay: true }
  }
  return null
}

/**
 * Map an API response to events, dropping anything unusable.
 *
 * Cancelled events are skipped: `singleEvents` expansion still returns them, and showing a meeting
 * that was called off is worse than showing nothing. An event with no usable start is dropped
 * rather than defaulted — a wrong time on a calendar is a missed meeting.
 */
export function parseEvents(payload: unknown): CalendarEvent[] {
  const items = (payload as { items?: unknown })?.items
  if (!Array.isArray(items)) return []

  const events: CalendarEvent[] = []
  for (const raw of items as RawEvent[]) {
    if (raw?.status === 'cancelled') continue
    const start = parseBoundary(raw?.start)
    if (!start || !raw.id) continue
    const end = parseBoundary(raw?.end)
    events.push({
      id: raw.id,
      summary: raw.summary?.trim() || '(no title)',
      start: start.at,
      // A missing end is treated as an instant, not as "forever".
      end: end?.at ?? start.at,
      allDay: start.allDay,
      location: raw.location?.trim() || null,
      calendar: raw.organizer?.displayName?.trim() || raw.organizer?.email?.trim() || null,
      htmlLink: raw.htmlLink ?? null
    })
  }
  return events.sort((a, b) => a.start - b.start)
}

const CALENDAR_ENDPOINT = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'

/** Cap on a Calendar call, so a hung endpoint can't wedge the sidebar. */
const REQUEST_TIMEOUT_MS = 15_000

export interface FetchEventsParams {
  accessToken: string
  /** Inclusive lower bound, epoch ms. */
  timeMin: number
  /** Exclusive upper bound, epoch ms. */
  timeMax: number
  maxResults?: number
}

/**
 * Fetch the primary calendar's events in a window.
 *
 * `singleEvents` expands recurrence into individual occurrences — without it a weekly standup
 * arrives once, with a rule the client would have to evaluate itself.
 */
export async function fetchEvents(
  params: FetchEventsParams,
  fetchImpl: typeof fetch = fetch
): Promise<CalendarEvent[]> {
  const query = new URLSearchParams({
    timeMin: new Date(params.timeMin).toISOString(),
    timeMax: new Date(params.timeMax).toISOString(),
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: String(params.maxResults ?? 50)
  })

  const res = await fetchImpl(`${CALENDAR_ENDPOINT}?${query.toString()}`, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!res.ok) {
    // Google's error body names the actual cause — an API not enabled on the OAuth client's
    // project, a workspace admin block, a missing scope — which is the difference between "fix
    // the project config" and "try again later". Surface it; the bare status alone turned every
    // failure into an endless, unexplainable Retry (#210).
    let detail: string | null = null
    try {
      const body = (await res.json()) as { error?: { message?: unknown } }
      if (typeof body?.error?.message === 'string') detail = body.error.message
    } catch {
      // No body or not JSON — the status alone is still reported.
    }
    throw new Error(`Calendar request failed (${res.status})${detail ? `: ${detail}` : ''}`)
  }
  return parseEvents(await res.json())
}
