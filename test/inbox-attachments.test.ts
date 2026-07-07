import { describe, expect, it } from 'vitest'

import {
  attachmentIcon,
  attachmentName,
  buildAttachmentFilters,
  emptyAttachmentSearchForm,
  formatSize,
  mimeCategory,
  type AttachmentSearchForm
} from '../src/renderer/src/inbox/attachments'

// Pure helpers for the attachments search mode (#34.2). The .tsx list is untested glue (no DOM
// under Vitest); every decision — MIME bucketing, size formatting, form → IPC filters — is here.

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
  it('gives each category a distinct glyph and unknowns the paperclip', () => {
    expect(attachmentIcon('image/png')).not.toBe(attachmentIcon('application/pdf'))
    expect(attachmentIcon('application/octet-stream')).toBe('📎')
    expect(attachmentIcon(null)).toBe('📎')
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

describe('formatSize', () => {
  it('formats bytes / KB / MB with sane rounding', () => {
    expect(formatSize(0)).toBe('0 B')
    expect(formatSize(512)).toBe('512 B')
    expect(formatSize(1024)).toBe('1.0 KB')
    expect(formatSize(1536)).toBe('1.5 KB')
    expect(formatSize(1024 * 20)).toBe('20 KB') // ≥10 KB rounds to whole
    expect(formatSize(1024 * 1024)).toBe('1.0 MB')
    expect(formatSize(1024 * 1024 * 3.5)).toBe('3.5 MB')
    expect(formatSize(1024 * 1024 * 42)).toBe('42 MB')
  })

  it('returns empty string for null or negative', () => {
    expect(formatSize(null)).toBe('')
    expect(formatSize(-1)).toBe('')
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
