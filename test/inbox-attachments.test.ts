import { describe, expect, it } from 'vitest'

import {
  attachmentIcon,
  attachmentName,
  buildAttachmentFilters,
  decodeTextDataUrl,
  emptyAttachmentSearchForm,
  mimeCategory,
  previewKind,
  PREVIEW_MAX_BYTES,
  type AttachmentSearchForm
} from '../src/renderer/src/inbox/attachments'

// Pure helpers for the attachments search mode (#34.2). The .tsx list/preview is untested glue (no
// DOM under Vitest); every decision — MIME bucketing, preview kind, text decode, form → IPC filters
// — is here. Size formatting reuses reading.ts `formatBytes` (covered by reading.test.ts).

describe('mimeCategory', () => {
  it('buckets the common types', () => {
    expect(mimeCategory('image/png')).toBe('image')
    expect(mimeCategory('image/jpeg')).toBe('image')
    expect(mimeCategory('application/pdf')).toBe('pdf')
    expect(mimeCategory('text/plain')).toBe('text')
    expect(mimeCategory('audio/mpeg')).toBe('audio')
    expect(mimeCategory('video/mp4')).toBe('video')
  })

  it('detects archives by keyword across vendor MIME strings', () => {
    expect(mimeCategory('application/zip')).toBe('archive')
    expect(mimeCategory('application/x-7z-compressed')).toBe('archive')
    expect(mimeCategory('application/vnd.rar')).toBe('archive')
    expect(mimeCategory('application/gzip')).toBe('archive')
  })

  it('falls back to other for unknown or null MIME', () => {
    expect(mimeCategory('application/octet-stream')).toBe('other')
    expect(mimeCategory(null)).toBe('other')
    expect(mimeCategory('')).toBe('other')
  })

  it('is case-insensitive', () => {
    expect(mimeCategory('IMAGE/PNG')).toBe('image')
    expect(mimeCategory('Application/PDF')).toBe('pdf')
  })
})

describe('attachmentIcon', () => {
  it('gives each category its own glyph, and unknowns the paperclip', () => {
    // PDF and text deliberately share the document glyph; nothing else may collide, because a
    // shared glyph is exactly how the row stops telling an image from a zip.
    const distinct = ['image/png', 'application/pdf', 'audio/mpeg', 'video/mp4', 'application/zip']
    const glyphs = distinct.map((m) => attachmentIcon(m))
    expect(new Set(glyphs).size).toBe(distinct.length)
    expect(attachmentIcon('text/plain')).toBe(attachmentIcon('application/pdf'))
    expect(attachmentIcon('application/octet-stream')).toBe('paperclip')
    expect(attachmentIcon(null)).toBe('paperclip')
  })
})

describe('attachmentName', () => {
  it('returns the trimmed filename, else a placeholder', () => {
    expect(attachmentName('report.pdf')).toBe('report.pdf')
    expect(attachmentName('  spaced.txt  ')).toBe('spaced.txt')
    expect(attachmentName(null)).toBe('(unnamed attachment)')
    expect(attachmentName('   ')).toBe('(unnamed attachment)')
  })
})

describe('previewKind', () => {
  it('previews images and text inline, nothing else', () => {
    expect(previewKind('image/png', 1000)).toBe('image')
    expect(previewKind('image/gif', null)).toBe('image')
    expect(previewKind('text/plain', 1000)).toBe('text')
    expect(previewKind('text/csv', null)).toBe('text')
    // PDF is 'none' — the app CSP blocks embedding it (object-src/frame-src 'none').
    expect(previewKind('application/pdf', 1000)).toBe('none')
    expect(previewKind('audio/mpeg', 1000)).toBe('none')
    expect(previewKind('video/mp4', 1000)).toBe('none')
    expect(previewKind('application/zip', 1000)).toBe('none')
    expect(previewKind(null, 1000)).toBe('none')
  })

  it('refuses to preview a part larger than the cap, even an image', () => {
    expect(previewKind('image/png', PREVIEW_MAX_BYTES + 1)).toBe('none')
    expect(previewKind('text/plain', PREVIEW_MAX_BYTES + 1)).toBe('none')
    // Exactly at the cap still previews; unknown size (null) is attempted (main enforces the cap).
    expect(previewKind('image/png', PREVIEW_MAX_BYTES)).toBe('image')
  })
})

describe('decodeTextDataUrl', () => {
  it('decodes a base64 data: URL payload back to UTF-8 text', () => {
    const text = 'héllo, світ 🌍'
    const base64 = Buffer.from(text, 'utf-8').toString('base64')
    expect(decodeTextDataUrl(`data:text/plain;base64,${base64}`)).toBe(text)
  })

  it('handles an empty payload', () => {
    expect(decodeTextDataUrl('data:text/plain;base64,')).toBe('')
  })
})

describe('buildAttachmentFilters', () => {
  it('omits every blank field', () => {
    expect(buildAttachmentFilters(emptyAttachmentSearchForm)).toEqual({})
  })

  it('maps set fields, coercing ids and dates to an inclusive local-day window', () => {
    const form: AttachmentSearchForm = {
      accountId: '3',
      folderId: '7',
      from: '2026-07-01',
      to: '2026-07-01'
    }
    const filters = buildAttachmentFilters(form)
    expect(filters.accountId).toBe(3)
    expect(filters.folderId).toBe(7)
    // Same local-day bounds as mail search: start-of-day ≤ end-of-day, both on the given date.
    expect(filters.dateFrom).toBe(new Date(2026, 6, 1, 0, 0, 0, 0).getTime())
    expect(filters.dateTo).toBe(new Date(2026, 6, 1, 23, 59, 59, 999).getTime())
    expect(filters.dateFrom! < filters.dateTo!).toBe(true)
  })

  it('has no hasAttachments field (every row already is one)', () => {
    const filters = buildAttachmentFilters({ ...emptyAttachmentSearchForm, accountId: '1' })
    expect('hasAttachments' in filters).toBe(false)
  })
})
