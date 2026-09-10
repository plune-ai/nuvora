import { useCallback, useEffect, useState } from 'react'
import type { CalendarRsvp, InvitePreview } from '@shared/ipc'
import { formatDayHeading, formatEventTime } from './calendar'
import Icon, { type IconName } from './icons'
import './invite-card.css'

/**
 * The invitation card (#50): an .ics attachment in an open message, parsed and
 * offered as an RSVP (Accept / Maybe / Decline) or a plain "Add to calendar".
 *
 * Nothing is imported on render — the card first *previews* the attachment
 * (opening a message must not write to the calendar), and only a button press
 * imports it. That is why no state here shows a spinner or a progress bar before
 * a press: the card must never look like it is filing the event on its own.
 * Re-opening an invitation that's already on the calendar shows the reply already
 * given, with the same buttons to change it: re-importing the same UID updates the
 * event in place and sends a fresh REPLY.
 *
 * An attachment that turns out not to be a readable invitation renders nothing
 * — it stays an ordinary downloadable file in the list below. The readable ones
 * stay there too: the card reads the invitation, the row below stays a file.
 */

type State =
  | { kind: 'loading' }
  | { kind: 'off' } // not an invitation (or unreadable) — render nothing
  | {
      kind: 'ready'
      preview: InvitePreview
      existingId: number | null
      myRsvp: CalendarRsvp | null
      /**
       * True once a button press in this session queued the reply. It separates "the
       * reply just went out" from re-opening an invitation answered earlier, which
       * needs the no-double-import reassurance instead of a fresh confirmation.
       */
      answeredNow: boolean
    }
  | { kind: 'error'; message: string }

const CHOICES: {
  value: CalendarRsvp
  /** Label while the invitation is unanswered, with the glyph that identifies it. */
  label: string
  glyph: IconName
  /** Label once this is the answer — the button then carries a check instead. */
  answered: string
}[] = [
  { value: 'accepted', label: 'Accept', glyph: 'check', answered: 'Going' },
  { value: 'tentative', label: 'Maybe', glyph: 'info', answered: 'Maybe' },
  { value: 'declined', label: 'Decline', glyph: 'close', answered: 'Declined' }
]

/**
 * What the calendar holds once an answer is given. Declining still imports the event and
 * marks it — `importInvite` writes before it replies — so the copy says so rather than
 * claiming nothing was added.
 */
const ANSWERED: Record<CalendarRsvp, string> = {
  accepted: 'On the calendar — you replied “Going”.',
  tentative: 'On the calendar as tentative — you replied “Maybe”.',
  declined: 'On the calendar as declined — you are not going.'
}

export interface InviteCardProps {
  attachmentId: number
}

function InviteCard({ attachmentId }: InviteCardProps): React.JSX.Element | null {
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [busy, setBusy] = useState<CalendarRsvp | 'add' | null>(null)

  const inspect = useCallback((): void => {
    window.mailAPI
      .inspectInvite(attachmentId)
      .then((result) => {
        if (!result.ok) {
          setState({ kind: 'off' })
          return
        }
        setState({
          kind: 'ready',
          preview: result.preview,
          existingId: result.existing?.id ?? null,
          myRsvp: result.existing?.myRsvp ?? null,
          answeredNow: false
        })
      })
      .catch(() => setState({ kind: 'off' }))
  }, [attachmentId])

  useEffect(() => {
    inspect()
  }, [inspect])

  const act = useCallback(
    (reply: CalendarRsvp | 'add'): void => {
      setBusy(reply)
      window.mailAPI
        .importInvite(attachmentId, reply === 'add' ? undefined : reply)
        .then((result) => {
          setBusy(null)
          if (!result.ok) {
            setState({ kind: 'error', message: result.message })
            return
          }
          // Buttons only exist in the ready state, so the functional update keeps
          // the preview; "add" (no RSVP) leaves any existing reply untouched.
          setState((cur) =>
            cur.kind === 'ready'
              ? {
                  kind: 'ready',
                  preview: cur.preview,
                  existingId: result.event.id,
                  myRsvp: reply === 'add' ? cur.myRsvp : reply,
                  answeredNow: reply === 'add' ? cur.answeredNow : true
                }
              : cur
          )
        })
        .catch((e) => {
          setBusy(null)
          setState({ kind: 'error', message: String((e as Error)?.message ?? e) })
        })
    },
    [attachmentId]
  )

  if (state.kind === 'loading' || state.kind === 'off') return null

  if (state.kind === 'error') {
    return (
      <div className="invite-card" role="alert">
        <div className="invite-card__head">
          <span className="invite-card__glyph invite-card__glyph--alert">
            <Icon name="alert" size={18} />
          </span>
          <div className="invite-card__body">
            <span className="invite-card__eyebrow">Calendar invitation</span>
            <span className="invite-card__error">{state.message}</span>
          </div>
        </div>
      </div>
    )
  }

  const { preview, existingId, myRsvp, answeredNow } = state
  const onCalendar = existingId != null
  const canRsvp = preview.isAttendee && !preview.amOrganizer
  const organizer = preview.organizerName ?? preview.organizerEmail

  // One calm line under the buttons — never a modal. Which one depends on whether the
  // reply has just gone out, went out in an earlier session, or hasn't been sent at all.
  const note =
    answeredNow && preview.organizerEmail
      ? `A reply was sent to ${preview.organizerEmail}. You can change your answer.`
      : myRsvp != null
        ? 'Changing your answer updates the same event — it will not be added twice.'
        : preview.organizerEmail
          ? `A reply will be sent to ${preview.organizerEmail}.`
          : null

  return (
    <div className={`invite-card${onCalendar ? ' invite-card--on-calendar' : ''}`}>
      <div className="invite-card__head">
        <span className="invite-card__glyph">
          <Icon name="calendar" size={18} />
        </span>
        <div className="invite-card__body">
          <span className="invite-card__eyebrow">
            {onCalendar ? 'On the calendar' : canRsvp ? 'Invitation' : 'Event'}
          </span>
          <span className="invite-card__title">{preview.title}</span>
          <div className="invite-card__meta">
            <span className="invite-card__row">
              <Icon name="clock" size={13} />
              {`${formatDayHeading(preview.start)} · ${formatEventTime(preview)}`}
            </span>
            {preview.location ? (
              <span className="invite-card__row">
                <Icon name="pin" size={13} />
                {preview.location}
              </span>
            ) : null}
            {organizer ? (
              <span className="invite-card__row">
                <Icon name="user" size={13} />
                {`Organised by ${organizer}`}
              </span>
            ) : null}
            {/* Why there are no RSVP buttons — an unexplained absence reads as a bug. */}
            {canRsvp ? null : (
              <span className="invite-card__row">
                <Icon name="info" size={13} />
                {preview.amOrganizer ? 'You organise this event.' : 'No attendees to reply to.'}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="invite-card__actions">
        {canRsvp ? (
          <>
            <span className="invite-card__status">
              {myRsvp != null
                ? ANSWERED[myRsvp]
                : onCalendar
                  ? 'On the calendar.'
                  : 'You have not replied yet.'}
            </span>
            <div className="invite-card__answers" role="group" aria-label="Your answer">
              {CHOICES.map((c) => {
                const active = myRsvp === c.value
                return (
                  <button
                    key={c.value}
                    type="button"
                    className={`invite-card__btn${active ? ' invite-card__btn--active' : ''}`}
                    aria-pressed={active}
                    aria-busy={busy === c.value}
                    disabled={busy != null}
                    onClick={() => act(c.value)}
                  >
                    {/* The answer carries a check, so it reads without colour. The other two
                        keep their own glyph only while nothing is answered — once one is
                        chosen, the check has to be the only one on the row. */}
                    {active ? (
                      <Icon name="check" size={15} />
                    ) : myRsvp == null ? (
                      <Icon name={c.glyph} size={15} />
                    ) : null}
                    {active ? c.answered : c.label}
                  </button>
                )
              })}
            </div>
            {note ? <span className="invite-card__note">{note}</span> : null}
          </>
        ) : (
          <>
            <button
              type="button"
              className={`invite-card__btn invite-card__btn--wide ${
                onCalendar ? 'invite-card__btn--done' : 'invite-card__btn--primary'
              }`}
              aria-busy={busy === 'add'}
              disabled={busy != null || onCalendar}
              onClick={() => act('add')}
            >
              <Icon name={onCalendar ? 'check' : 'plus'} size={15} />
              {onCalendar ? 'Added' : busy === 'add' ? 'Adding…' : 'Add to calendar'}
            </button>
            {onCalendar ? null : (
              <span className="invite-card__note">
                Nothing is added until you press the button.
              </span>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export default InviteCard
