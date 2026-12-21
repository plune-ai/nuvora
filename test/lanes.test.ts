import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import schema009 from '../src/main/db/migrations/009_message_snooze.sql?raw'
import schema017 from '../src/main/db/migrations/017_message_list_id.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import type { NewMessage } from '../src/main/db/models'
import { LANE_IDS, LANE_PREDICATES, startOfLocalDay, type LaneId } from '../src/main/mail/lanes'
import { parsedListId } from '../src/main/sync/bodies'
import { parseListId } from '../src/main/sync/messages'
import type { ParsedMail } from 'mailparser'

// Same harness as dao.test.ts: better-sqlite3 is an Electron-ABI native addon and can't load
// under Vitest, so the DAO runs against node:sqlite with the shipped migration SQL — the lanes
// are exercised as real SQL against a real engine, not against a hand-written stub.

// A pinned "now" (local time, so the local-midnight boundary is deterministic on any TZ) —
// every read below passes it, so nothing in the suite depends on when it runs.
const NOW = new Date(2026, 8, 9, 10, 30, 0).getTime() // 9 Sep 2026, 10:30 local
const TODAY_0900 = new Date(2026, 8, 9, 9, 0, 0).getTime()
const TODAY_0800 = new Date(2026, 8, 9, 8, 0, 0).getTime()
const YESTERDAY_2300 = new Date(2026, 8, 8, 23, 0, 0).getTime()
const HOUR = 3600_000

let raw: DatabaseSync
let dao: Dao
let me: number
let inboxF: number
let sentF: number
let draftsF: number
let digestId: number

/** Subjects of a lane's feed, in the order the lane returns them. */
function subjects(lane: LaneId, opts: { accountId?: number } = {}): (string | null)[] {
  return dao.messages.listLane(lane, { ...opts, now: NOW }).map((r) => r.subject)
}

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema005) // messages.answered / messages.deleted
  raw.exec(schema009) // messages.snooze_until
  raw.exec(schema017) // messages.list_id — the Newsletters lane
  dao = createDao(raw as unknown as Database)

  me = dao.accounts.create({ email: 'me@example.com', provider: 'imap', auth_type: 'password' })
  inboxF = dao.folders.create({ account_id: me, name: 'INBOX', role: 'inbox' })
  sentF = dao.folders.create({ account_id: me, name: 'Sent', role: 'sent' })
  draftsF = dao.folders.create({ account_id: me, name: 'Drafts', role: 'drafts' })
  const archiveF = dao.folders.create({ account_id: me, name: 'Archive', role: null })

  // Two threads: one still waiting on a reply, one already answered.
  const waitingThread = dao.threads.create({ account_id: me, subject: 'waiting' })
  const answeredThread = dao.threads.create({ account_id: me, subject: 'answered' })

  const seed = (folderId: number, subject: string, over: Partial<NewMessage> = {}): number =>
    dao.messages.create({
      account_id: me,
      folder_id: folderId,
      subject,
      from_name: 'Someone',
      from_address: 'someone@example.com',
      to_addresses: JSON.stringify([{ name: 'Team', address: 'team@example.com' }]),
      date: TODAY_0900,
      ...over
    })

  seed(inboxF, 'plain inbox note')
  seed(inboxF, 'yesterday note', { date: YESTERDAY_2300 })
  seed(archiveF, 'archived note')
  seed(inboxF, 'deleted note', { deleted: 1 })
  seed(inboxF, 'report attached', { has_attachments: 1 })
  seed(inboxF, 'direct to me', {
    to_addresses: JSON.stringify([{ name: 'Me', address: 'Me@Example.com' }])
  })
  digestId = seed(inboxF, 'weekly digest', {
    list_id: '<weekly.lists.example.com>',
    to_addresses: JSON.stringify([{ name: 'Subscribers', address: 'list@example.com' }])
  })
  seed(inboxF, 'Your ORDER has shipped')
  seed(inboxF, 'Flight itinerary')
  seed(inboxF, 'Lunch tomorrow') // matches neither keyword lane

  // Waiting: a sent message whose thread has only an OLDER inbound message, plus a draft reply
  // that must NOT count as an answer (it is mine, not theirs).
  seed(sentF, 'sent unanswered', { thread_id: waitingThread, date: TODAY_0900 })
  seed(inboxF, 'their older question', { thread_id: waitingThread, date: TODAY_0800 })
  seed(draftsF, 'draft reply', { thread_id: waitingThread, date: NOW })
  // ...and a sent message that a newer inbound message in the same thread DID answer.
  seed(sentF, 'sent answered', { thread_id: answeredThread, date: TODAY_0800 })
  seed(inboxF, 'their answer', { thread_id: answeredThread, date: TODAY_0900 })

  // Snoozed, soonest-return first (create order is deliberately the reverse).
  const later = seed(inboxF, 'snoozed later note')
  const sooner = seed(inboxF, 'snoozed sooner note')
  dao.messages.setSnooze(later, NOW + 2 * HOUR)
  dao.messages.setSnooze(sooner, NOW + HOUR)

  // A second account, for the per-account narrowing.
  const other = dao.accounts.create({
    email: 'other@example.com',
    provider: 'imap',
    auth_type: 'password'
  })
  const otherInbox = dao.folders.create({ account_id: other, name: 'INBOX', role: 'inbox' })
  dao.messages.create({
    account_id: other,
    folder_id: otherInbox,
    subject: 'other account note',
    date: TODAY_0900
  })
})

describe('the lane canon', () => {
  it('is the eleven lanes of the concept, in sidebar order', () => {
    expect([...LANE_IDS]).toEqual([
      'inbox',
      'today',
      'waiting',
      'sent',
      'drafts',
      'snoozed',
      'mentions',
      'attachments',
      'newsletters',
      'purchases',
      'travel'
    ])
  })

  it('takes the today boundary as a bound parameter, never from a clock', () => {
    // The predicate must be a pure function of what it is handed: same params in, same SQL out.
    const predicate = LANE_PREDICATES.today({ todayStartMs: 12345, selfAddresses: [] })
    expect(predicate.params).toEqual([12345])
    expect(predicate.sql).toContain('m.date >= ?')
  })

  it('resolves a day boundary to local midnight', () => {
    expect(startOfLocalDay(NOW)).toBe(new Date(2026, 8, 9).getTime())
    expect(startOfLocalDay(YESTERDAY_2300)).toBe(new Date(2026, 8, 8).getTime())
  })
})

describe('lane feeds', () => {
  it('Inbox: INBOX mail, minus snoozed and deleted', () => {
    const feed = subjects('inbox')
    expect(feed).toContain('plain inbox note')
    expect(feed).not.toContain('archived note') // lives outside INBOX
    expect(feed).not.toContain('snoozed sooner note') // hidden until it returns
    expect(feed).not.toContain('deleted note')
  })

  it('Today: the Inbox lane cut at local midnight', () => {
    const feed = subjects('today')
    expect(feed).toContain('plain inbox note') // today 09:00
    expect(feed).not.toContain('yesterday note') // yesterday 23:00 — the boundary case
  })

  it('Waiting: sent mail nobody answered; a newer inbound reply clears it', () => {
    const feed = subjects('waiting')
    expect(feed).toContain('sent unanswered')
    expect(feed).not.toContain('sent answered')
  })

  it('Waiting: my own draft reply is not an answer', () => {
    // The draft is the newest message in the waiting thread; the lane must ignore it, since
    // "waiting" means waiting on someone else.
    expect(dao.messages.listLane('drafts', { now: NOW }).map((r) => r.subject)).toContain(
      'draft reply'
    )
    expect(subjects('waiting')).toContain('sent unanswered')
  })

  it('Sent: folders with role=sent', () => {
    const feed = subjects('sent')
    expect(feed).toContain('sent unanswered')
    expect(feed).not.toContain('plain inbox note')
  })

  it('Drafts: folders with role=drafts', () => {
    const feed = subjects('drafts')
    expect(feed).toContain('draft reply')
    expect(feed).not.toContain('sent unanswered')
  })

  it('Snoozed: pending returns only, soonest first', () => {
    const feed = subjects('snoozed')
    expect(feed).toEqual(['snoozed sooner note', 'snoozed later note'])
    expect(feed).not.toContain('plain inbox note')
  })

  it('Mentions: addressed to me in To:, not bulk mail that merely reached me', () => {
    const feed = subjects('mentions', { accountId: me })
    expect(feed).toContain('direct to me') // To: Me@Example.com — matched case-insensitively
    expect(feed).not.toContain('weekly digest') // To: the list, not me
    expect(feed).not.toContain('plain inbox note') // To: the team alias
  })

  it('Attachments: rows carrying one', () => {
    const feed = subjects('attachments')
    expect(feed).toContain('report attached')
    expect(feed).not.toContain('plain inbox note')
  })

  it('Newsletters: keyed off the captured List-Id, not off keywords', () => {
    const feed = subjects('newsletters')
    expect(feed).toContain('weekly digest')
    expect(feed).not.toContain('plain inbox note')

    // Prove the column is what decides: clear it and the lane drops the row.
    dao.messages.update(digestId, { list_id: null })
    expect(subjects('newsletters')).not.toContain('weekly digest')
  })

  it('Purchases: keyword match over subject/sender, case-insensitive', () => {
    const feed = subjects('purchases')
    expect(feed).toContain('Your ORDER has shipped') // uppercase keyword still matches
    expect(feed).not.toContain('Lunch tomorrow')
  })

  it('Travel: keyword match over subject/sender', () => {
    const feed = subjects('travel')
    expect(feed).toContain('Flight itinerary')
    expect(feed).not.toContain('Lunch tomorrow')
  })

  it('narrows every lane to one account when asked', () => {
    expect(subjects('inbox')).toContain('other account note')
    expect(subjects('inbox', { accountId: me })).not.toContain('other account note')
  })

  it('orders a feed newest first, like every other list', () => {
    const dates = dao.messages.listLane('inbox', { now: NOW }).map((r) => r.date ?? 0)
    expect([...dates]).toEqual([...dates].sort((a, b) => b - a))
  })
})

// The Newsletters lane is only as good as the header capture that feeds `list_id`. Both capture
// points are pure functions over what the server / mailparser handed back, so they are pinned
// here rather than left to be discovered empty in a real mailbox.
describe('list_id capture', () => {
  it('reads List-Id out of an envelope header block, ignoring other headers', () => {
    expect(parseListId(Buffer.from('List-Id: Weekly <weekly.example.com>\r\n\r\n'))).toBe(
      'Weekly <weekly.example.com>'
    )
    expect(parseListId(Buffer.from('References: <a@x.com>\r\n\r\n'))).toBeNull()
    expect(parseListId(undefined)).toBeNull()
  })

  it('falls back to List-Unsubscribe when the sender omits List-Id', () => {
    expect(parseListId(Buffer.from('List-Unsubscribe: <https://x.example/u>\r\n'))).toBe(
      '<https://x.example/u>'
    )
  })

  it('reads the same headers back off a parsed body', () => {
    const parsed = (entries: [string, string][]): ParsedMail =>
      ({ headers: new Map(entries) }) as unknown as ParsedMail
    expect(parsedListId(parsed([['list-id', '<weekly.example.com>']]))).toBe('<weekly.example.com>')
    expect(parsedListId(parsed([['subject', 'hello']]))).toBeNull()
  })
})

describe('laneCounts', () => {
  it('reports an unread count for every lane, and drops a message once it is read', () => {
    const counts = dao.messages.laneCounts({ now: NOW })
    expect(Object.keys(counts).sort()).toEqual([...LANE_IDS].sort())

    expect(counts.newsletters).toBe(1) // the unread digest
    expect(counts.travel).toBe(1) // the unread flight itinerary

    dao.messages.update(digestId, { seen: 1 })
    const after = dao.messages.laneCounts({ now: NOW })
    expect(after.newsletters).toBe(0) // read → out of the badge
    expect(after.travel).toBe(1) // untouched
  })

  it('narrows to one account when asked', () => {
    expect(dao.messages.laneCounts({ now: NOW }).inbox).toBeGreaterThan(
      dao.messages.laneCounts({ now: NOW, accountId: me }).inbox
    )
  })
})

describe('sent-side lane counts', () => {
  it('counts rows there, not unread rows — outbound mail is stored already read', () => {
    // Sync writes the server's \Seen flag (src/main/sync/messages.ts), so a real sent row is
    // seen=1; an unread count over these lanes would be a permanent zero on the badge.
    const before = dao.messages.laneCounts({ now: NOW })
    const readThread = dao.threads.create({ account_id: me, subject: 'read and waiting' })
    dao.messages.create({
      account_id: me,
      folder_id: sentF,
      subject: 'sent, already read',
      thread_id: readThread,
      date: TODAY_0800,
      seen: 1
    })
    dao.messages.create({
      account_id: me,
      folder_id: draftsF,
      subject: 'draft, already read',
      date: TODAY_0800,
      seen: 1
    })
    const after = dao.messages.laneCounts({ now: NOW })
    expect(after.sent).toBe(before.sent + 1)
    expect(after.drafts).toBe(before.drafts + 1)
    expect(after.waiting).toBe(before.waiting + 1)
  })

  it('still counts only unread on the inbound lanes', () => {
    const before = dao.messages.laneCounts({ now: NOW })
    dao.messages.create({
      account_id: me,
      folder_id: inboxF,
      subject: 'inbox note, already read',
      date: TODAY_0800,
      seen: 1
    })
    expect(dao.messages.laneCounts({ now: NOW }).inbox).toBe(before.inbox)
  })
})

describe('lane edge cases the predicates guard', () => {
  it('does not let a second copy of a sent message answer it, but a real reply does', () => {
    // Gmail files one sent message in both Sent and All Mail. Without WAITING_SQL's message_id
    // guard the copy reads as "a newer message in this thread from a non-sent folder" — a reply
    // from yourself. Every other seeded row leaves message_id NULL, so only this exercises it.
    const thread = dao.threads.create({ account_id: me, subject: 'gmail two-copy' })
    const allMail = dao.folders.create({ account_id: me, name: 'All Mail', role: null })
    dao.messages.create({
      account_id: me,
      folder_id: sentF,
      subject: 'about the invoice',
      thread_id: thread,
      message_id: '<ask@me.example>',
      date: TODAY_0800
    })
    dao.messages.create({
      account_id: me,
      folder_id: allMail,
      subject: 'about the invoice (All Mail copy)',
      thread_id: thread,
      message_id: '<ask@me.example>',
      date: TODAY_0900
    })
    expect(subjects('waiting')).toContain('about the invoice')

    dao.messages.create({
      account_id: me,
      folder_id: inboxF,
      subject: 'Re: about the invoice',
      thread_id: thread,
      message_id: '<reply@them.example>',
      date: NOW
    })
    expect(subjects('waiting')).not.toContain('about the invoice')
  })

  it('keeps Newsletters in the inbox and Attachments across every folder', () => {
    const archive = dao.folders.create({ account_id: me, name: 'Archive/2026', role: null })
    dao.messages.create({
      account_id: me,
      folder_id: archive,
      subject: 'archived digest',
      list_id: '<weekly.lists.example.com>',
      date: TODAY_0800
    })
    dao.messages.create({
      account_id: me,
      folder_id: sentF,
      subject: 'sent with a file',
      has_attachments: 1,
      date: TODAY_0800
    })
    // Newsletters shares the inbox scope its sibling content lanes use…
    expect(subjects('newsletters')).toContain('weekly digest')
    expect(subjects('newsletters')).not.toContain('archived digest')
    // …while Attachments is deliberately the "where is that file" feed across all mail.
    expect(subjects('attachments')).toContain('sent with a file')
    expect(subjects('attachments')).toContain('report attached')
  })
})
