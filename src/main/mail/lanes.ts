/**
 * Smart-lane predicates — what each of the eleven lanes actually *means*.
 *
 * The lane set is fixed by the product concept (§13.3) and mirrored in the design system's
 * desktop kit; the ids live in the cross-process contract ({@link LANE_IDS}) because the
 * renderer needs them for the sidebar. This module owns the other half: one parameterised
 * SQL fragment per lane. `dao.listLane` / `dao.laneCounts` compose these into the same lean
 * feed query every other list uses — nothing else in the app defines a lane.
 *
 * Each predicate is a boolean over the feed's `messages m JOIN folders f ON f.id = m.folder_id`
 * shape, with every value bound (`?`), never interpolated. It is pure: the "today" boundary and
 * the addresses that count as "me" arrive in {@link LaneParams}, so no predicate reads a clock
 * or the accounts table, and a test can pin both.
 *
 * Privacy: every lane is plain SQL over already-stored columns. Nothing here calls out, and
 * the two heuristic lanes (Purchases, Travel) are a keyword list, not a classifier — a lane
 * never causes anything about a message to leave the machine.
 */
import { LANE_IDS, type LaneId } from '@shared/ipc'

// Re-exported so the lane list and the lane predicates read as one module; the canonical
// declaration stays in @shared/ipc, which the renderer compiles against (it cannot import main).
export { LANE_IDS, type LaneId }

export interface LaneParams {
  /** Local midnight, epoch ms — the Today boundary. Supplied by the caller; never read here. */
  todayStartMs: number
  /** Addresses that count as "me" for Mentions: the in-scope accounts' own addresses. */
  selfAddresses: readonly string[]
}

/** A lane as SQL: a boolean over `m`/`f`, its bound values, and its ordering when not by date. */
export interface LanePredicate {
  sql: string
  params: string[] | number[] | (string | number)[]
  /** Overrides the feed's default `m.date DESC, m.id DESC`. */
  orderBy?: string
}

/**
 * The keyword lists behind the only two heuristic lanes.
 *
 * ponytail: a lowercase substring match over subject + sender is the whole classifier. Ceiling:
 * English only, and "your order is ready" from a colleague lands in Purchases. Upgrade path when
 * that stings is a per-user editable list persisted alongside lane visibility — NOT a model:
 * this is a local-first client and a lane must never ship a message anywhere to be labelled.
 */
export const LANE_KEYWORDS: Record<'purchases' | 'travel', readonly string[]> = {
  purchases: [
    'order',
    'receipt',
    'invoice',
    'purchase',
    'payment',
    'shipped',
    'shipping',
    'delivery',
    'refund',
    'tracking'
  ],
  travel: [
    'flight',
    'boarding',
    'itinerary',
    'booking',
    'reservation',
    'hotel',
    'check-in',
    'departure',
    'airline',
    'trip'
  ]
}

/** Columns a keyword lane looks at: the subject and both halves of the sender. */
const KEYWORD_COLUMNS = ['m.subject', 'm.from_name', 'm.from_address']

/**
 * The inbox scope every inbox-derived lane starts from — the same one `listInbox` uses.
 * ponytail: scoped by folder NAME (RFC 3501's mandated canonical mailbox) to match `listInbox`
 * exactly; both switch to `f.role = 'inbox'` together once sync populates that role everywhere.
 */
const INBOX_SCOPE = "f.name = 'INBOX' AND m.snooze_until IS NULL"

/**
 * "Waiting on someone else": a message you sent that nobody has answered — no message newer
 * than it, in its thread, arrived anywhere other than a sent/drafts folder. A draft reply is
 * yours, not an answer, so it does not clear the lane. The `message_id` guard keeps a server
 * that files one sent message in two folders (Gmail's Sent + All Mail) from counting the copy
 * as the reply. A sent message with no thread yet matches: `r.thread_id = NULL` is never true,
 * so nothing can answer it, which is the right answer.
 */
const WAITING_SQL = `f.role = 'sent' AND NOT EXISTS (
       SELECT 1 FROM messages r JOIN folders rf ON rf.id = r.folder_id
       WHERE r.thread_id = m.thread_id
         AND r.deleted = 0
         AND (rf.role IS NULL OR rf.role NOT IN ('sent', 'drafts'))
         AND (r.message_id IS NULL OR m.message_id IS NULL OR r.message_id <> m.message_id)
         AND (r.date > m.date OR (r.date = m.date AND r.id > m.id))
     )`

/** Local midnight for the day containing `nowMs` — the Today lane's boundary, as a pure fn. */
export function startOfLocalDay(nowMs: number): number {
  const d = new Date(nowMs)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** A case-insensitive `LIKE '%needle%'` value with LIKE's own wildcards escaped. */
function contains(needle: string): string {
  return `%${needle.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`
}

/** OR a `LIKE` test for every (keyword × column) pair — the shape both heuristic lanes take. */
function keywordLane(keywords: readonly string[]): LanePredicate {
  const terms: string[] = []
  const params: string[] = []
  for (const keyword of keywords) {
    for (const column of KEYWORD_COLUMNS) {
      terms.push(`lower(${column}) LIKE ? ESCAPE '\\'`)
      params.push(contains(keyword))
    }
  }
  return { sql: `${INBOX_SCOPE} AND (${terms.join(' OR ')})`, params }
}

/**
 * Addressed directly to you: your address appears in the stored `To:` snapshot, so a bulk
 * message that reached you via a list (you are only in Bcc / the envelope) correctly falls out.
 *
 * ponytail: a substring test over the snapshot, not a JSON walk — it reads both shapes the
 * column actually holds (sync writes JSON, the .mbox import writes a raw address list) and
 * cannot throw on the malformed one. Ceiling: your address inside another recipient's *display
 * name* would count as a mention. Move to `json_each` if the import ever normalises its writes.
 */
function mentionsLane(selfAddresses: readonly string[]): LanePredicate {
  // No account in scope → nothing can be addressed to "me" (and `IN ()` is not valid SQL).
  if (selfAddresses.length === 0) return { sql: `${INBOX_SCOPE} AND 0`, params: [] }
  const terms = selfAddresses.map(() => `lower(m.to_addresses) LIKE ? ESCAPE '\\'`)
  return {
    sql: `${INBOX_SCOPE} AND m.to_addresses IS NOT NULL AND (${terms.join(' OR ')})`,
    params: selfAddresses.map(contains)
  }
}

/**
 * Lane id → its predicate. `Record<LaneId, …>` is the exhaustiveness check: a lane added to
 * {@link LANE_IDS} without a meaning here fails `npm run typecheck`.
 */
/**
 * Lanes whose badge counts rows rather than unread rows.
 *
 * Outbound mail arrives with the server's Seen flag already set (src/main/sync/messages.ts),
 * so an unread count over a sent-side lane is structurally always zero — the badge would be a
 * permanent 0 on exactly the lanes the design kit draws numbers on.
 */
export const TOTAL_COUNT_LANES: ReadonlySet<LaneId> = new Set<LaneId>(['waiting', 'sent', 'drafts'])

export const LANE_PREDICATES: Record<LaneId, (params: LaneParams) => LanePredicate> = {
  // Every account's INBOX, minus snoozed and deleted — the unified feed itself.
  inbox: () => ({ sql: INBOX_SCOPE, params: [] }),
  // The Inbox lane, narrowed to today: dated at or after the local midnight handed in.
  today: ({ todayStartMs }) => ({
    sql: `${INBOX_SCOPE} AND m.date >= ?`,
    params: [todayStartMs]
  }),
  waiting: () => ({ sql: WAITING_SQL, params: [] }),
  sent: () => ({ sql: "f.role = 'sent'", params: [] }),
  drafts: () => ({ sql: "f.role = 'drafts'", params: [] }),
  // Soonest-return first, like `listSnoozed`: the question is "what comes back, and when".
  snoozed: () => ({
    sql: 'm.snooze_until IS NOT NULL',
    params: [],
    orderBy: 'm.snooze_until ASC, m.id ASC'
  }),
  mentions: ({ selfAddresses }) => mentionsLane(selfAddresses),
  // Deliberately NOT inbox-scoped: this lane is the attachments feed (#34.2), which answers
  // "where is that file" across every folder — archive and sent included.
  attachments: () => ({ sql: 'm.has_attachments = 1', params: [] }),
  // A List-Id / List-Unsubscribe header is the sender declaring itself a list (migration 017).
  newsletters: () => ({ sql: `${INBOX_SCOPE} AND m.list_id IS NOT NULL`, params: [] }),
  purchases: () => keywordLane(LANE_KEYWORDS.purchases),
  travel: () => keywordLane(LANE_KEYWORDS.travel)
}
