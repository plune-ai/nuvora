import { describe, expect, it } from 'vitest'
import {
  buildFilters,
  dayEndMs,
  dayStartMs,
  emptySearchForm,
  splitHighlight,
  type SearchForm
} from '../src/renderer/src/inbox/search'

// Pure renderer-side search helpers (#33 slice 33.2). The search box / filter bar in
// InboxApp are untested glue (no DOM under Vitest); the highlight parser and the form→filters
// mapping are the parts with a decision in them, so they're tested here.

describe('splitHighlight', () => {
  it('splits an excerpt into plain and matched runs', () => {
    expect(splitHighlight('due <mark>invoice</mark> soon')).toEqual([
      { text: 'due ', hit: false },
      { text: 'invoice', hit: true },
      { text: ' soon', hit: false }
    ])
  })

  it('handles a hit at the start and multiple hits', () => {
    expect(splitHighlight('<mark>a</mark> b <mark>c</mark>')).toEqual([
      { text: 'a', hit: true },
      { text: ' b ', hit: false },
      { text: 'c', hit: true }
    ])
  })

  it('returns a single plain run when there is no match markup', () => {
    expect(splitHighlight('plain text')).toEqual([{ text: 'plain text', hit: false }])
  })

  it('keeps HTML in the surrounding text literal (no unescaping) — the XSS guard', () => {
    // FTS5 does NOT escape the message text around the marks, so splitHighlight must hand the raw
    // string back as plain text for React to escape — never treat the <img> as markup.
    const segs = splitHighlight('<img onerror=alert(1)> <mark>hit</mark>')
    expect(segs[0]).toEqual({ text: '<img onerror=alert(1)> ', hit: false })
    expect(segs[1]).toEqual({ text: 'hit', hit: true })
  })
})

describe('dayStartMs / dayEndMs', () => {
  it('parses a YMD to local start and inclusive end of day', () => {
    expect(dayStartMs('2026-07-06')).toBe(new Date(2026, 6, 6, 0, 0, 0, 0).getTime())
    expect(dayEndMs('2026-07-06')).toBe(new Date(2026, 6, 6, 23, 59, 59, 999).getTime())
  })

  it('returns null for blank or malformed input', () => {
    expect(dayStartMs('')).toBeNull()
    expect(dayEndMs('nope')).toBeNull()
    expect(dayStartMs('2026-7-6')).toBeNull() // must be zero-padded YYYY-MM-DD
  })
})

describe('buildFilters', () => {
  it('omits every field for the empty form (no constraint)', () => {
    expect(buildFilters(emptySearchForm)).toEqual({})
  })

  it('maps account/folder to numeric ids', () => {
    const form: SearchForm = { ...emptySearchForm, accountId: '3', folderId: '12' }
    expect(buildFilters(form)).toEqual({ accountId: 3, folderId: 12 })
  })

  it('maps the date range to an inclusive local-day ms window', () => {
    const form: SearchForm = { ...emptySearchForm, from: '2026-07-01', to: '2026-07-06' }
    expect(buildFilters(form)).toEqual({
      dateFrom: new Date(2026, 6, 1, 0, 0, 0, 0).getTime(),
      dateTo: new Date(2026, 6, 6, 23, 59, 59, 999).getTime()
    })
  })

  it('includes hasAttachments only when ticked', () => {
    expect(buildFilters({ ...emptySearchForm, hasAttachments: true })).toEqual({
      hasAttachments: true
    })
    expect(buildFilters({ ...emptySearchForm, hasAttachments: false })).toEqual({})
  })
})
