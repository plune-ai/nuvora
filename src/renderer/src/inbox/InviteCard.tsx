import { useCallback, useEffect, useState } from 'react'
import type { CalendarRsvp, InvitePreview } from '@shared/ipc'
import { formatEventTime } from './calendar'

/**
 * The invitation card (#50): an .ics attachment in an open message, parsed and
 * offered as an RSVP (Accept / Maybe / Decline) or a plain "Add to calendar".
 *
 * Nothing is imported on render — the card first *previews* the attachment
 * (opening a message must not write to the calendar), and only a button press
 * imports it. Re-opening an invitation that's already on the calendar shows the
 * reply already given, with the same buttons to change it: re-importing the
 * same UID updates the event in place and sends a fresh REPLY.
 *
 * An attachment that turns out not to be a readable invitation renders nothing
 * — it stays an ordinary downloadable file in the list below.
 */

type State =
  | { kind: 'loading' }
  | { kind: 'off' } // not an invitation (or unreadable) — render nothing
  | {
      kind: 'ready'
      preview: InvitePreview
      existingId: number | null
      myRsvp: CalendarRsvp | null
    }
  | { kind: 'error'; message: string }

const CHOICES: { value: CalendarRsvp; label: string }[] = [
  { value: 'accepted', label: 'Accept' },
  { value: 'tentative', label: 'Maybe' },
  { value: 'declined', label: 'Decline' }
]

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
          myRsvp: result.existing?.myRsvp ?? null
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
                  myRsvp: reply === 'add' ? cur.myRsvp : reply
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
        <span className="invite-card__icon" aria-hidden="true">
          📅
        </span>
        <span className="invite-card__body">
          <span className="invite-card__title">Calendar invitation</span>
          <span className="invite-card__error">{state.message}</span>
        </span>
      </div>
    )
  }

  const { preview, existingId, myRsvp } = state
  const replyLabel =
    myRsvp === 'accepted'
      ? 'Going'
      : myRsvp === 'declined'
        ? 'Declined'
        : myRsvp === 'tentative'
          ? 'Maybe'
          : null

  return (
    <div className="invite-card">
      <span className="invite-card__icon" aria-hidden="true">
        📅
      </span>
      <span className="invite-card__body">
        <span className="invite-card__title">{preview.title}</span>
        <span className="invite-card__meta">{formatEventTime(preview)}</span>
        {preview.location ? <span className="invite-card__meta">{preview.location}</span> : null}
        {preview.organizerEmail ? (
          <span className="invite-card__meta">
            Organizer: {preview.organizerName ?? preview.organizerEmail}
          </span>
        ) : null}
        {existingId != null ? (
          <span className="invite-card__state">
            {replyLabel ? `On the calendar — you replied “${replyLabel}”.` : 'On the calendar.'}
          </span>
        ) : null}
      </span>
      <span className="invite-card__actions">
        {preview.isAttendee && !preview.amOrganizer ? (
          CHOICES.map((c) => (
            <button
              key={c.value}
              type="button"
              className={`invite-card__btn${myRsvp === c.value ? ' invite-card__btn--active' : ''}`}
              disabled={busy != null}
              onClick={() => act(c.value)}
            >
              {busy === c.value ? '…' : c.label}
            </button>
          ))
        ) : (
          <button
            type="button"
            className="invite-card__btn"
            disabled={busy != null || existingId != null}
            onClick={() => act('add')}
          >
            {existingId != null ? 'Added ✓' : busy === 'add' ? 'Adding…' : 'Add to calendar'}
          </button>
        )}
      </span>
    </div>
  )
}

export default InviteCard
