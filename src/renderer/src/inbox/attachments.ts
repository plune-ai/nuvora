import type { AttachmentSearchFilters } from '@shared/ipc'
import { dayEndMs, dayStartMs } from './search'
import type { IconName } from './icons'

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

// PDF and plain text share the one document glyph the icon set has — the row carries the
// filename, which is what actually tells a .pdf from a .txt. Every other category is distinct.
const CATEGORY_ICON: Record<AttachmentCategory, IconName> = {
  image: 'image',
  pdf: 'file',
  text: 'file',
  audio: 'music',
  video: 'film',
  archive: 'package',
  other: 'paperclip'
}

/** The icon name for an attachment row, chosen by MIME category. */
export function attachmentIcon(mimeType: string | null): IconName {
  return CATEGORY_ICON[mimeCategory(mimeType)]
}

/** Display name for an attachment; unnamed parts shouldn't reach the list, but guard anyway. */
export function attachmentName(filename: string | null): string {
  return filename?.trim() || '(unnamed attachment)'
}

/**
 * Is this attachment a calendar invitation (#50)? MIME `text/calendar` (with or
 * without a method parameter) or an .ics/.ical filename — senders disagree on
 * which they set, so both count. Drives the invite card in the reading pane.
 */
export function isCalendarInvite(mimeType: string | null, filename: string | null): boolean {
  const mime = (mimeType ?? '').split(';')[0].trim().toLowerCase()
  if (mime === 'text/calendar' || mime === 'application/ics') return true
  return /\.(ics|ical)$/i.test((filename ?? '').trim())
}

/** What can be previewed inline (#34). Only images and text render in-app under the app CSP
 *  (`img-src data:`, no `blob:`/`object-src`/`frame-src`) — everything else gets a metadata card. */
export type PreviewKind = 'image' | 'text' | 'none'

/**
 * Preview cap mirroring the main handler's `PREVIEW_MAX_BYTES` — the renderer skips even asking
 * for bytes above it (a data: URL that large is not worth embedding). `size` is the encoded
 * BODYSTRUCTURE octet count (#79); null = unknown, so we try and let main decide.
 */
export const PREVIEW_MAX_BYTES = 25 * 1024 * 1024

/**
 * Decide how an attachment previews from its MIME + size: images and text render inline (via the
 * `attachmentBytes` data: URL), everything else — PDF, audio, video, archives — is `'none'` and
 * shows a metadata card + download. Oversized parts are `'none'` too (skip the fetch entirely).
 * ponytail: PDF is `'none'` because the CSP blocks embedding it; inline PDF needs a CSP change.
 */
export function previewKind(mimeType: string | null, size: number | null): PreviewKind {
  if (size != null && size > PREVIEW_MAX_BYTES) return 'none'
  const category = mimeCategory(mimeType)
  if (category === 'image') return 'image'
  if (category === 'text') return 'text'
  return 'none'
}

/**
 * Decode the base64 payload of a `data:` URL to UTF-8 text (text-attachment preview, #34). Done by
 * hand (atob → bytes → TextDecoder) rather than `fetch(dataUrl)` because the app `connect-src 'self'`
 * would block fetching a data: URL. The seam always emits `;base64,`, so we split on the first comma.
 */
export function decodeTextDataUrl(dataUrl: string): string {
  const comma = dataUrl.indexOf(',')
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
  return new TextDecoder().decode(bytes)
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
