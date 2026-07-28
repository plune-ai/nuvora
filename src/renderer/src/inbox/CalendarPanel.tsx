import { useCallback, useEffect, useState } from 'react'
import type { AccountSummary, GoogleCalendarEvent } from '@shared/ipc'
import { accountLabel, errorText } from './util'
import { formatDayHeading, formatEventTime, groupByDay, isPast } from './calendar'

/**
 * The calendar panel (#45): the next week of a Google account's events.
 *
 * Not an embedded web app (#43) — this reads the Calendar API with the account's own tokens, which
 * is what the acceptance item asks for. That means the extra scope has to be granted first, and
 * `consent-required` is the ordinary first state rather than an error: it gets a Connect button,
 * not a red message.
 */

/** How far ahead the panel looks. A week is what "what's coming up" means beside a mailbox. */
const WINDOW_DAYS = 7

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; events: GoogleCalendarEvent[] }
  | { kind: 'consent' }
  | { kind: 'error'; message: string }

export interface CalendarPanelProps {
  accounts: AccountSummary[]
  onClose: () => void
}

function CalendarPanel({ accounts, onClose }: CalendarPanelProps): React.JSX.Element {
  // Only a Google account can have a calendar grant at all.
  const [accountId, setAccountId] = useState<number | null>(accounts[0]?.id ?? null)
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [connecting, setConnecting] = useState(false)
  // The clock is read once per load, not per render — the day headings must not shift mid-render.
  const [now, setNow] = useState(0)

  /**
   * Fetch and apply. Every `setState` here is inside a promise callback, never synchronous in the
   * effect body — the state already starts as `loading`, so the first load needs no spinner write,
   * and writing one from an effect is the cascading-render pattern this codebase avoids.
   */
  const load = useCallback((): void => {
    if (accountId == null) return // nothing to load; the empty state below says so
    const from = Date.now()
    window.mailAPI
      .googleCalendarEvents(accountId, from, from + WINDOW_DAYS * 86_400_000)
      .then((result) => {
        setNow(from)
        if (result.ok) setState({ kind: 'ready', events: result.events })
        else if (result.reason === 'consent-required') setState({ kind: 'consent' })
        else setState({ kind: 'error', message: result.message })
      })
      .catch((e) => setState({ kind: 'error', message: errorText(e) }))
  }, [accountId])

  useEffect(() => {
    load()
  }, [load])

  /** Explicit refresh from the header — a spinner from an event handler is fine. */
  const refresh = useCallback((): void => {
    setState({ kind: 'loading' })
    load()
  }, [load])

  const connect = useCallback((): void => {
    if (accountId == null) return
    setConnecting(true)
    window.mailAPI
      .connectGoogle(accountId, 'calendar')
      .then((result) => {
        setConnecting(false)
        // A cancelled consent leaves the panel exactly where it was — still offering to connect.
        if (result.ok) load()
        else if (result.reason === 'error') setState({ kind: 'error', message: result.message })
      })
      .catch((e) => {
        setConnecting(false)
        setState({ kind: 'error', message: errorText(e) })
      })
  }, [accountId, load])

  const days = state.kind === 'ready' ? groupByDay(state.events) : []

  return (
    <section className="integration" aria-label="Calendar">
      <header className="integration__header">
        <span className="integration__icon" aria-hidden="true">
          📅
        </span>
        <span className="integration__name">Calendar</span>
        {accounts.length > 1 ? (
          <select
            className="calendar__account"
            aria-label="Calendar account"
            value={accountId ?? ''}
            onChange={(e) => setAccountId(Number(e.target.value))}
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {accountLabel(a)}
              </option>
            ))}
          </select>
        ) : null}
        <button type="button" className="integration__unload" onClick={refresh}>
          Refresh
        </button>
        <button type="button" className="compose__close" aria-label="Close" onClick={onClose}>
          ✕
        </button>
      </header>

      <div className="calendar__body">
        {accountId == null ? (
          <p className="msg-list__empty">Add a Google account to see its calendar.</p>
        ) : null}

        {accountId != null && state.kind === 'loading' ? (
          <p className="msg-list__empty">Loading…</p>
        ) : null}

        {state.kind === 'consent' ? (
          <div className="calendar__consent">
            <p>
              Nuvora needs your permission to read this account’s calendar. Signing in for mail
              didn’t ask for it, so nothing is shared until you approve.
            </p>
            <button type="button" className="compose__send" disabled={connecting} onClick={connect}>
              {connecting ? 'Waiting for Google…' : 'Connect calendar'}
            </button>
          </div>
        ) : null}

        {state.kind === 'error' ? (
          <p className="compose__error" role="alert">
            {state.message}{' '}
            <button type="button" onClick={refresh}>
              Try again
            </button>
          </p>
        ) : null}

        {state.kind === 'ready' && days.length === 0 ? (
          <p className="msg-list__empty">Nothing scheduled this week.</p>
        ) : null}

        {days.map((day) => (
          <section key={day.date} className="calendar__day">
            <h3 className="calendar__heading">{formatDayHeading(day.date, now)}</h3>
            <ul className="calendar__events">
              {day.events.map((e) => (
                <li
                  key={e.id}
                  className={`calendar__event${isPast(e, now) ? ' calendar__event--past' : ''}`}
                >
                  <span className="calendar__time">{formatEventTime(e)}</span>
                  <span className="calendar__summary">
                    {e.summary}
                    {e.location ? <span className="calendar__location">{e.location}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </section>
  )
}

export default CalendarPanel
