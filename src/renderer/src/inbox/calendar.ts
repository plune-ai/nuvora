import type { GoogleCalendarEvent } from '@shared/ipc'

/**
 * Pure calendar presentation (#45): grouping events into days and phrasing their times.
 *
 * A calendar's whole job is saying *when*, so the formatting rules are decisions, not styling —
 * and they live here where they can be tested against fixed clocks rather than whatever time the
 * suite happens to run at.
 */

/** A day's worth of events, in the order they start. */
export interface EventDay {
  /** Local midnight of the day, as its key and sort order. */
  date: number
  events: GoogleCalendarEvent[]
}

/** Local midnight for a moment — the boundary a day groups on. */
export function startOfDay(at: number): number {
  const d = new Date(at)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/**
 * Group events by the day they start on, days in order.
 *
 * A multi-day event appears only on its start day. Repeating it across every day it spans would
 * fill a week's list with one holiday — the sidebar answers "what's next", not "what's in effect".
 */
export function groupByDay(events: GoogleCalendarEvent[]): EventDay[] {
  const days = new Map<number, GoogleCalendarEvent[]>()
  for (const event of events) {
    const key = startOfDay(event.start)
    const bucket = days.get(key)
    if (bucket) bucket.push(event)
    else days.set(key, [event])
  }
  return [...days.entries()]
    .map(([date, list]) => ({ date, events: list.sort((a, b) => a.start - b.start) }))
    .sort((a, b) => a.date - b.date)
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A day heading: `Today`, `Tomorrow`, then a weekday and date. */
export function formatDayHeading(date: number, now: number = Date.now()): string {
  const days = Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Tomorrow'
  const d = new Date(date)
  return `${WEEKDAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]}`
}

/** `HH:MM` in local time. */
function clock(at: number): string {
  const d = new Date(at)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * An event's time, as a row shows it: `All day` when it is, a range when it ends later, and a
 * single time when start and end coincide (which is how a zero-length event arrives).
 *
 * Structural on purpose: it renders both Google events (#45) and the local calendar's
 * display events (#50), which share only these three fields.
 */
export function formatEventTime(event: { allDay: boolean; start: number; end: number }): string {
  if (event.allDay) return 'All day'
  if (event.end > event.start) return `${clock(event.start)} – ${clock(event.end)}`
  return clock(event.start)
}

/** Is this event over? Used to dim what's already passed rather than hiding it mid-day. */
export function isPast(
  event: { allDay: boolean; start: number; end: number },
  now: number = Date.now()
): boolean {
  // An all-day event counts as past only once the day itself has ended.
  if (event.allDay) return startOfDay(now) > startOfDay(event.start)
  return Math.max(event.end, event.start) < now
}
