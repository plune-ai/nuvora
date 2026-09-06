import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema015 from '../src/main/db/migrations/015_calendar_events.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import {
  isCalendarAttachment,
  registerCalendarHandlers,
  toEventDto
} from '../src/main/calendar/ipc'
import { createCalendarService } from '../src/main/calendar/service'
import { IpcChannel, type ImportInviteResult, type InspectInviteResult } from '../src/shared/ipc'

// The invite channels are the one part of the calendar that touches the filesystem,
// so both IO seams are faked here — `fetchBody` (materialize-first, as the sync
// manager does) and `readAttachment` (the bytes off disk) — while the handlers run
// against the real node:sqlite DAO seeded from the shipped migration SQL.

function createFakeIpcMain(): {
  handlers: Record<string, (...args: unknown[]) => unknown>
  handle(channel: string, cb: (...args: unknown[]) => unknown): void
} {
  const handlers: Record<string, (...args: unknown[]) => unknown> = {}
  return {
    handlers,
    handle(channel, cb) {
      handlers[channel] = cb
    }
  }
}

const REQUEST_ICS = [
  'BEGIN:VCALENDAR',
  'METHOD:REQUEST',
  'BEGIN:VEVENT',
  'UID:dentist-9@x.com',
  'SUMMARY:Dentist',
  'DTSTART:20260910T100000Z',
  'DTEND:20260910T110000Z',
  'ORGANIZER;CN=Alice:mailto:alice@x.com',
  'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:me@x.com',
  'END:VEVENT',
  'END:VCALENDAR'
].join('\r\n')

let raw: DatabaseSync
let dao: Dao
let ipcMain: ReturnType<typeof createFakeIpcMain>
let fetchBody: ReturnType<typeof vi.fn>
let readAttachment: ReturnType<typeof vi.fn>
let sendReply: ReturnType<typeof vi.fn>
let accountId: number
let messageId: number
let attachmentId: number

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema015)
  dao = createDao(raw as unknown as Database)
  ipcMain = createFakeIpcMain()
  fetchBody = vi.fn()
  readAttachment = vi.fn()
  sendReply = vi.fn()
  accountId = dao.accounts.create({ email: 'me@x.com', provider: 'imap', auth_type: 'password' })
  const folderId = dao.folders.create({ account_id: accountId, name: 'INBOX' })
  messageId = dao.messages.create({
    account_id: accountId,
    folder_id: folderId,
    subject: 'Invitation'
  })
  attachmentId = dao.attachments.create({
    message_id: messageId,
    filename: 'invite.ics',
    mime_type: 'text/calendar; method=REQUEST',
    // Bytes are on disk in the common case; the materialize-first test clears this.
    storage_path: '/store/invite.ics'
  })

  registerCalendarHandlers(ipcMain as never, {
    dao,
    service: createCalendarService({ dao, sendReply }),
    fetchBody,
    readAttachment
  })
})

async function inspect(aid = attachmentId): Promise<InspectInviteResult> {
  return ipcMain.handlers[IpcChannel.CalendarInspectInvite](
    {},
    { attachmentId: aid }
  ) as Promise<InspectInviteResult>
}

async function importInvite(
  aid = attachmentId,
  reply?: 'accepted' | 'tentative' | 'declined'
): Promise<ImportInviteResult> {
  return ipcMain.handlers[IpcChannel.CalendarImportInvite](
    {},
    { attachmentId: aid, reply }
  ) as Promise<ImportInviteResult>
}

describe('calendar:inspectInvite (#50)', () => {
  it('previews a calendar attachment without importing anything', async () => {
    readAttachment.mockResolvedValue(Buffer.from(REQUEST_ICS))
    const result = await inspect()
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.preview.title).toBe('Dentist')
      expect(result.preview.start).toBe(Date.UTC(2026, 8, 10, 10, 0, 0))
      expect(result.preview.method).toBe('REQUEST')
      expect(result.preview.isAttendee).toBe(true) // me@x.com is on the ATTENDEE list
      expect(result.preview.amOrganizer).toBe(false)
      expect(result.existing).toBeNull()
    }
    expect(dao.calendar.listRange(0, Date.UTC(2026, 9, 1))).toHaveLength(0) // nothing written
  })

  it('materializes the bytes first when the body was never fetched', async () => {
    dao.attachments.update(attachmentId, { storage_path: null }) // body never fetched
    readAttachment.mockResolvedValue(Buffer.from(REQUEST_ICS))
    fetchBody.mockImplementation(async (mid: number) => {
      dao.attachments.update(attachmentId, { storage_path: `/store/${mid}/1` })
    })
    const result = await inspect()
    expect(fetchBody).toHaveBeenCalledWith(messageId)
    expect(result.ok).toBe(true)
  })

  it('refuses a non-calendar attachment as data', async () => {
    const pdfId = dao.attachments.create({
      message_id: messageId,
      filename: 'report.pdf',
      mime_type: 'application/pdf'
    })
    const result = await inspect(pdfId)
    expect(result.ok).toBe(false)
  })

  it('reports unreadable calendars as data, keeping the file downloadable', async () => {
    readAttachment.mockResolvedValue(Buffer.from('not an ics'))
    const result = await inspect()
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('no readable calendar event')
  })

  it('recognizes an existing import by UID and carries its RSVP', async () => {
    readAttachment.mockResolvedValue(Buffer.from(REQUEST_ICS))
    const imported = await importInvite()
    expect(imported.ok).toBe(true)
    const result = await inspect()
    if (result.ok) {
      expect(result.existing?.myRsvp).toBeNull()
      expect(result.existing?.id).toBeGreaterThan(0)
    }
  })
})

describe('calendar:importInvite (#50)', () => {
  it('imports without a reply, then re-imports the same UID in place', async () => {
    readAttachment.mockResolvedValue(Buffer.from(REQUEST_ICS))
    const first = await importInvite()
    expect(first.ok).toBe(true)
    if (first.ok) expect(first.created).toBe(true)

    const second = await importInvite()
    expect(second.ok).toBe(true)
    if (second.ok) {
      expect(second.created).toBe(false)
      expect(second.event.id).toBe(first.ok ? first.event.id : -1)
    }
    expect(sendReply).not.toHaveBeenCalled()
  })

  it('imports with an RSVP and queues the reply to the organizer', async () => {
    readAttachment.mockResolvedValue(Buffer.from(REQUEST_ICS))
    const result = await importInvite(attachmentId, 'accepted')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.event.myRsvp).toBe('accepted')
      expect(result.replied).toBe(true)
    }
    expect(sendReply).toHaveBeenCalledTimes(1)
    expect(sendReply.mock.calls[0][0]).toBe(accountId)
  })
})

describe('calendar:setRsvp + DTO folding (#50)', () => {
  it('answers an imported event through its local id', async () => {
    readAttachment.mockResolvedValue(Buffer.from(REQUEST_ICS))
    const imported = await importInvite()
    if (!imported.ok) throw new Error('setup failed')

    const answer = ipcMain.handlers[IpcChannel.CalendarSetRsvp](
      {},
      {
        id: imported.event.id,
        reply: 'tentative'
      }
    ) as { ok: true; event: { myRsvp: string | null }; replied: boolean }

    expect(answer.ok).toBe(true)
    expect(answer.event.myRsvp).toBe('tentative')
    expect(answer.replied).toBe(true)
  })

  it('folds attendees JSON defensively — a malformed blob renders zero attendees', () => {
    const id = dao.calendar.create({
      account_id: accountId,
      title: 'X',
      start_ms: 1,
      end_ms: 2,
      attendees: '{not json'
    })
    const dto = toEventDto(dao.calendar.get(id)!)
    expect(dto.attendees).toEqual([])
    expect(dto.myRsvp).toBeNull()
  })
})

describe('isCalendarAttachment', () => {
  it('accepts by MIME (with method params) or by .ics/.ical filename', () => {
    expect(
      isCalendarAttachment({ mime_type: 'text/calendar; method=REQUEST', filename: null })
    ).toBe(true)
    expect(isCalendarAttachment({ mime_type: 'application/ics', filename: null })).toBe(true)
    expect(
      isCalendarAttachment({ mime_type: 'application/octet-stream', filename: 'TEAM.ICS' })
    ).toBe(true)
    expect(isCalendarAttachment({ mime_type: null, filename: 'trip.ical' })).toBe(true)
    expect(isCalendarAttachment({ mime_type: 'application/pdf', filename: 'report.pdf' })).toBe(
      false
    )
    expect(isCalendarAttachment({ mime_type: null, filename: null })).toBe(false)
  })
})
