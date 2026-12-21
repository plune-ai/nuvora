import { logger } from '@main/logger'
import type { IpcMain } from 'electron'
import {
  IpcChannel,
  type CalendarAttendee,
  type CalendarCreateResult,
  type CalendarEventDto,
  type CalendarEventStatus,
  type CalendarRsvp,
  type CalendarRsvpResult,
  type ImportInviteResult,
  type InspectInviteResult
} from '@shared/ipc'
import { handleIpc } from '@main/ipc'
import type { Dao } from '@main/db/dao'
import type { CalendarEvent } from '@main/db/models'
import type { CalendarService } from './service'
import { parseIcal } from './ical'

/**
 * Calendar handlers (#50). CRUD and listing are pure DAO shaping; the invite
 * channels are the one part that touches the filesystem (an .ics attachment's
 * bytes), so the materialize-first read is injected — the same seam the #29
 * download and #34 preview handlers use.
 *
 * Every invite outcome — not an attachment, not readable, no event inside — is
 * data (`ok: false` + a message), not a thrown IPC error: the UI shows it beside
 * the attachment, where the user can still just download the file.
 */

/** Read a stored file's bytes; null when missing/unreadable. Same shape as #34's injected read. */
export type ReadInviteBytes = (sourcePath: string) => Promise<Buffer | null>

export interface CalendarHandlerDeps {
  dao: Dao
  service: CalendarService
  /** Fetch + cache a message's body/attachments on demand (the sync manager's `fetchBody`). */
  fetchBody: (messageId: number) => Promise<void>
  /** Read an attachment's bytes off disk; injected so the handler stays fs-free. */
  readAttachment: ReadInviteBytes
}

/** True when an attachment looks like a calendar invitation by MIME type or filename. */
export function isCalendarAttachment(a: {
  mime_type: string | null
  filename: string | null
}): boolean {
  const mime = a.mime_type?.split(';')[0].trim().toLowerCase()
  if (mime === 'text/calendar' || mime === 'application/ics') return true
  return /\.(ics|ical)$/i.test(a.filename ?? '')
}

/** Fold a DB row into the wire DTO (snake_case columns → the camelCase the renderer sees). */
export function toEventDto(event: CalendarEvent): CalendarEventDto {
  let attendees: CalendarAttendee[] = []
  try {
    const parsed: unknown = JSON.parse(event.attendees)
    if (Array.isArray(parsed)) {
      attendees = parsed.filter(
        (a): a is CalendarAttendee =>
          typeof a === 'object' && a !== null && typeof (a as CalendarAttendee).email === 'string'
      )
    }
  } catch {
    // A hand-edited DB or an older shape — render zero attendees rather than crash.
  }
  const rsvps: CalendarRsvp[] = ['accepted', 'tentative', 'declined']
  const status: CalendarEventStatus =
    event.status === 'tentative' || event.status === 'cancelled' ? event.status : 'confirmed'
  return {
    id: event.id,
    accountId: event.account_id,
    uid: event.uid,
    title: event.title,
    description: event.description,
    location: event.location,
    start: event.start_ms,
    end: event.end_ms,
    allDay: event.all_day === 1,
    status,
    organizerEmail: event.organizer_email,
    organizerName: event.organizer_name,
    attendees,
    myRsvp: rsvps.find((r) => r === event.my_rsvp) ?? null,
    remindAt: event.remind_at,
    messageId: event.message_id
  }
}

/**
 * Materialize an .ics attachment's bytes: fetch the message body first when the
 * attachment was never written out (#80) — the same materialize-first path the
 * download and preview handlers run. Returns the text, or null with a reason.
 */
async function readInviteText(
  deps: CalendarHandlerDeps,
  attachmentId: number
): Promise<
  { ok: true; text: string; messageId: number; accountId: number } | { ok: false; message: string }
> {
  const { dao, fetchBody, readAttachment } = deps
  let att = dao.attachments.get(attachmentId)
  if (!att) return { ok: false, message: 'That attachment no longer exists.' }
  if (!isCalendarAttachment(att)) {
    return { ok: false, message: 'That attachment is not a calendar invitation.' }
  }
  if (!att.storage_path) {
    try {
      await fetchBody(att.message_id)
    } catch (error) {
      // Offline / auth lapse — fall through and report honestly rather than throw.
      logger.error(`[calendar] body fetch for invite ${attachmentId} failed:`, error)
    }
    att = dao.attachments.get(attachmentId)
  }
  if (!att?.storage_path) {
    return { ok: false, message: 'Download the message first — the invitation hasn’t arrived yet.' }
  }
  const bytes = await readAttachment(att.storage_path)
  if (!bytes) return { ok: false, message: 'The invitation file could not be read.' }
  const msg = dao.messages.get(att.message_id)
  if (!msg) return { ok: false, message: 'The message this invitation came from is gone.' }
  return {
    ok: true,
    text: bytes.toString('utf8'),
    messageId: att.message_id,
    accountId: msg.account_id
  }
}

export function registerCalendarHandlers(ipcMain: IpcMain, deps: CalendarHandlerDeps): void {
  const { dao, service } = deps

  handleIpc(ipcMain, IpcChannel.CalendarList, (req): CalendarEventDto[] =>
    service.listRange(req.from, req.to, req.accountId).map(toEventDto)
  )

  handleIpc(ipcMain, IpcChannel.CalendarCreate, (req): CalendarCreateResult => {
    const result = service.create(req.event)
    return result.ok ? { ok: true, event: toEventDto(result.event) } : result
  })

  handleIpc(ipcMain, IpcChannel.CalendarUpdate, (req): CalendarEventDto | null => {
    const updated = service.update(req.id, req.patch)
    return updated ? toEventDto(updated) : null
  })

  handleIpc(ipcMain, IpcChannel.CalendarDelete, (req): void => {
    service.remove(req.id)
  })

  // Preview without importing: the invite card renders this and offers the buttons.
  handleIpc(
    ipcMain,
    IpcChannel.CalendarInspectInvite,
    async (req): Promise<InspectInviteResult> => {
      const source = await readInviteText(deps, req.attachmentId)
      if (!source.ok) return source
      const invite = parseIcal(source.text)
      if (!invite.event) {
        return { ok: false, message: 'This file has no readable calendar event.' }
      }
      const event = invite.event
      const account = dao.accounts.get(source.accountId)
      const myEmail = account?.email.toLowerCase() ?? null
      const amOrganizer = myEmail != null && event.organizer?.email.toLowerCase() === myEmail
      // A REQUEST without an attendee list is still an invitation to the recipient —
      // some senders omit ATTENDEEs entirely — but never to its own organizer.
      const isAttendee =
        myEmail != null &&
        !amOrganizer &&
        (event.attendees.some((a) => a.email.toLowerCase() === myEmail) ||
          invite.method === 'REQUEST')
      const existing = event.uid ? dao.calendar.findByUid(source.accountId, event.uid) : undefined
      return {
        ok: true,
        preview: {
          method: invite.method,
          title: event.title?.trim() || '(no title)',
          start: event.start,
          end: event.end,
          allDay: event.allDay,
          location: event.location,
          description: event.description,
          status: event.status,
          organizerEmail: event.organizer?.email ?? null,
          organizerName: event.organizer?.name ?? null,
          amOrganizer,
          isAttendee
        },
        existing: existing ? { id: existing.id, myRsvp: toEventDto(existing).myRsvp } : null
      }
    }
  )

  // Import (+ optional RSVP in the same call): the one action the invite card's
  // buttons run. Re-importing the same UID updates the event in place.
  handleIpc(ipcMain, IpcChannel.CalendarImportInvite, async (req): Promise<ImportInviteResult> => {
    const source = await readInviteText(deps, req.attachmentId)
    if (!source.ok) return source
    const invite = parseIcal(source.text)
    if (!invite.event) {
      return { ok: false, message: 'This file has no readable calendar event.' }
    }
    const { id, created } = service.importInvite(invite.event, {
      accountId: source.accountId,
      messageId: source.messageId
    })
    if (req.reply) {
      const answered = service.respond(id, req.reply)
      if (!answered.ok) return { ok: false, message: answered.message }
      return {
        ok: true,
        event: toEventDto(answered.event),
        created,
        replied: answered.replied
      }
    }
    const imported = dao.calendar.get(id)
    if (!imported) return { ok: false, message: 'The event could not be saved.' }
    return { ok: true, event: toEventDto(imported), created, replied: false }
  })

  // Answer an already-imported invitation (from the event details view).
  handleIpc(ipcMain, IpcChannel.CalendarSetRsvp, (req): CalendarRsvpResult => {
    const answered = service.respond(req.id, req.reply)
    return answered.ok
      ? { ok: true, event: toEventDto(answered.event), replied: answered.replied }
      : answered
  })
}
