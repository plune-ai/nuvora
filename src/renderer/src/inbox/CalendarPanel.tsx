import { useCallback, useEffect, useRef, useState } from 'react'
import { useEscapeToClose } from '../hooks/useEscapeToClose'
import type {
  AccountSummary,
  CalendarEventDto,
  CalendarRsvp,
  GoogleCalendarResult
} from '@shared/ipc'
import { accountLabel, errorText } from './util'
import { formatEventTime, isPast, startOfDay } from './calendar'
import {
  combineLocal,
  dateInputToMidnight,
  dayAdd,
  dayNumber,
  eventsOnDay,
  formatRangeLabel,
  inMonth,
  monthGrid,
  reminderOptionFor,
  REMINDER_OPTIONS,
  startOfWeek,
  toDisplayEvents,
  toLocalDateInput,
  toLocalTimeInput,
  viewBounds,
  weekdayLabels,
  type CalendarViewMode,
  type DisplayEvent
} from './calendar-views'

/**
 * The calendar (#50): Nuvora's own event store — hand-made events plus events
 * imported from iCal invitations in the mail — shown as day / week / month
 * views, with a Google account's events merged in read-only when its calendar
 * grant exists (#45; consent is still asked there, as a footer hint, so the
 * merged view can't silently miss a calendar).
 *
 * Times are epoch ms everywhere; the grid math lives in `calendar-views.ts`
 * where it's unit-tested against fixed clocks.
 */

type LoadState = 'loading' | 'ready' | 'error'

/** Google accounts whose calendar grant is missing — offered a Connect in the footer. */
interface GoogleHint {
  accountId: number
  email: string
}

/** One Google account's calendar fetch outcome, with the identity it came from. */
interface GoogleFetch {
  accountId: number
  email: string
  result: GoogleCalendarResult
}

/** The narrowed error outcome — the only shape the error footer reads. */
interface GoogleFetchError {
  accountId: number
  email: string
  result: { ok: false; reason: 'error'; message: string }
}

const MODES: { value: CalendarViewMode; label: string }[] = [
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' }
]

export interface CalendarPanelProps {
  accounts: AccountSummary[]
  onClose: () => void
}

function CalendarPanel({ accounts, onClose }: CalendarPanelProps): React.JSX.Element {
  // The clock is read once, when the panel mounts — headings must not shift mid-render.
  const [now] = useState(() => Date.now())
  const [mode, setMode] = useState<CalendarViewMode>('week')
  const [anchor, setAnchor] = useState(() => startOfDay(Date.now()))
  // The panel's own events, kept as their full DTOs (details/edit need the fields the
  // grid rows don't carry) plus the merged display list the views render.
  const [localEvents, setLocalEvents] = useState<CalendarEventDto[]>([])
  const [events, setEvents] = useState<DisplayEvent[]>([])
  const [state, setState] = useState<LoadState>('loading')
  const [googleHints, setGoogleHints] = useState<GoogleHint[]>([])
  /** Google fetch failures with their actual reason — a bare "retry" hid the cause (#210). */
  const [googleErrors, setGoogleErrors] = useState<GoogleFetchError[]>([])
  const [editor, setEditor] = useState<
    { kind: 'create'; start: number } | { kind: 'edit'; event: CalendarEventDto } | null
  >(null)
  const [detailsId, setDetailsId] = useState<number | null>(null)

  const load = useCallback((): void => {
    const bounds = viewBounds(mode, anchor)
    const googleAccounts = accounts.filter((a) => a.provider === 'gmail')
    /** One Google account's fetch, never rejecting — a failure is a footer note, not a dead panel. */
    const fetchGoogle = (a: AccountSummary): Promise<GoogleFetch> =>
      window.mailAPI
        .googleCalendarEvents(a.id, bounds.from, bounds.to)
        .then((result): GoogleFetch => ({ accountId: a.id, email: a.email, result }))
        .catch((): GoogleFetch => ({
          accountId: a.id,
          email: a.email,
          result: { ok: false, reason: 'error', message: 'Request failed.' }
        }))
    Promise.all([
      window.mailAPI.listCalendarEvents(bounds.from, bounds.to),
      Promise.all(googleAccounts.map(fetchGoogle))
    ])
      .then(([localEvents, googleResults]) => {
        const mergedGoogle: Parameters<typeof toDisplayEvents>[1] = []
        const hints: GoogleHint[] = []
        const errors: GoogleFetchError[] = []
        for (const g of googleResults) {
          if (g.result.ok) {
            for (const e of g.result.events) {
              mergedGoogle.push({ event: e, accountEmail: g.email })
            }
          } else if (g.result.reason === 'consent-required') {
            hints.push({ accountId: g.accountId, email: g.email })
          } else {
            // A network/API miss carries Google's own reason in the message — shown, not
            // swallowed: a disabled Calendar API and a flaky network need different fixes (#210).
            errors.push({ accountId: g.accountId, email: g.email, result: g.result })
          }
        }
        setLocalEvents(localEvents)
        setEvents(toDisplayEvents(localEvents, mergedGoogle))
        setGoogleHints(hints)
        setGoogleErrors(errors)
        setState('ready')
      })
      .catch((e) => {
        console.error('[calendar] load failed:', e)
        setState('error')
      })
  }, [mode, anchor, accounts])

  useEffect(() => {
    load()
  }, [load])

  const step = useCallback(
    (dir: -1 | 1): void => {
      setAnchor((a) =>
        mode === 'day' ? dayAdd(a, dir) : mode === 'week' ? dayAdd(a, dir * 7) : monthStep(a, dir)
      )
    },
    [mode]
  )

  const details = detailsId != null ? (localEvents.find((e) => e.id === detailsId) ?? null) : null

  return (
    <section className="integration" aria-label="Calendar">
      <header className="integration__header">
        <span className="integration__icon" aria-hidden="true">
          📅
        </span>
        <span className="integration__name">Calendar</span>
        <div className="cal-modes" role="tablist" aria-label="Calendar view">
          {MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              role="tab"
              aria-selected={mode === m.value}
              className={`cal-modes__btn${mode === m.value ? ' cal-modes__btn--active' : ''}`}
              onClick={() => setMode(m.value)}
            >
              {m.label}
            </button>
          ))}
        </div>
        <span className="cal-range">{formatRangeLabel(mode, anchor, now)}</span>
        <button type="button" className="cal-nav" aria-label="Previous" onClick={() => step(-1)}>
          ‹
        </button>
        <button type="button" className="cal-nav" onClick={() => setAnchor(startOfDay(Date.now()))}>
          Today
        </button>
        <button type="button" className="cal-nav" aria-label="Next" onClick={() => step(1)}>
          ›
        </button>
        <span className="cal-header__spacer" />
        <button
          type="button"
          className="compose__send"
          disabled={accounts.length === 0}
          onClick={() => setEditor({ kind: 'create', start: nextHour(now) })}
        >
          New event
        </button>
        <button type="button" className="compose__close" aria-label="Close" onClick={onClose}>
          ✕
        </button>
      </header>

      <div className="calendar__body">
        {state === 'loading' ? <p className="msg-list__empty">Loading…</p> : null}
        {state === 'error' ? (
          <p className="compose__error" role="alert">
            Couldn’t load the calendar.{' '}
            <button type="button" onClick={load}>
              Try again
            </button>
          </p>
        ) : null}

        {state === 'ready' && mode === 'month' ? (
          <MonthView
            anchor={anchor}
            now={now}
            events={events}
            onOpenDay={(day) => {
              setAnchor(day)
              setMode('day')
            }}
            onOpenEvent={setDetailsId}
          />
        ) : null}

        {state === 'ready' && mode === 'week' ? (
          <WeekView anchor={anchor} now={now} events={events} onOpenEvent={setDetailsId} />
        ) : null}

        {state === 'ready' && mode === 'day' ? (
          <DayView anchor={anchor} now={now} events={events} onOpenEvent={setDetailsId} />
        ) : null}

        {googleHints.length > 0 || googleErrors.length > 0 ? (
          <div className="cal-footer">
            {googleHints.map((h) => (
              <ConnectHint key={h.accountId} hint={h} onConnected={load} />
            ))}
            {googleErrors.map((g) => (
              <p
                key={g.accountId}
                className="cal-footer__note cal-footer__note--error"
                role="alert"
              >
                {g.email}’s calendar couldn’t be loaded: {g.result.message}
                <span className="cal-footer__actions">
                  <button type="button" onClick={load}>
                    Retry
                  </button>
                  {/* The escape hatch (#210): a broken grant — revoked, wrong scopes, a moved
                      project — can't be fixed by retrying. Drop it and start the consent over. */}
                  <button
                    type="button"
                    onClick={() => {
                      window.mailAPI
                        .disconnectGoogle(g.accountId, 'calendar')
                        .then(() => {
                          setGoogleErrors((errs) => errs.filter((e) => e.accountId !== g.accountId))
                          setGoogleHints((hints) => [
                            ...hints,
                            { accountId: g.accountId, email: g.email }
                          ])
                        })
                        .catch((e) => console.error('[calendar] disconnect failed:', e))
                    }}
                  >
                    Reconnect
                  </button>
                </span>
              </p>
            ))}
          </div>
        ) : null}
      </div>

      {editor ? (
        <EventEditor
          accounts={accounts}
          target={editor}
          onClose={() => setEditor(null)}
          onSaved={() => {
            setEditor(null)
            load()
          }}
        />
      ) : null}

      {details ? (
        <EventDetails
          key={details.id}
          event={details}
          now={now}
          accounts={accounts}
          onClose={() => setDetailsId(null)}
          onChanged={load}
          onEdit={(event) => setEditor({ kind: 'edit', event })}
        />
      ) : null}
    </section>
  )
}

/** Local midnight `n` months from `anchor`'s month, clamped to a real day. */
function monthStep(anchor: number, n: number): number {
  const d = new Date(anchor)
  return new Date(d.getFullYear(), d.getMonth() + n, 1).getTime()
}

/** The next full hour from `at` — the default start for a hand-made event. */
function nextHour(at: number): number {
  const d = new Date(at)
  d.setHours(d.getHours() + 1, 0, 0, 0)
  return d.getTime()
}

/** The seven local midnights of `anchor`'s week — the week view's columns. */
function weekDays(anchor: number): number[] {
  const start = startOfWeek(anchor)
  return Array.from({ length: 7 }, (_, i) => dayAdd(start, i))
}

/** The event chips a month cell shows before folding the rest into "+N more". */
const MAX_CHIPS = 3

function MonthView({
  anchor,
  now,
  events,
  onOpenDay,
  onOpenEvent
}: {
  anchor: number
  now: number
  events: DisplayEvent[]
  onOpenDay: (day: number) => void
  onOpenEvent: (id: number) => void
}): React.JSX.Element {
  const grid = monthGrid(anchor)
  return (
    <div className="cal-month" role="grid" aria-label="Month view">
      <div className="cal-month__weekdays" aria-hidden="true">
        {weekdayLabels().map((w) => (
          <span key={w} className="cal-month__weekday">
            {w}
          </span>
        ))}
      </div>
      {grid.map((week, wi) => (
        <div key={wi} className="cal-month__row" role="row">
          {week.map((day) => {
            const dayEvents = eventsOnDay(events, day)
            const shown = dayEvents.slice(0, MAX_CHIPS)
            const hidden = dayEvents.length - shown.length
            const outside = !inMonth(anchor, day)
            const today = startOfDay(now) === day
            return (
              <div
                key={day}
                className={`cal-month__cell${outside ? ' cal-month__cell--outside' : ''}${
                  today ? ' cal-month__cell--today' : ''
                }`}
                role="gridcell"
              >
                <button type="button" className="cal-month__day" onClick={() => onOpenDay(day)}>
                  {dayNumber(day)}
                </button>
                {shown.map((e) => (
                  <button
                    key={e.key}
                    type="button"
                    className={`cal-chip${e.source === 'google' ? ' cal-chip--google' : ''}${
                      e.status === 'cancelled' ? ' cal-chip--cancelled' : ''
                    }${isPast(e, now) ? ' cal-chip--past' : ''}`}
                    onClick={() => (e.eventId != null ? onOpenEvent(e.eventId) : undefined)}
                    disabled={e.eventId == null}
                    title={e.title}
                  >
                    {e.allDay ? null : <span className="cal-chip__time">{clockOf(e.start)}</span>}
                    <span className="cal-chip__title">{e.title}</span>
                  </button>
                ))}
                {hidden > 0 ? (
                  <button
                    type="button"
                    className="cal-chip cal-chip--more"
                    onClick={() => onOpenDay(day)}
                  >
                    +{hidden} more
                  </button>
                ) : null}
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}

function WeekView({
  anchor,
  now,
  events,
  onOpenEvent
}: {
  anchor: number
  now: number
  events: DisplayEvent[]
  onOpenEvent: (id: number) => void
}): React.JSX.Element {
  const days = weekDays(anchor)
  return (
    <div className="cal-week" role="grid" aria-label="Week view">
      {days.map((day) => {
        const dayEvents = eventsOnDay(events, day)
        const today = startOfDay(now) === day
        return (
          <section key={day} className="cal-week__day" role="columnheader">
            <h3 className={`cal-week__heading${today ? ' cal-week__heading--today' : ''}`}>
              {weekdayShort(day)} {dayNumber(day)}
            </h3>
            <div className="cal-week__events">
              {dayEvents.length === 0 ? <span className="cal-week__empty" /> : null}
              {dayEvents.map((e) => (
                <button
                  key={e.key}
                  type="button"
                  className={`cal-event${e.source === 'google' ? ' cal-event--google' : ''}${
                    isPast(e, now) ? ' cal-event--past' : ''
                  }${e.status === 'cancelled' ? ' cal-event--cancelled' : ''}`}
                  onClick={() => (e.eventId != null ? onOpenEvent(e.eventId) : undefined)}
                  disabled={e.eventId == null}
                >
                  <span className="cal-event__time">{formatEventTime(e)}</span>
                  <span className="cal-event__title">{e.title}</span>
                  {e.location ? <span className="calendar__location">{e.location}</span> : null}
                </button>
              ))}
            </div>
          </section>
        )
      })}
    </div>
  )
}

function DayView({
  anchor,
  now,
  events,
  onOpenEvent
}: {
  anchor: number
  now: number
  events: DisplayEvent[]
  onOpenEvent: (id: number) => void
}): React.JSX.Element {
  const dayEvents = eventsOnDay(events, startOfDay(anchor))
  if (dayEvents.length === 0) {
    return <p className="msg-list__empty">Nothing scheduled this day.</p>
  }
  return (
    <div className="cal-day" role="list" aria-label="Day view">
      {dayEvents.map((e) => (
        <button
          key={e.key}
          type="button"
          role="listitem"
          className={`cal-event cal-event--row${e.source === 'google' ? ' cal-event--google' : ''}${
            isPast(e, now) ? ' cal-event--past' : ''
          }${e.status === 'cancelled' ? ' cal-event--cancelled' : ''}`}
          onClick={() => (e.eventId != null ? onOpenEvent(e.eventId) : undefined)}
          disabled={e.eventId == null}
        >
          <span className="cal-event__time">{formatEventTime(e)}</span>
          <span className="cal-event__title">
            {e.title}
            {e.source === 'google' && e.sourceLabel ? (
              <span className="cal-event__source"> · {e.sourceLabel}</span>
            ) : null}
          </span>
          {e.location ? <span className="calendar__location">{e.location}</span> : null}
        </button>
      ))}
    </div>
  )
}

/** One Google account's consent hint — the #45 flow, embedded in the merged view. */
function ConnectHint({
  hint,
  onConnected
}: {
  hint: GoogleHint
  onConnected: () => void
}): React.JSX.Element {
  const [connecting, setConnecting] = useState(false)
  // The consent flow runs in the system browser and can outlive the user's patience (its own
  // timeout is three minutes). "Cancel" stops *waiting* — the late promise result is ignored,
  // so a consent completed after cancelling does nothing here until the next load (#210).
  const ignoreResult = useRef(false)

  const connect = useCallback((): void => {
    ignoreResult.current = false
    setConnecting(true)
    window.mailAPI
      .connectGoogle(hint.accountId, 'calendar')
      .then((result) => {
        if (ignoreResult.current) return
        setConnecting(false)
        if (result.ok) onConnected()
      })
      .catch(() => {
        if (!ignoreResult.current) setConnecting(false)
      })
  }, [hint.accountId, onConnected])

  const cancel = useCallback((): void => {
    ignoreResult.current = true
    setConnecting(false)
  }, [])

  return (
    <p className="cal-footer__note">
      {hint.email}’s calendar isn’t connected.{' '}
      {connecting ? (
        <>
          <button type="button" disabled>
            Waiting for Google…
          </button>{' '}
          <button type="button" onClick={cancel}>
            Cancel
          </button>
        </>
      ) : (
        <button type="button" onClick={connect}>
          Connect
        </button>
      )}
    </p>
  )
}

/** `HH:MM` for a month-cell chip. */
function clockOf(at: number): string {
  const d = new Date(at)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** The label of a week-day header: `Mon`. */
function weekdayShort(day: number): string {
  return weekdayLabels()[new Date(day).getDay()]
}

const RSVP_CHOICES: { value: CalendarRsvp; label: string }[] = [
  { value: 'accepted', label: 'Going' },
  { value: 'tentative', label: 'Maybe' },
  { value: 'declined', label: 'Can’t go' }
]

function EventDetails({
  event: initial,
  now,
  accounts,
  onClose,
  onChanged,
  onEdit
}: {
  event: CalendarEventDto
  now: number
  accounts: AccountSummary[]
  onClose: () => void
  onChanged: () => void
  onEdit: (event: CalendarEventDto) => void
}): React.JSX.Element {
  useEscapeToClose(onClose)
  // The panel's snapshot is the starting point; an RSVP made here replaces it from
  // the service's response so the chips reflect what was actually recorded.
  const [event, setEvent] = useState<CalendarEventDto>(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const rsvp = useCallback(
    (reply: CalendarRsvp): void => {
      setBusy(true)
      window.mailAPI
        .setCalendarRsvp(event.id, reply)
        .then((result) => {
          setBusy(false)
          if (result.ok) {
            setEvent(result.event)
            onChanged()
          } else setError(result.message)
        })
        .catch((e) => {
          setBusy(false)
          setError(errorText(e))
        })
    },
    [event.id, onChanged]
  )

  const remove = useCallback((): void => {
    setBusy(true)
    window.mailAPI
      .deleteCalendarEvent(event.id)
      .then(() => {
        setBusy(false)
        onChanged()
        onClose()
      })
      .catch((e) => {
        setBusy(false)
        setError(errorText(e))
      })
  }, [event.id, onChanged, onClose])

  const accountEmail = accounts.find((a) => a.id === event.accountId)?.email.toLowerCase() ?? null
  const canRsvp =
    event.organizerEmail != null &&
    accountEmail != null &&
    event.organizerEmail.toLowerCase() !== accountEmail
  const over = event.end < now

  return (
    <div className="compose-overlay" role="dialog" aria-modal="true" aria-label="Event details">
      <div className="compose cal-editor">
        <header className="compose__header">
          <span className="compose__title">{event.title}</span>
          <button type="button" className="compose__close" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </header>
        <div className="compose__form cal-editor__body">
          <p className="cal-editor__when">
            {formatEventTime(event)}
            {over ? <span className="cal-event--past-note"> · past</span> : null}
          </p>
          {event.location ? <p className="cal-editor__line">📍 {event.location}</p> : null}
          {event.description ? <p className="cal-editor__line">{event.description}</p> : null}
          {event.organizerEmail ? (
            <p className="cal-editor__line">
              Organizer: {event.organizerName ?? event.organizerEmail}
            </p>
          ) : null}
          {canRsvp ? (
            <div className="cal-editor__rsvp" role="group" aria-label="Your reply">
              {RSVP_CHOICES.map((choice) => (
                <button
                  key={choice.value}
                  type="button"
                  disabled={busy}
                  className={`cal-rsvp${event.myRsvp === choice.value ? ' cal-rsvp--active' : ''}`}
                  onClick={() => rsvp(choice.value)}
                >
                  {choice.label}
                  {event.myRsvp === choice.value ? ' ✓' : ''}
                </button>
              ))}
              <span className="cal-editor__rsvp-hint">
                {event.myRsvp == null ? 'You haven’t replied yet.' : `Replied ${event.myRsvp}.`}
              </span>
            </div>
          ) : null}
          {error ? (
            <p className="compose__error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <footer className="compose__footer cal-editor__footer">
          <button
            type="button"
            className="inbox-bulkbar__btn inbox-bulkbar__btn--danger"
            disabled={busy}
            onClick={remove}
          >
            Delete
          </button>
          <button
            type="button"
            className="inbox-bulkbar__btn"
            disabled={busy}
            onClick={() => {
              onClose()
              onEdit(event)
            }}
          >
            Edit
          </button>
        </footer>
      </div>
    </div>
  )
}

function EventEditor({
  accounts,
  target,
  onClose,
  onSaved
}: {
  accounts: AccountSummary[]
  target: { kind: 'create'; start: number } | { kind: 'edit'; event: CalendarEventDto }
  onClose: () => void
  onSaved: () => void
}): React.JSX.Element {
  useEscapeToClose(onClose)
  const editing = target.kind === 'edit' ? target.event : null
  // The form's initial window: the event being edited, or the hour the editor was
  // opened from — read once at mount via the lazy initializers (never per render).
  const initialStart = target.kind === 'create' ? target.start : target.event.start
  const [accountId, setAccountId] = useState<number>(editing?.accountId ?? accounts[0]?.id ?? 0)
  const [title, setTitle] = useState(editing?.title ?? '')
  const [location, setLocation] = useState(editing?.location ?? '')
  const [description, setDescription] = useState(editing?.description ?? '')
  const [allDay, setAllDay] = useState(editing?.allDay ?? false)
  const [date, setDate] = useState(() => toLocalDateInput(initialStart))
  const [from, setFrom] = useState(() => toLocalTimeInput(initialStart))
  const [to, setTo] = useState(() =>
    toLocalTimeInput(editing ? editing.end : initialStart + 3_600_000)
  )
  const [reminder, setReminder] = useState(() => {
    if (!editing) return 1 // "At start"
    return reminderOptionFor(editing.start, editing.remindAt)
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = (): void => {
    const trimmed = title.trim()
    if (!trimmed) {
      setError('The event needs a title.')
      return
    }
    let start: number | null
    let end: number | null
    if (allDay) {
      const midnight = dateInputToMidnight(date)
      start = midnight
      end = midnight == null ? null : midnight + 86_400_000 // exclusive end: the whole day
    } else {
      start = combineLocal(date, from)
      end = combineLocal(date, to)
    }
    if (start == null || end == null) {
      setError('Pick a valid date and time.')
      return
    }
    if (end < start) {
      setError('The event can’t end before it starts.')
      return
    }
    const remindBefore = REMINDER_OPTIONS[reminder]?.before
    const remindAt =
      !allDay && remindBefore != null && Number.isFinite(remindBefore) ? start - remindBefore : null

    setBusy(true)
    // Create and update answer differently (a data refusal vs a null), so each is
    // normalized to the same {ok, message} the form can show.
    const op =
      editing != null
        ? window.mailAPI
            .updateCalendarEvent(editing.id, {
              title: trimmed,
              description: description.trim() || null,
              location: location.trim() || null,
              start,
              end,
              allDay,
              remindAt
            })
            .then((r): { ok: true } | { ok: false; message: string } =>
              r ? { ok: true } : { ok: false, message: 'That event is no longer on the calendar.' }
            )
        : window.mailAPI.createCalendarEvent({
            accountId,
            title: trimmed,
            description: description.trim() || null,
            location: location.trim() || null,
            start,
            end,
            allDay,
            remindAt
          })
    op.then((result) => {
      setBusy(false)
      if (result.ok) onSaved()
      else setError(result.message)
    }).catch((e) => {
      setBusy(false)
      setError(errorText(e))
    })
  }

  return (
    <div className="compose-overlay" role="dialog" aria-modal="true" aria-label="Event editor">
      <div className="compose cal-editor">
        <header className="compose__header">
          <span className="compose__title">{editing ? 'Edit event' : 'New event'}</span>
          <button type="button" className="compose__close" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </header>
        <form
          className="compose__form cal-editor__body"
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          <label className="compose__label">
            Title
            <input
              className="compose__subject"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              autoFocus
              placeholder="Team sync…"
            />
          </label>
          <label className="compose__label">
            Account
            <select
              className="calendar__account"
              value={accountId}
              onChange={(e) => setAccountId(Number(e.target.value))}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountLabel(a)}
                </option>
              ))}
            </select>
          </label>
          <label className="compose__label cal-editor__check">
            <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />
            All day
          </label>
          <label className="compose__label">
            Date
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="cal-editor__input"
            />
          </label>
          {!allDay ? (
            <div className="cal-editor__times">
              <label className="compose__label">
                From
                <input
                  type="time"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                  className="cal-editor__input"
                />
              </label>
              <label className="compose__label">
                To
                <input
                  type="time"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                  className="cal-editor__input"
                />
              </label>
            </div>
          ) : null}
          <label className="compose__label">
            Reminder
            <select
              className="calendar__account"
              value={reminder}
              onChange={(e) => setReminder(Number(e.target.value))}
              disabled={allDay}
            >
              {REMINDER_OPTIONS.map((o, i) => (
                <option key={o.label} value={i}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="compose__label">
            Location
            <input
              className="compose__subject"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="Office, https://meet…"
            />
          </label>
          <label className="compose__label">
            Notes
            <textarea
              className="compose__body cal-editor__notes"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
            />
          </label>
          {error ? (
            <p className="compose__error" role="alert">
              {error}
            </p>
          ) : null}
          <footer className="compose__footer cal-editor__footer">
            <button type="button" className="inbox-bulkbar__clear" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="compose__send" disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </footer>
        </form>
      </div>
    </div>
  )
}

export default CalendarPanel
