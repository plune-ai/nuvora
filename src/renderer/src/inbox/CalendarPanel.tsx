import { useCallback, useEffect, useRef, useState } from 'react'
import { useEscapeToClose } from '../hooks/useEscapeToClose'
import type {
  AccountSummary,
  CalendarEventDto,
  CalendarRsvp,
  GoogleCalendarResult
} from '@shared/ipc'
import { accountLabel, errorText } from './util'
import { formatDayHeading, formatEventTime, isPast, startOfDay } from './calendar'
import Icon from './icons'
import {
  clock,
  combineLocal,
  dateInputToMidnight,
  dayAdd,
  dayNumber,
  eventsOnDay,
  formatRangeLabel,
  inMonth,
  monthGrid,
  reminderLabel,
  reminderOptionFor,
  REMINDER_OPTIONS,
  toDisplayEvents,
  toLocalDateInput,
  toLocalTimeInput,
  viewBounds,
  weekDays,
  weekdayLabels,
  type CalendarViewMode,
  type DisplayEvent
} from './calendar-views'
import './calendar.css'

/**
 * The calendar (#50): Nuvora's own event store — hand-made events plus events
 * imported from iCal invitations in the mail — shown as day / week / month
 * views, with a Google account's events merged in read-only when its calendar
 * grant exists (#45; consent is still asked there, as a footer hint, so the
 * merged view can't silently miss a calendar).
 *
 * Drawn from `docs/Nuvora-design/02 Calendar Panel.dc.html`: one header over three
 * views, a blue edge on the events this app can edit and a neutral edge plus a lock
 * on the ones it can only show. Every event state — past, cancelled, all-day, has a
 * reminder — is carried by a glyph, a caption or the dimming, never by colour alone.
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
  const hasGoogle = events.some((e) => e.source === 'google')

  return (
    <section className="cal-panel" aria-label="Calendar">
      <header className="cal-panel__header">
        <div className="cal-seg" role="tablist" aria-label="Calendar view">
          {MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              role="tab"
              aria-selected={mode === m.value}
              className={`cal-seg__btn${mode === m.value ? ' cal-seg__btn--active' : ''}`}
              onClick={() => setMode(m.value)}
            >
              {m.label}
            </button>
          ))}
        </div>
        <span className="cal-range">{formatRangeLabel(mode, anchor, now)}</span>
        <div className="cal-nav">
          <button
            type="button"
            className="cal-nav__btn"
            aria-label="Previous"
            onClick={() => step(-1)}
          >
            <Icon name="chevronLeft" size={15} />
          </button>
          <button
            type="button"
            className="cal-nav__today"
            onClick={() => setAnchor(startOfDay(Date.now()))}
          >
            Today
          </button>
          <button type="button" className="cal-nav__btn" aria-label="Next" onClick={() => step(1)}>
            <Icon name="chevronRight" size={15} />
          </button>
        </div>
        <span className="cal-panel__spacer" />
        <button
          type="button"
          className="cal-new"
          disabled={accounts.length === 0}
          onClick={() => setEditor({ kind: 'create', start: nextHour(now) })}
        >
          New event
        </button>
        <button type="button" className="cal-close" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={15} />
        </button>
      </header>

      <div className="cal-body">
        {state === 'loading' ? <p className="cal-state">Loading…</p> : null}
        {state === 'error' ? (
          <p className="cal-state cal-state--error" role="alert">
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

        {state === 'ready' && mode === 'month' && events.length === 0 ? (
          <div className="cal-notes">
            <p className="cal-note">Nothing scheduled this month.</p>
          </div>
        ) : null}

        {state === 'ready' ? (
          <div className="cal-legend">
            <span className="cal-legend__item">
              <span className="cal-legend__edge" aria-hidden="true" />
              On this device · editable
            </span>
            {hasGoogle ? (
              <span className="cal-legend__item">
                <span className="cal-legend__edge cal-legend__edge--google" aria-hidden="true" />
                <Icon name="lock" size={11} />
                Google · read-only
              </span>
            ) : null}
            <span>Dimmed = past · struck through = cancelled</span>
          </div>
        ) : null}

        {googleHints.length > 0 || googleErrors.length > 0 ? (
          <div className="cal-notes">
            {googleHints.map((h) => (
              <ConnectHint key={h.accountId} hint={h} onConnected={load} />
            ))}
            {googleErrors.map((g) => (
              <p key={g.accountId} className="cal-note cal-note--error" role="alert">
                {g.email}’s calendar couldn’t be loaded: {g.result.message}
                <span className="cal-note__actions">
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

/**
 * The state modifiers every representation of an event takes — card, row and chip read
 * the same four facts, so they name them the same way.
 */
function eventClass(base: string, event: DisplayEvent, now: number): string {
  const parts = [base]
  if (event.source === 'google') parts.push(`${base}--google`)
  if (event.allDay) parts.push(`${base}--allday`)
  if (event.status === 'cancelled') parts.push(`${base}--cancelled`)
  if (isPast(event, now)) parts.push(`${base}--past`)
  return parts.join(' ')
}

/**
 * An event's outer element: a button when opening it leads somewhere, a plain box when
 * it doesn't. A Google event has no local row to edit, and a disabled button would
 * announce "unavailable" for something that is merely somebody else's to change.
 */
function EventShell({
  base,
  event,
  now,
  onOpen,
  children
}: {
  base: string
  event: DisplayEvent
  now: number
  onOpen: (id: number) => void
  children: React.ReactNode
}): React.JSX.Element {
  const className = eventClass(base, event, now)
  const id = event.eventId
  if (id == null) return <div className={className}>{children}</div>
  return (
    <button type="button" className={className} onClick={() => onOpen(id)}>
      {children}
    </button>
  )
}

/** The bell marker: the glyph plus the wording a screen reader gets instead of it. */
function ReminderMark({ event }: { event: DisplayEvent }): React.JSX.Element | null {
  const label = reminderLabel(event.start, event.remindAt)
  if (label == null) return null
  return (
    <>
      <Icon name="bell" size={11} />
      <span className="cal-sr">Reminder {label}</span>
    </>
  )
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
  const cells = monthGrid(anchor).flat()
  return (
    <section className="cal-month" aria-label="Month view">
      <div className="cal-month__dows" aria-hidden="true">
        {weekdayLabels().map((w) => (
          <span key={w} className="cal-month__dow">
            {w}
          </span>
        ))}
      </div>
      <div className="cal-month__grid">
        {cells.map((day) => {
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
            >
              <button
                type="button"
                className="cal-month__day"
                aria-label={formatDayHeading(day, now)}
                aria-current={today ? 'date' : undefined}
                onClick={() => onOpenDay(day)}
              >
                {dayNumber(day)}
              </button>
              {shown.map((e) => (
                <EventShell key={e.key} base="cal-chip" event={e} now={now} onOpen={onOpenEvent}>
                  {e.allDay ? null : <span className="cal-chip__time">{clock(e.start)}</span>}
                  <span className="cal-chip__title">{e.title}</span>
                  {e.status === 'cancelled' ? <span className="cal-sr">Cancelled</span> : null}
                  {e.source === 'google' ? (
                    <>
                      <span className="cal-chip__lock">
                        <Icon name="lock" size={11} />
                      </span>
                      <span className="cal-sr">Google · read-only</span>
                    </>
                  ) : null}
                </EventShell>
              ))}
              {hidden > 0 ? (
                <button type="button" className="cal-month__more" onClick={() => onOpenDay(day)}>
                  +{hidden} more
                </button>
              ) : null}
            </div>
          )
        })}
      </div>
    </section>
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
    <section className="cal-week" aria-label="Week view">
      {days.map((day) => {
        const dayEvents = eventsOnDay(events, day)
        const today = startOfDay(now) === day
        return (
          <section
            key={day}
            className={`cal-week__col${today ? ' cal-week__col--today' : ''}`}
            aria-current={today ? 'date' : undefined}
          >
            <h3 className="cal-week__head">
              <span className="cal-week__dow">
                {weekdayShort(day)}
                {today ? ' · today' : ''}
              </span>
              <span className="cal-week__num">{dayNumber(day)}</span>
            </h3>
            <div className="cal-week__list">
              {dayEvents.length === 0 ? (
                <span className="cal-week__none">Nothing scheduled.</span>
              ) : null}
              {dayEvents.map((e) => (
                <EventShell key={e.key} base="cal-card" event={e} now={now} onOpen={onOpenEvent}>
                  <span className="cal-card__meta">
                    {formatEventTime(e)}
                    <ReminderMark event={e} />
                  </span>
                  <span className="cal-card__title">{e.title}</span>
                  {e.status === 'cancelled' ? (
                    <span className="cal-card__note">Cancelled</span>
                  ) : null}
                  {e.source === 'google' ? (
                    // A column is too narrow for the account; the lock, the neutral edge
                    // and the legend already name the source. The day view spells it out.
                    <span className="cal-card__note">
                      <Icon name="lock" size={11} />
                      Read-only
                      <span className="cal-sr"> · from Google</span>
                    </span>
                  ) : e.location ? (
                    <span className="cal-card__note">{e.location}</span>
                  ) : null}
                </EventShell>
              ))}
            </div>
          </section>
        )
      })}
    </section>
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
    return (
      <div className="cal-empty">
        <span className="cal-empty__icon">
          <Icon name="calendar" size={24} />
        </span>
        <span className="cal-empty__title">Nothing scheduled this day.</span>
        <span className="cal-empty__hint">
          New events are saved to this device unless you pick a synced account.
        </span>
      </div>
    )
  }
  return (
    <section className="cal-day" aria-label="Day view">
      {dayEvents.map((e) => (
        <EventShell key={e.key} base="cal-row" event={e} now={now} onOpen={onOpenEvent}>
          <span className="cal-row__when">
            {e.allDay ? (
              <span className="cal-row__start">All day</span>
            ) : (
              <>
                <span className="cal-row__start">{clock(e.start)}</span>
                {e.end > e.start ? <span className="cal-row__end">{clock(e.end)}</span> : null}
              </>
            )}
          </span>
          <span className="cal-row__main">
            <span className="cal-row__titles">
              <span className="cal-row__title">{e.title}</span>
              {e.remindAt != null ? (
                <span className="cal-row__meta">
                  <Icon name="bell" size={11} />
                  {reminderLabel(e.start, e.remindAt)}
                </span>
              ) : null}
            </span>
            {e.location ? (
              <span className="cal-row__meta">
                <Icon name="pin" size={12} />
                {e.location}
              </span>
            ) : null}
            {e.source === 'google' ? (
              <span className="cal-row__meta">
                <Icon name="lock" size={11} />
                {e.sourceLabel ?? 'Google'} · read-only
              </span>
            ) : null}
            {e.status === 'cancelled' ? (
              <span className="cal-row__meta">Cancelled</span>
            ) : isPast(e, now) ? (
              <span className="cal-row__meta">Past</span>
            ) : null}
          </span>
        </EventShell>
      ))}
    </section>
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
    <p className="cal-note">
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
  const reminder = reminderLabel(event.start, event.remindAt)

  return (
    <div className="cal-overlay" role="dialog" aria-modal="true" aria-label="Event details">
      <div className="cal-modal">
        <header className="cal-modal__head">
          <span className="cal-modal__icon" aria-hidden="true">
            <Icon name="calendar" size={18} />
          </span>
          <span className="cal-modal__title">{event.title}</span>
          <button type="button" className="cal-modal__close" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </header>
        <div className="cal-modal__body">
          <p className="cal-detail__when">
            {formatEventTime(event)}
            {event.status === 'cancelled' ? (
              <span className="cal-detail__state">Cancelled</span>
            ) : over ? (
              <span className="cal-detail__state">Past</span>
            ) : null}
          </p>
          {event.location ? (
            <p className="cal-detail__line">
              <Icon name="pin" size={14} />
              {event.location}
            </p>
          ) : null}
          {reminder ? (
            <p className="cal-detail__line">
              <Icon name="bell" size={14} />
              {reminder}
            </p>
          ) : null}
          {event.description ? <p className="cal-detail__line">{event.description}</p> : null}
          {event.organizerEmail ? (
            <p className="cal-detail__line">
              <Icon name="user" size={14} />
              Organizer: {event.organizerName ?? event.organizerEmail}
            </p>
          ) : null}
          {canRsvp ? (
            <div className="cal-rsvp" role="group" aria-label="Your reply">
              {RSVP_CHOICES.map((choice) => {
                const active = event.myRsvp === choice.value
                return (
                  <button
                    key={choice.value}
                    type="button"
                    disabled={busy}
                    aria-pressed={active}
                    className={`cal-rsvp__btn${active ? ' cal-rsvp__btn--active' : ''}`}
                    onClick={() => rsvp(choice.value)}
                  >
                    {active ? <Icon name="check" size={14} /> : null}
                    {choice.label}
                  </button>
                )
              })}
              {event.myRsvp == null ? (
                <span className="cal-rsvp__hint">You haven’t replied yet.</span>
              ) : null}
            </div>
          ) : null}
          {error ? (
            <p className="cal-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <footer className="cal-modal__foot cal-editor__footer">
          <button
            type="button"
            className="cal-btn cal-btn--danger"
            disabled={busy}
            onClick={remove}
          >
            <Icon name="trash" size={14} />
            Delete
          </button>
          <button
            type="button"
            className="cal-btn cal-btn--primary"
            disabled={busy}
            onClick={() => {
              onClose()
              onEdit(event)
            }}
          >
            Edit event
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
    <div className="cal-overlay" role="dialog" aria-modal="true" aria-label="Event editor">
      <div className="cal-modal">
        <header className="cal-modal__head">
          <span className="cal-modal__icon" aria-hidden="true">
            <Icon name="calendar" size={18} />
          </span>
          <span className="cal-modal__title">{editing ? 'Edit event' : 'New event'}</span>
          <button type="button" className="cal-modal__close" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </header>
        <form
          className="cal-modal__form"
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          <div className="cal-modal__body">
            <label className="cal-field">
              <span className="cal-field__label">Title</span>
              <input
                className="cal-input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                autoFocus
                placeholder="Add a title"
              />
            </label>

            <div className="cal-grid cal-grid--halves">
              <label className="cal-field">
                <span className="cal-field__label">Account</span>
                <select
                  className="cal-select calendar__account"
                  value={accountId}
                  onChange={(e) => setAccountId(Number(e.target.value))}
                  disabled={editing != null}
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {accountLabel(a)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="cal-field">
                <span className="cal-field__label">All day</span>
                <label className="cal-switch">
                  <input
                    type="checkbox"
                    aria-label="All day"
                    checked={allDay}
                    onChange={(e) => setAllDay(e.target.checked)}
                  />
                  <span className="cal-switch__state">{allDay ? 'On' : 'Off'}</span>
                </label>
              </div>
            </div>

            <div className="cal-grid cal-grid--when">
              <label className="cal-field">
                <span className="cal-field__label">Date</span>
                <input
                  type="date"
                  className="cal-input"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </label>
              <label className="cal-field">
                <span className="cal-field__label">From</span>
                <input
                  type="time"
                  className="cal-input"
                  value={from}
                  disabled={allDay}
                  onChange={(e) => setFrom(e.target.value)}
                />
              </label>
              <label className="cal-field">
                <span className="cal-field__label">To</span>
                <input
                  type="time"
                  className="cal-input"
                  value={to}
                  disabled={allDay}
                  onChange={(e) => setTo(e.target.value)}
                />
              </label>
            </div>

            <div className="cal-grid cal-grid--halves">
              <label className="cal-field">
                <span className="cal-field__label">Reminder</span>
                <select
                  className="cal-select calendar__account"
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
              <label className="cal-field">
                <span className="cal-field__label">Location</span>
                <input
                  className="cal-input"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="Optional"
                />
              </label>
            </div>

            <label className="cal-field">
              <span className="cal-field__label">Notes</span>
              <textarea
                className="cal-input"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={3}
                placeholder="Optional"
              />
            </label>

            {error ? (
              <p className="cal-error" role="alert">
                {error}
              </p>
            ) : null}
          </div>

          <footer className="cal-modal__foot cal-editor__footer">
            {editing ? null : <span className="cal-modal__note">Saved to this device.</span>}
            <button type="button" className="cal-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="cal-btn cal-btn--primary" disabled={busy}>
              {busy ? 'Saving…' : editing ? 'Save changes' : 'Create event'}
            </button>
          </footer>
        </form>
      </div>
    </div>
  )
}

export default CalendarPanel
