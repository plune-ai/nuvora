/**
 * Pure snooze helpers (#36): preset return times, the custom-time parser, and the label a
 * snoozed row shows. Kept out of the components so they unit-test directly (Vitest has no DOM
 * here) — the same split `util.ts` uses.
 *
 * Every function takes `now` so the results are deterministic to test. All arithmetic is in
 * LOCAL time on purpose: "tonight" and "tomorrow morning" are what the clock on the wall says,
 * not UTC.
 */

/** Evening cut-off for the "Later today" preset. */
const EVENING_HOUR = 18
/** Morning hour every next-day preset lands on. */
const MORNING_HOUR = 8

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
] as const

export interface SnoozePreset {
  /** Stable identity for a React key / test assertion. */
  key: 'tonight' | 'tomorrow' | 'nextWeek'
  label: string
  /** Epoch ms the message returns. */
  at: number
}

/** `now` shifted by whole days, snapped to `hour:00:00.000` local. */
function atHour(now: number, addDays: number, hour: number): number {
  const d = new Date(now)
  d.setDate(d.getDate() + addDays)
  d.setHours(hour, 0, 0, 0)
  return d.getTime()
}

/**
 * The three offered return times, **already filtered to the future** — a preset whose moment has
 * passed (asking for "Later today" at 23:00) is dropped rather than offered, because the service
 * refuses a past timestamp anyway. So this can return fewer than three, and after 18:00 it does.
 */
export function snoozePresets(now: number = Date.now()): SnoozePreset[] {
  const monday = new Date(now)
  // getDay(): 0=Sun..6=Sat. Days until the NEXT Monday — never 0, so "next week" is always a
  // different day than today (7 when today is already Monday).
  const untilMonday = ((8 - monday.getDay()) % 7 || 7) as number

  return (
    [
      { key: 'tonight', label: 'Later today', at: atHour(now, 0, EVENING_HOUR) },
      { key: 'tomorrow', label: 'Tomorrow morning', at: atHour(now, 1, MORNING_HOUR) },
      { key: 'nextWeek', label: 'Next week', at: atHour(now, untilMonday, MORNING_HOUR) }
    ] as SnoozePreset[]
  ).filter((p) => p.at > now)
}

/**
 * Turn the value of an `<input type="datetime-local">` into an epoch ms, or null when it is
 * blank, unparseable, or already past — the three cases where there is nothing to snooze to.
 * The input has no timezone, so `new Date(value)` reads it as local time, which is what the
 * user picked.
 */
export function parseCustomSnooze(value: string, now: number = Date.now()): number | null {
  const at = new Date(value).getTime()
  if (!Number.isFinite(at) || at <= now) return null
  return at
}

/** `YYYY-MM-DDTHH:MM` in local time — the `min` attribute / initial value of the custom picker. */
export function toDateTimeLocal(at: number): string {
  const d = new Date(at)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

/**
 * When a snoozed message comes back, phrased for a list row: `Today 18:00` / `Tomorrow 08:00`
 * for the near cases, a weekday within the coming week, then a date. Mirrors the shape of
 * {@link formatMessageTime} — short enough to sit in a row without wrapping.
 */
export function formatSnoozeReturn(at: number, now: number = Date.now()): string {
  const d = new Date(at)
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  // Compare calendar days, not elapsed hours: 23:00 → 01:00 is "tomorrow" even though it's 2h out.
  const startOfToday = new Date(now)
  startOfToday.setHours(0, 0, 0, 0)
  const days = Math.floor((atHour(at, 0, 0) - startOfToday.getTime()) / 86_400_000)

  if (days <= 0) return `Today ${time}`
  if (days === 1) return `Tomorrow ${time}`
  if (days < 7) return `${WEEKDAYS[d.getDay()]} ${time}`
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${time}`
}
