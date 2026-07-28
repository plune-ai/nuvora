/**
 * Pure snooze helpers (#36): preset return times and the label a snoozed row shows. Kept out of
 * the components so they unit-test directly (Vitest has no DOM here) — the same split `util.ts`
 * uses. The datetime-input parser/formatter live in `util.ts`, shared with send-later (#37).
 *
 * Every function takes `now` so the results are deterministic to test. All arithmetic is in
 * LOCAL time on purpose: "tonight" and "tomorrow morning" are what the clock on the wall says,
 * not UTC.
 */

/** Evening cut-off for the "Later today" preset. */
const EVENING_HOUR = 18
/** Morning hour every next-day preset lands on. */
const MORNING_HOUR = 8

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
