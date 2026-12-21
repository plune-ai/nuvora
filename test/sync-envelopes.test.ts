import { describe, expect, it } from 'vitest'

import type { FetchMessageObject } from 'imapflow'
import { fetchEnvelopes, type EnvelopePage, type FetchClient } from '../src/main/sync/envelopes'

// A fake IMAP client: `search` returns a fixed UID list (or a canned result), and
// `fetch` yields one message per requested UID — minus any in `vanished`, to model a
// UID that disappeared between SEARCH and FETCH. It records the fetch queries and the
// UID ranges it was asked for, so the requested fields and pagination are assertable.
// No real socket, imapflow or Electron — the module imports only imapflow *types*.
function fakeClient(
  uids: number[],
  opts: { vanished?: Set<number>; searchResult?: number[] | false } = {}
): FetchClient & { queries: unknown[]; ranges: Array<number[] | string> } {
  const queries: unknown[] = []
  const ranges: Array<number[] | string> = []
  return {
    queries,
    ranges,
    search: async () => opts.searchResult ?? uids,
    // fetchEnvelopes only ever passes an explicit UID list; the `string` arm exists so the
    // fake satisfies the widened FetchClient (a '1:*' range is #83's incremental path).
    async *fetch(range, query) {
      ranges.push(range)
      queries.push(query)
      for (const uid of typeof range === 'string' ? uids : range) {
        if (opts.vanished?.has(uid)) continue
        yield { seq: uid, uid, flags: new Set(['\\Seen']) } as FetchMessageObject
      }
    }
  }
}

async function drain(gen: AsyncGenerator<EnvelopePage>): Promise<EnvelopePage[]> {
  const pages: EnvelopePage[] = []
  for await (const page of gen) pages.push(page)
  return pages
}

describe('fetchEnvelopes', () => {
  it('pages newest-first in pageSize chunks, with a cursor per page', async () => {
    const client = fakeClient([1, 2, 3, 4, 5, 6, 7])
    const pages = await drain(fetchEnvelopes(client, { pageSize: 3 }))

    expect(pages.map((p) => p.uids)).toEqual([[7, 6, 5], [4, 3, 2], [1]])
    // cursor = lowest UID in the page (the resume floor for the next run).
    expect(pages.map((p) => p.cursor)).toEqual([5, 2, 1])
  })

  it('requests UID/FLAGS/ENVELOPE/BODYSTRUCTURE/INTERNALDATE/SIZE + labels + headers', async () => {
    const client = fakeClient([1, 2])
    await drain(fetchEnvelopes(client, { pageSize: 10 }))

    expect(client.queries[0]).toEqual({
      uid: true,
      flags: true,
      envelope: true,
      bodyStructure: true,
      internalDate: true,
      size: true,
      labels: true, // #35: X-GM-LABELS (Gmail only; ignored by non-Gmail servers)
      // #143: References, which the parsed ENVELOPE omits; List-Id / List-Unsubscribe, which
      // make a message a newsletter (migration 017). One BODY.PEEK, so no \Seen side effect.
      headers: ['references', 'list-id', 'list-unsubscribe']
    })
  })

  it('resumes strictly below a checkpoint (fromUid)', async () => {
    const client = fakeClient([1, 2, 3, 4, 5])
    const pages = await drain(fetchEnvelopes(client, { pageSize: 2, fromUid: 3 }))

    // fromUid=3 was already fetched last run → only 2 and 1 remain, newest-first.
    expect(pages.flatMap((p) => p.uids)).toEqual([2, 1])
  })

  it('yields nothing for an empty mailbox', async () => {
    expect(await drain(fetchEnvelopes(fakeClient([])))).toEqual([])
  })

  it('yields nothing when SEARCH returns false', async () => {
    const client = fakeClient([1, 2], { searchResult: false })
    expect(await drain(fetchEnvelopes(client))).toEqual([])
  })

  it('throttles between pages via the injected sleep', async () => {
    const sleeps: number[] = []
    const client = fakeClient([1, 2, 3, 4, 5])
    await drain(
      fetchEnvelopes(client, {
        pageSize: 2,
        pageDelayMs: 10,
        sleep: async (ms) => void sleeps.push(ms)
      })
    )

    // 3 pages → 2 inter-page delays (never before the first page).
    expect(sleeps).toEqual([10, 10])
  })

  it('tolerates a UID that vanished between SEARCH and FETCH', async () => {
    const client = fakeClient([1, 2, 3], { vanished: new Set([2]) })
    const pages = await drain(fetchEnvelopes(client, { pageSize: 10 }))

    expect(pages[0].uids).toEqual([3, 2, 1]) // all three requested
    expect(pages[0].messages.map((m) => m.uid)).toEqual([3, 1]) // two came back
    expect(pages[0].cursor).toBe(1) // cursor from requested UIDs, not the returned subset
  })

  it('stitches two runs at a checkpoint with no gap or overlap', async () => {
    const client = fakeClient([1, 2, 3, 4, 5])

    // First run: consume only the first page, then stop as if interrupted; keep its cursor.
    let checkpoint = 0
    const firstUids: number[] = []
    for await (const page of fetchEnvelopes(client, { pageSize: 2 })) {
      firstUids.push(...page.uids)
      checkpoint = page.cursor
      break
    }

    // Resume from the checkpoint and drain the remainder.
    const rest = await drain(fetchEnvelopes(client, { pageSize: 2, fromUid: checkpoint }))
    const seen = [...firstUids, ...rest.flatMap((p) => p.uids)]

    expect([...seen].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]) // every UID exactly once
    expect(new Set(seen).size).toBe(seen.length) // no overlap between the two runs
  })
})
