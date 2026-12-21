/**
 * Paginated envelope FETCH for initial sync (#78).
 *
 * `fetchEnvelopes` lists a mailbox's UIDs, then FETCHes their envelope-level fields
 * (UID, FLAGS, ENVELOPE, BODYSTRUCTURE, INTERNALDATE, RFC822.SIZE) in newest-first
 * pages. It is an async generator, so a slow consumer (the DB upsert of #79, the UI)
 * naturally throttles the fetch — the next page is not requested until the current one
 * is pulled. An optional `pageDelayMs` adds server-side politeness on top.
 *
 * Resume is by UID checkpoint: each page reports its lowest UID as `cursor`; passing it
 * back as `fromUid` on a later run continues strictly below it. Persisting that cursor
 * across restarts is the sync loop's job (#82) — this slice provides the mechanism, not
 * the storage, and does no parsing or DB writes (that is #79).
 *
 * Takes a structural `FetchClient` (which `ImapFlow` satisfies) so the logic unit-tests
 * against a fake client with no real IMAP. The mailbox is assumed already open (EXAMINE
 * via #77's `syncFolder`); the live connection is `openImap` (./connection).
 */
import type { FetchMessageObject, FetchQueryObject, SearchObject } from 'imapflow'

/**
 * The subset of an IMAP client this module drives; `ImapFlow` satisfies it.
 *
 * `fetch` mirrors ImapFlow's real width: a UID range is either an explicit list (#78's
 * pages) or a range string like `'1:*'` (#83's CONDSTORE flag sweep), and `changedSince`
 * asks the server for only the messages whose MODSEQ advanced past a checkpoint.
 */
export interface FetchClient {
  search(query: SearchObject, options: { uid: true }): Promise<number[] | false>
  fetch(
    range: number[] | string,
    query: FetchQueryObject,
    options: { uid: true; changedSince?: bigint }
  ): AsyncIterable<FetchMessageObject>
}

export interface EnvelopePage {
  /** UIDs requested for this page, newest-first. */
  uids: number[]
  /** Fetched messages — may be shorter than `uids` if a UID vanished before FETCH. */
  messages: FetchMessageObject[]
  /** Lowest UID in this page: the resume checkpoint for the next run. */
  cursor: number
}

export interface FetchEnvelopesOptions {
  /** Resume floor: only fetch UIDs strictly below this (a prior page's `cursor`). */
  fromUid?: number
  /** Messages per page. Default 500. */
  pageSize?: number
  /** Delay between pages to throttle the server/UI. Default 0 (rely on pull backpressure). */
  pageDelayMs?: number
  /** Injected for tests; defaults to a `setTimeout` sleep. */
  sleep?: (ms: number) => Promise<void>
}

const DEFAULT_PAGE_SIZE = 500

/**
 * Envelope-level fields only — message bodies are fetched lazily later (#80).
 *
 * `headers` adds the fields the parsed ENVELOPE omits: imapflow maps the list to one
 * `BODY.PEEK[HEADER.FIELDS (…)]` — a PEEK, so reading them during sync does not set `\Seen` —
 * and returns the block as `msg.headers`. `storeEnvelopes` parses `references` into
 * `reference_ids`, giving threading (#81) the full reply graph instead of In-Reply-To alone,
 * and `list-id` / `list-unsubscribe` into `list_id`, which is what makes a message a newsletter
 * for the Newsletters lane (migration 017). Adding a field here is free: it rides the FETCH the
 * sync already issues, and `incremental.ts` reuses this same constant.
 */
export const ENVELOPE_FIELDS: FetchQueryObject = {
  uid: true,
  flags: true,
  envelope: true,
  bodyStructure: true,
  internalDate: true,
  size: true,
  // #35: X-GM-LABELS — imapflow returns them as `msg.labels` (a Set) only when the server
  // advertises X-GM-EXT-1 (Gmail); undefined everywhere else, so this is a no-op off Gmail.
  labels: true,
  headers: ['references', 'list-id', 'list-unsubscribe']
}

/**
 * Yield a mailbox's envelopes in newest-first pages of `pageSize`. One `UID SEARCH ALL`
 * establishes the UID set; each page is one `UID FETCH` of a descending UID slice.
 */
export async function* fetchEnvelopes(
  client: FetchClient,
  opts: FetchEnvelopesOptions = {}
): AsyncGenerator<EnvelopePage> {
  // Guard against 0/negative: `i += pageSize` would otherwise spin forever.
  const pageSize = Math.max(1, opts.pageSize ?? DEFAULT_PAGE_SIZE)
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

  // ponytail: re-SEARCH per (re)start re-lists every UID. Fine for one-shot initial
  // sync; picking up only *changed* UIDs cheaply is CONDSTORE/QRESYNC territory (#27).
  const all = await client.search({ all: true }, { uid: true })
  if (!all) return // SEARCH failed — nothing to page (an empty mailbox returns []).

  // Newest UIDs first; drop anything already covered by a prior checkpoint.
  const uids = all.filter((uid) => opts.fromUid == null || uid < opts.fromUid).sort((a, b) => b - a)

  for (let i = 0; i < uids.length; i += pageSize) {
    if (i > 0 && opts.pageDelayMs) await sleep(opts.pageDelayMs)

    const pageUids = uids.slice(i, i + pageSize)
    const messages: FetchMessageObject[] = []
    for await (const msg of client.fetch(pageUids, ENVELOPE_FIELDS, { uid: true })) {
      messages.push(msg)
    }

    // Cursor from the requested UIDs (descending → last is lowest), not the returned
    // subset, so resume still advances past a UID that vanished before FETCH.
    yield { uids: pageUids, messages, cursor: pageUids[pageUids.length - 1] }
  }
}
