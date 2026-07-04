/**
 * Thread grouping for initial sync (#81).
 *
 * Groups an account's messages into `threads` — a pure in-memory union-find over the
 * reply graph, with a normalized-subject fallback. Like #79/#80 this is a pure DB pass
 * (no live IMAP): load the account's messages, group, rewrite `threads`.
 *
 * Reference-data note: the IMAP ENVELOPE carries Message-ID and In-Reply-To but NOT the
 * References header, so #78/#79 leave `reference_ids` NULL. This algorithm consumes
 * `reference_ids` when present (proven by the unit tests) and today threads on In-Reply-To
 * + subject; it strengthens automatically once a follow-up populates `reference_ids` from
 * the References header (a small header-fetch on top of the envelope path).
 */
import type { Dao } from '@main/db/dao'
import type { Message } from '@main/db/models'

/** Same normalized subject within this gap chains into one thread (subject fallback only). */
// ponytail: 7-day window is a heuristic calibration knob; widen/narrow if mis-threading shows up.
export const SUBJECT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

/** The message fields threading needs — a narrow view of a `messages` row. */
export type ThreadInput = Pick<
  Message,
  'id' | 'message_id' | 'in_reply_to' | 'reference_ids' | 'subject' | 'date' | 'seen'
>

export interface GroupOptions {
  /** Subject-fallback window in ms (default {@link SUBJECT_WINDOW_MS}). */
  subjectWindowMs?: number
}

export interface ThreadingResult {
  /** Threads written for the account. */
  threads: number
  /** Messages regrouped. */
  messages: number
}

/** Strip surrounding <> and whitespace from a Message-ID; null when empty. */
export function stripMessageId(id: string | null | undefined): string | null {
  if (id == null) return null
  const trimmed = id.trim().replace(/^<|>$/g, '').trim()
  return trimmed.length ? trimmed : null
}

/** Split a whitespace-separated References value into normalized Message-IDs. */
export function parseReferences(refs: string | null | undefined): string[] {
  if (!refs) return []
  return refs
    .split(/\s+/)
    .map((r) => stripMessageId(r))
    .filter((r): r is string => r != null)
}

/**
 * Normalize a subject for the fallback bucket: strip repeated reply/forward prefixes
 * (Re:, Fwd:, Fw:, Aw:, Sv:, optionally numbered like `Re[2]:`), collapse whitespace,
 * lowercase. Returns '' for a null/blank subject (which never buckets).
 */
export function normalizeSubject(subject: string | null | undefined): string {
  if (!subject) return ''
  let s = subject.trim()
  const prefix = /^(re|fwd|fw|aw|sv)(\[\d+\])?\s*:\s*/i
  while (prefix.test(s)) s = s.replace(prefix, '')
  return s.replace(/\s+/g, ' ').trim().toLowerCase()
}

/** Disjoint-set (union-find) with path halving + union by size. */
class DSU {
  private readonly parent: number[]
  private readonly size: number[]
  constructor(n: number) {
    this.parent = Array.from({ length: n }, (_, i) => i)
    this.size = new Array(n).fill(1)
  }
  find(x: number): number {
    let root = x
    while (this.parent[root] !== root) {
      this.parent[root] = this.parent[this.parent[root]] // path halving
      root = this.parent[root]
    }
    return root
  }
  union(a: number, b: number): void {
    let ra = this.find(a)
    let rb = this.find(b)
    if (ra === rb) return
    if (this.size[ra] < this.size[rb]) [ra, rb] = [rb, ra]
    this.parent[rb] = ra
    this.size[ra] += this.size[rb]
  }
}

/**
 * Group messages into threads. Pure: no DB, no IMAP. Returns components as arrays of
 * message ids; every input appears in exactly one component (singletons included).
 *
 * Passes: (1) index by Message-ID, uniting same-id rows (one message copied across folders
 * in an account); (2) unite each message with any In-Reply-To / References target that
 * resolves to a known message (JWZ-style — tolerates a missing intermediate); (3) fallback:
 * bucket the messages that gained no reference parent by normalized subject and unite those
 * within `subjectWindowMs` of each other, so a reply whose headers were stripped still lands
 * on its conversation without fusing two well-formed reference threads.
 */
export function groupMessages(messages: ThreadInput[], opts: GroupOptions = {}): number[][] {
  const windowMs = opts.subjectWindowMs ?? SUBJECT_WINDOW_MS
  const dsu = new DSU(messages.length)

  // (1) Message-ID → first index; collisions (cross-folder dup) unite.
  const byMessageId = new Map<string, number>()
  messages.forEach((msg, i) => {
    const id = stripMessageId(msg.message_id)
    if (id == null) return
    const seen = byMessageId.get(id)
    if (seen == null) byMessageId.set(id, i)
    else dsu.union(seen, i)
  })

  // (2) Reference edges. A message is "parentless" when none of its refs resolved.
  const parentless: number[] = []
  messages.forEach((msg, i) => {
    const refs = [stripMessageId(msg.in_reply_to), ...parseReferences(msg.reference_ids)]
    let linked = false
    for (const ref of refs) {
      if (ref == null) continue
      const target = byMessageId.get(ref)
      if (target != null && target !== i) {
        dsu.union(i, target)
        linked = true
      }
    }
    if (!linked) parentless.push(i)
  })

  // (3) Subject fallback for parentless messages, within the time window.
  const buckets = new Map<string, number[]>()
  for (const i of parentless) {
    const key = normalizeSubject(messages[i].subject)
    if (!key) continue // no subject → no fallback grouping
    const arr = buckets.get(key)
    if (arr) arr.push(i)
    else buckets.set(key, [i])
  }
  for (const bucket of buckets.values()) {
    bucket.sort((a, b) => (messages[a].date ?? 0) - (messages[b].date ?? 0))
    for (let k = 1; k < bucket.length; k++) {
      const prev = messages[bucket[k - 1]].date ?? 0
      const cur = messages[bucket[k]].date ?? 0
      if (cur - prev <= windowMs) dsu.union(bucket[k - 1], bucket[k])
    }
  }

  const components = new Map<number, number[]>()
  messages.forEach((msg, i) => {
    const root = dsu.find(i)
    const arr = components.get(root)
    if (arr) arr.push(msg.id)
    else components.set(root, [msg.id])
  })
  return [...components.values()]
}

/**
 * Recompute and persist all threads for one account. Idempotent: drops the account's
 * existing threads (FK `ON DELETE SET NULL` clears `messages.thread_id`) and rebuilds from
 * the current messages, so a re-run after new mail arrives just re-partitions.
 */
// ponytail: full rebuild per account — simple + idempotent while nothing holds a thread id.
// Switch to incremental reconcile if the live loop (#82) needs stable thread ids across syncs.
export function rebuildThreads(
  dao: Dao,
  accountId: number,
  opts: GroupOptions = {}
): ThreadingResult {
  const messages = dao.messages.listByAccount(accountId)
  const components = groupMessages(messages, opts)
  const byId = new Map(messages.map((msg) => [msg.id, msg]))

  return dao.transaction(() => {
    for (const t of dao.threads.listByAccount(accountId)) dao.threads.remove(t.id)
    for (const ids of components) {
      const members = ids.map((id) => byId.get(id)).filter((msg): msg is Message => msg != null)
      if (members.length === 0) continue
      // Thread title = the earliest message's subject (the conversation's origin), newest
      // message drives the inbox sort, unread = members still unseen.
      let earliest = members[0]
      let last: number | null = null
      let unread = 0
      for (const msg of members) {
        if (msg.date != null) {
          if (last == null || msg.date > last) last = msg.date
          if (earliest.date == null || msg.date < earliest.date) earliest = msg
        }
        if (!msg.seen) unread += 1
      }
      const threadId = dao.threads.create({
        account_id: accountId,
        subject: earliest.subject ?? null,
        last_message_at: last,
        message_count: members.length,
        unread_count: unread
      })
      for (const msg of members) dao.messages.update(msg.id, { thread_id: threadId })
    }
    return { threads: components.length, messages: messages.length }
  })
}
