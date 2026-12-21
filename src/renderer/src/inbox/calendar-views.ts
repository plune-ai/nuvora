import type { CalendarEventDto, CalendarEventStatus, CalendarRsvp } from '@shared/ipc'
import { startOfDay } from './calendar'

/**
 * Pure calendar-view math (#50): the day/week/month grids, their list windows,
 * local-input formatting and the label ranges — everything a calendar view
 * decides about *time*, kept out of the components so it can be tested against
 * fixed clocks instead of whatever the suite runs at.
 *
 * Local midnight is the unit: a day is [midnight, next midnight), and every
 * boundary in here is built from `startOfDay` arithmetic so DST transitions
 * (a 23- or 25-hour day) fall out of `Date`'s own normalization.
 */

/** Which representation the calendar panel is showing (#50). */
export type CalendarViewMode = 'day' | 'week' | 'month'

/** Local midnight `n` days from `at`'s day. `n` may be negative. */
export function dayAdd(at: number, n: number): number {
  const d = new Date(at)
  d.setDate(d.getDate() + n)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** Local midnight of the week (Sunday-first) containing `at`. */
export function startOfWeek(at: number): number {
  const d = new Date(at)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - d.getDay())
  return d.getTime()
}

/** The seven local midnights of `anchor`'s week, in order. */
export function weekDays(anchor: number): number[] {
  const start = startOfWeek(anchor)
  return Array.from({ length: 7 }, (_, i) => dayAdd(start, i))
}

/**
 * The month grid: six rows × seven columns of local midnights, starting on
 * Sunday. Fixed 6×7 (rather than a variable row count) keeps cell heights
 * stable across months — a calendar that jumps around is harder to read.
 */
export function monthGrid(anchor: number): number[][] {
  const d = new Date(anchor)
  const first = new Date(d.getFullYear(), d.getMonth(), 1).getTime()
  const gridStart = startOfWeek(first)
  const cells = Array.from({ length: 42 }, (_, i) => dayAdd(gridStart, i))
  const weeks: number[][] = []
  for (let i = 0; i < 6; i++) weeks.push(cells.slice(i * 7, i * 7 + 7))
  return weeks
}

/**
 * The [from, to) window a view lists events over. A day is its own midnight to
 * the next; a week spans its seven midnights; a month spans the whole 6×7 grid
 * (leading/trailing days included — a cell that shows a day shows that day's
 * events), which also defines the query the panel runs.
 */
export function viewBounds(mode: CalendarViewMode, anchor: number): { from: number; to: number } {
  if (mode === 'day') return { from: startOfDay(anchor), to: dayAdd(anchor, 1) }
  if (mode === 'week') return { from: startOfWeek(anchor), to: dayAdd(startOfWeek(anchor), 7) }
  const grid = monthGrid(anchor)
  return { from: grid[0][0], to: dayAdd(grid[5][6], 1) }
}

/** True when an event overlaps the [from, to) window at all. */
export function overlaps(event: { start: number; end: number }, from: number, to: number): boolean {
  return event.start < to && event.end > from
}

/** Events overlapping a given day (its midnight), soonest first. */
export function eventsOnDay(events: DisplayEvent[], day: number): DisplayEvent[] {
  return events.filter((e) => overlaps(e, day, dayAdd(day, 1))).sort((a, b) => a.start - b.start)
}

/**
 * One event as the calendar views render it — local and Google (#45) events
 * merged into one shape. `eventId` is the local row id (null for Google events,
 * which open in Google rather than an editor here).
 */
export interface DisplayEvent {
  key: string
  title: string
  start: number
  end: number
  allDay: boolean
  location: string | null
  status: CalendarEventStatus
  myRsvp: CalendarRsvp | null
  source: 'local' | 'google'
  eventId: number | null
  /** For Google events: the account (or calendar) it came from. */
  sourceLabel: string | null
  /** Epoch ms the reminder fires at; null = none. Cards show a bell when it is set. */
  remindAt: number | null
}

/** Merge the panel's local and Google events into one soonest-first list. */
export function toDisplayEvents(
  local: CalendarEventDto[],
  google: {
    event: { summary: string; start: number; end: number; allDay: boolean; location: string | null }
    accountEmail: string
  }[]
): DisplayEvent[] {
  // The title stays the title: a cancelled event is struck through and captioned
  // "Cancelled" by the views, so a "(cancelled)" suffix would say it a third time.
  const localView: DisplayEvent[] = local.map((e) => ({
    key: `local-${e.id}`,
    title: e.title,
    start: e.start,
    end: e.end,
    allDay: e.allDay,
    location: e.location,
    status: e.status,
    myRsvp: e.myRsvp,
    source: 'local',
    eventId: e.id,
    sourceLabel: null,
    remindAt: e.remindAt
  }))
  const googleView: DisplayEvent[] = google.map((g, i) => ({
    key: `google-${g.accountEmail}-${i}-${g.event.start}`,
    title: g.event.summary,
    start: g.event.start,
    end: g.event.end,
    allDay: g.event.allDay,
    location: g.event.location,
    status: 'confirmed',
    myRsvp: null,
    source: 'google',
    eventId: null,
    sourceLabel: g.accountEmail,
    remindAt: null
  }))
  return [...localView, ...googleView].sort((a, b) => a.start - b.start)
}

/** `HH:MM` in local time. */
export function clock(at: number): string {
  const d = new Date(at)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
]
const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** Header column labels for a week/month grid, Sunday-first. */
export function weekdayLabels(): string[] {
  return [...WEEKDAYS_SHORT]
}

/** The header line for a view: `September 2026`, `Sep 7 – 13`, or `Monday, September 7`. */
export function formatRangeLabel(mode: CalendarViewMode, anchor: number, now: number): string {
  const d = new Date(anchor)
  if (mode === 'month') return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`
  if (mode === 'week') {
    const start = startOfWeek(anchor)
    const end = dayAdd(start, 6)
    const a = new Date(start)
    const b = new Date(end)
    const left = `${MONTHS[a.getMonth()].slice(0, 3)} ${a.getDate()}`
    const right =
      a.getMonth() === b.getMonth()
        ? `${b.getDate()}`
        : `${MONTHS[b.getMonth()].slice(0, 3)} ${b.getDate()}`
    return `${left} – ${right}, ${b.getFullYear()}`
  }
  const sameDay = startOfDay(anchor) === startOfDay(now)
  const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][
    d.getDay()
  ]
  const day = sameDay ? 'Today' : `${weekday}, ${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}`
  return day
}

/** Is the cell a day of the month being viewed (vs a leading/trailing filler)? */
export function inMonth(anchor: number, day: number): boolean {
  return new Date(anchor).getMonth() === new Date(day).getMonth()
}

/** A day cell's label: the date number, `1` for January 1. */
export function dayNumber(day: number): number {
  return new Date(day).getDate()
}

// ---- local-date input round trips (create/edit form) ----

/** Format an epoch ms as a `YYYY-MM-DD` for `<input type="date">` in local time. */
export function toLocalDateInput(at: number): string {
  const d = new Date(at)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Format an epoch ms as a `HH:MM` for `<input type="time">` in local time. */
export function toLocalTimeInput(at: number): string {
  return clock(at)
}

/**
 * Combine `<input type="date">` + `<input type="time">` values into epoch ms,
 * or null when either is malformed or out of range. The native inputs already
 * validate; this is the belt-and-braces parse before the value crosses IPC —
 * hour 25 must roll a user's meeting to "unparseable", not to 1 AM next day.
 */
export function combineLocal(date: string, time: string): number | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(time)
  if (!dateMatch || !timeMatch) return null
  const month = Number(dateMatch[2])
  const day = Number(dateMatch[3])
  const hour = Number(timeMatch[1])
  const minute = Number(timeMatch[2])
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null
  const ms = new Date(Number(dateMatch[1]), month - 1, day, hour, minute).getTime()
  return Number.isFinite(ms) ? ms : null
}

/** Midnight of a `YYYY-MM-DD` date-input value, or null when malformed. */
export function dateInputToMidnight(date: string): number | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!dateMatch) return null
  const month = Number(dateMatch[2])
  const day = Number(dateMatch[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const ms = new Date(Number(dateMatch[1]), month - 1, day).getTime()
  return Number.isFinite(ms) ? ms : null
}

/**
 * Reminder presets for the editor: how long before the start (ms), or 0 for
 * "at start". The editor converts a pick into `start - before`.
 */
export const REMINDER_OPTIONS: { label: string; before: number | null }[] = [
  { label: 'None', before: null },
  { label: 'At start', before: 0 },
  { label: '5 minutes before', before: 5 * 60_000 },
  { label: '15 minutes before', before: 15 * 60_000 },
  { label: '30 minutes before', before: 30 * 60_000 },
  { label: '1 hour before', before: 3_600_000 }
]

/**
 * How a card names a reminder: `At start`, `15 min before`, `1 hour before` — or null
 * when there is none, which is what the bell marker keys off.
 *
 * Deliberately not {@link REMINDER_OPTIONS}: an event imported from an invitation can carry
 * any offset, and reading "None" off a reminder that will actually fire is worse than a
 * clumsy phrase.
 */
export function reminderLabel(start: number, remindAt: number | null): string | null {
  if (remindAt == null) return null
  const minutes = Math.round((start - remindAt) / 60_000)
  if (minutes <= 0) return 'At start'
  // ponytail: whole hours read as hours, anything else stays in minutes. Rounding 90 minutes
  // to "2 hours before" would misstate when the reminder fires; add days if invites grow them.
  if (minutes >= 60 && minutes % 60 === 0) {
    const hours = minutes / 60
    return `${hours} hour${hours === 1 ? '' : 's'} before`
  }
  return `${minutes} min before`
}

/** Reverse of {@link REMINDER_OPTIONS}: the option index a stored remindAt selects. */
export function reminderOptionFor(start: number, remindAt: number | null): number {
  if (remindAt == null) return 0
  const before = start - remindAt
  const at = REMINDER_OPTIONS.findIndex((o) => o.before === before)
  return at === -1 ? 0 : at
}
