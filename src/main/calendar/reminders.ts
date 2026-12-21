/**
 * Calendar reminders (#50): one OS notification per event, at its remind time.
 *
 * The snooze pattern (#36) again: `remind_at` (epoch ms) + a `reminded` flag is
 * the whole state machine, a sweep clears what has come due, and the clock and
 * notifier are injected so the scheduler tests against a frozen time with no
 * timers and no Electron. The sweep rides the same 30-second tick as the snooze
 * and scheduled-send sweeps — worst case a reminder fires 30 s late.
 *
 * One notification per *batch*, not per event — a sweep that catches up after
 * sleep must not fire five toasts for five meetings that are all starting now.
 */
import type { Dao } from '@main/db/dao'
import type { CalendarEvent } from '@main/db/models'

export interface CalendarReminderDeps {
  dao: Dao
  /**
   * Raise a user-visible notification. Injected — the OS notification lives in the
   * main entry point (silently skipped where the OS has none), so this stays testable.
   */
  notify: (title: string, body: string) => void
  /** The clock, injected so the sweep tests against a frozen time. Defaults to `Date.now`. */
  now?: () => number
}

export interface CalendarReminders {
  /**
   * Fire every reminder that has come due and not fired yet. Returns how many were
   * consumed (0 = nothing due, the idle tick stays quiet).
   */
  sweep(): number
}

/** The body line for one due reminder: what starts, and when. */
export function reminderText(event: CalendarEvent, now: number): string {
  const at = new Date(event.start_ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  const clock = `${pad(at.getHours())}:${pad(at.getMinutes())}`
  if (event.all_day === 1) {
    const day = `${at.getDate()}.${pad(at.getMonth() + 1)}`
    // An all-day event's reminder can only sensibly say which day, not a time.
    return startOfDay(event.start_ms) === startOfDay(now)
      ? `${event.title} — all day today`
      : `${event.title} — ${day}`
  }
  return `${event.title} — ${clock}`
}

function startOfDay(at: number): number {
  const d = new Date(at)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export function createCalendarReminders(deps: CalendarReminderDeps): CalendarReminders {
  const { dao, notify } = deps
  const now = deps.now ?? Date.now

  return {
    sweep(): number {
      const due = dao.calendar.dueReminders(now())
      if (due.length === 0) return 0

      // Mark everything first, notify only what still deserves it: a cancelled or
      // already-over event consumes its reminder silently — the sweep must not nag
      // about a meeting that ended while the machine slept. (An event whose start
      // has passed but end hasn't still nudges: the meeting is still in progress.)
      const worthIt = due.filter((event) => event.status !== 'cancelled' && event.end_ms > now())
      for (const event of due) dao.calendar.markReminded(event.id)
      if (worthIt.length === 1) {
        notify('Upcoming event', reminderText(worthIt[0], now()))
      } else if (worthIt.length > 1) {
        notify('Upcoming events', `${worthIt.length} events are starting soon.`)
      }
      return due.length
    }
  }
}
