import type { AttachmentSearchFilters } from '@shared/ipc'
import { dayEndMs, dayStartMs } from './search'

/**
 * Pure helpers for the attachments search mode (#34.2). Like {@link ./search}, the decision
 * logic lives here (Vitest has no DOM), and the `.tsx` list is thin glue. The category also
 * seeds the later inline preview (#34.2c/d) — an image category renders a thumbnail, a pdf an
 * embed — so it lives here as one source of truth, not just an icon lookup.
 */

export type AttachmentCategory = 'image' | 'pdf' | 'text' | 'audio' | 'video' | 'archive' | 'other'

/** Bucket a MIME type into a coarse category (drives the row icon now, the preview later). */
export function mimeCategory(mimeType: string | null): AttachmentCategory {
  const m = (mimeType ?? '').toLowerCase()
  if (m.startsWith('image/')) return 'image'
  if (m === 'application/pdf') return 'pdf'
  if (m.startsWith('text/')) return 'text'
  if (m.startsWith('audio/')) return 'audio'
  if (m.startsWith('video/')) return 'video'
  if (/(zip|tar|gzip|compress|7z|rar)/.test(m)) return 'archive'
  return 'other'
}

const CATEGORY_ICON: Record<AttachmentCategory, string> = {
  image: '🖼️',
  pdf: '📄',
  text: '📝',
  audio: '🎵',
  video: '🎬',
  archive: '🗜️',
  other: '📎'
}

/** A glyph for the attachment row, chosen by MIME category (matches the app's emoji-glyph style). */
export function attachmentIcon(mimeType: string | null): string {
  return CATEGORY_ICON[mimeCategory(mimeType)]
}

/** Display name for an attachment; unnamed parts shouldn't reach the list, but guard anyway. */
export function attachmentName(filename: string | null): string {
  return filename?.trim() || '(unnamed attachment)'
}

/**
 * Human-readable byte size: `B` under 1 KiB, else `KB`/`MB` with one decimal below 10 and rounded
 * above. `null`/negative → '' (size is optional on an attachment row). Binary (1024) units, matching
 * how mail clients report sizes.
 */
export function formatSize(bytes: number | null): string {
  if (bytes == null || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
  const mb = kb / 1024
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`
}

/** The attachments filter form — account/folder/date, mirroring the mail search form minus its
 *  "has attachments" toggle (every row here already is one). Empty strings = "not set". */
export interface AttachmentSearchForm {
  accountId: string
  folderId: string
  from: string
  to: string
}

export const emptyAttachmentSearchForm: AttachmentSearchForm = {
  accountId: '',
  folderId: '',
  from: '',
  to: ''
}

/**
 * Map the form to the IPC filters: blank fields are omitted, and the date strings become an
 * inclusive local-day ms window (reusing the mail-search day bounds so both modes agree on
 * what "From 2026-07-01" means). Mirrors `./search` `buildFilters` minus `hasAttachments`.
 */
export function buildAttachmentFilters(form: AttachmentSearchForm): AttachmentSearchFilters {
  const filters: AttachmentSearchFilters = {}
  if (form.accountId !== '') filters.accountId = Number(form.accountId)
  if (form.folderId !== '') filters.folderId = Number(form.folderId)
  const from = dayStartMs(form.from)
  if (from != null) filters.dateFrom = from
  const to = dayEndMs(form.to)
  if (to != null) filters.dateTo = to
  return filters
}
