import { logger } from '@main/logger'
/**
 * The local calendar service (#50): CRUD, invite import and RSVP.
 *
 * This is the writable store behind the calendar views. Google calendar events
 * are NOT stored here — they stay read-only through the #45 API path and are
 * merged into the views by the renderer; Outlook calendar sync is a follow-up.
 *
 * The RSVP mail is *composed* here but *queued* through the injected
 * `sendReply` (the offline outbox), so an answer written offline still goes out
 * on reconnect, like every other send. All the failure directions the importer
 * can hit — not readable, no organizer, unknown event — are data results, the
 * convention this codebase uses for expected outcomes (never thrown IPC errors).
 */
import type { Dao } from '@main/db/dao'
import type { CalendarEvent } from '@main/db/models'
import type { ComposedMessage, CalendarRsvp } from '@shared/ipc'
import { buildReplyIcs, type IcalEvent } from './ical'

export interface CalendarServiceDeps {
  dao: Dao
  /**
   * Queue the iTIP REPLY mail to the organizer. Injected so the service unit-tests without
   * the outbox; wired to `outbox.enqueueAndSend` in the entry point.
   */
  sendReply: (accountId: number, message: ComposedMessage) => void
}

export interface CalendarService {
  /** Events overlapping [from, to), soonest first, across accounts or one. */
  listRange(from: number, to: number, accountId?: number): CalendarEvent[]
  /** Create a hand-made event. The title is trimmed; a blank one is refused. */
  create(input: {
    accountId: number
    title: string
    description?: string | null
    location?: string | null
    start: number
    end: number
    allDay?: boolean
    remindAt?: number | null
  }): { ok: true; event: CalendarEvent } | { ok: false; message: string }
  /** Patch an event's editable fields; null when it's gone. */
  update(
    id: number,
    patch: {
      title?: string
      description?: string | null
      location?: string | null
      start?: number
      end?: number
      allDay?: boolean
      remindAt?: number | null
    }
  ): CalendarEvent | null
  /** Delete an event; returns true when a row was removed. */
  remove(id: number): boolean
  /**
   * Import a parsed invitation as (or over) an event row. An updated invite from the
   * organizer rewrites the same row — matched by (account, UID) — without touching the
   * user's RSVP or reminder; a UID-less event always creates a fresh row.
   */
  importInvite(
    event: IcalEvent,
    meta: { accountId: number; messageId: number | null }
  ): { id: number; created: boolean }
  /**
   * Record our answer to an invitation and queue the REPLY mail to the organizer.
   * `replied` is false when there's nothing to send — no organizer on the event —
   * which still records the RSVP locally.
   */
  respond(
    eventId: number,
    reply: CalendarRsvp
  ): { ok: true; event: CalendarEvent; replied: boolean } | { ok: false; message: string }
}

/** The human subject line of an RSVP mail, phrased the way every mail client phrases it. */
function replySubject(reply: CalendarRsvp, title: string): string {
  const word = reply === 'accepted' ? 'Accepted' : reply === 'declined' ? 'Declined' : 'Tentative'
  return `${word}: ${title}`
}

function replyText(reply: CalendarRsvp, title: string, email: string): string {
  const word =
    reply === 'accepted' ? 'accepted' : reply === 'declined' ? 'declined' : 'marked as tentative'
  return `${email} has ${word} the invitation "${title}".`
}

export function createCalendarService(deps: CalendarServiceDeps): CalendarService {
  const { dao, sendReply } = deps

  const validateWindow = (
    start: number,
    end: number
  ): { ok: true } | { ok: false; message: string } => {
    // Both bounds must be real times, and the window non-negative: an end before
    // its start would drop the event out of every range query (start < to AND
    // end > from can't hold), making it unfindable and undeletable from the views.
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      return { ok: false, message: 'The event needs a valid start and end.' }
    }
    if (end < start) return { ok: false, message: 'The event can’t end before it starts.' }
    return { ok: true }
  }

  return {
    listRange: (from, to, accountId) => dao.calendar.listRange(from, to, accountId),

    create: (input) => {
      const title = input.title.trim()
      if (!title) return { ok: false, message: 'The event needs a title.' }
      const window = validateWindow(input.start, input.end)
      if (!window.ok) return window
      const id = dao.calendar.create({
        account_id: input.accountId,
        title,
        description: input.description ?? null,
        location: input.location ?? null,
        start_ms: input.start,
        end_ms: input.end,
        all_day: input.allDay ? 1 : 0,
        remind_at: input.remindAt ?? null
      })
      const event = dao.calendar.get(id)
      return event ? { ok: true, event } : { ok: false, message: 'The event could not be saved.' }
    },

    update: (id, patch) => {
      const existing = dao.calendar.get(id)
      if (!existing) return null
      const start = patch.start ?? existing.start_ms
      const end = patch.end ?? existing.end_ms
      const window = validateWindow(start, end)
      if (!window.ok) return null
      if (patch.title != null && !patch.title.trim()) return null
      // Undefined fields must not overwrite — build the patch from what arrived.
      const next: Parameters<typeof dao.calendar.update>[1] = {}
      if (patch.title !== undefined) next.title = patch.title.trim()
      if (patch.description !== undefined) next.description = patch.description
      if (patch.location !== undefined) next.location = patch.location
      if (patch.start !== undefined) next.start_ms = patch.start
      if (patch.end !== undefined) next.end_ms = patch.end
      if (patch.allDay !== undefined) next.all_day = patch.allDay ? 1 : 0
      if (patch.remindAt !== undefined) next.remind_at = patch.remindAt
      return dao.calendar.update(id, next) ? (dao.calendar.get(id) ?? null) : null
    },

    remove: (id) => dao.calendar.remove(id),

    importInvite: (event, meta) => {
      // An organiser's update rewrites the event's facts; my_rsvp / remind_at /
      // reminded are deliberately absent from the upsert so they survive.
      return dao.calendar.upsertInvite({
        account_id: meta.accountId,
        uid: event.uid,
        sequence: event.sequence,
        title: event.title?.trim() || '(no title)',
        description: event.description,
        location: event.location,
        start_ms: event.start,
        end_ms: event.end,
        all_day: event.allDay ? 1 : 0,
        status: event.status,
        organizer_email: event.organizer?.email ?? null,
        organizer_name: event.organizer?.name ?? null,
        attendees: JSON.stringify(event.attendees),
        message_id: meta.messageId
      })
    },

    respond: (eventId, reply) => {
      const event = dao.calendar.get(eventId)
      if (!event) return { ok: false, message: 'That event is no longer on the calendar.' }
      const account = dao.accounts.get(event.account_id)
      if (!account) return { ok: false, message: 'The account for this event is gone.' }
      if (
        event.organizer_email &&
        event.organizer_email.toLowerCase() === account.email.toLowerCase()
      ) {
        // Answering your own meeting is a no-op with an explanation: the REPLY would
        // come back to its own sender and confuse every client in the loop.
        return { ok: false, message: 'You organized this event.' }
      }

      dao.calendar.update(eventId, { my_rsvp: reply })

      let replied = false
      if (event.organizer_email) {
        // The iTIP REPLY carries the invite's UID + SEQUENCE so the organizer's client
        // can match it, and our PARTSTAT on our own ATTENDEE line — the parts that
        // make the answer machine-readable rather than just a mail that looks like one.
        const ics = buildReplyIcs({
          uid: event.uid ?? '',
          sequence: event.sequence,
          title: event.title,
          start: event.start_ms,
          end: event.end_ms,
          allDay: event.all_day === 1,
          organizerEmail: event.organizer_email,
          organizerName: event.organizer_name,
          myEmail: account.email,
          myName: account.display_name,
          reply
        })
        const message: ComposedMessage = {
          to: [event.organizer_email],
          subject: replySubject(reply, event.title),
          text: replyText(reply, event.title, account.email),
          attachments: [
            {
              filename: 'invite-reply.ics',
              content: ics,
              contentType: 'text/calendar; method=REPLY'
            }
          ]
        }
        try {
          sendReply(event.account_id, message)
          replied = true
        } catch (e) {
          // Queueing must not lose the local RSVP — the outbox's own retries own
          // delivery. Log; the reply can be re-sent by answering again.
          logger.error('[calendar] failed to queue RSVP reply:', e)
        }
      }
      const updated = dao.calendar.get(eventId) ?? event
      return { ok: true, event: updated, replied }
    }
  }
}
