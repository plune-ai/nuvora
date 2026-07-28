/**
 * Google Drive reads (#45): listing files and pulling one down so it can be attached.
 *
 * Attaching needs no change to the send path — a message attachment is already "a file on disk"
 * (`PickedAttachment.path`), so a Drive file is downloaded to a temp directory and handed over in
 * exactly that shape.
 */

/** A Drive file, reduced to what a picker row shows. */
export interface DriveFile {
  id: string
  name: string
  mimeType: string
  /** Bytes, or null — a Google-native document has no size until it's exported. */
  size: number | null
  modifiedAt: number | null
  /**
   * True for Docs/Sheets/Slides and friends. These have **no bytes to download**: `alt=media`
   * fails on them, and they must be exported to a real format instead.
   */
  isGoogleDoc: boolean
}

const DRIVE_FILES_ENDPOINT = 'https://www.googleapis.com/drive/v3/files'
const REQUEST_TIMEOUT_MS = 20_000
/** Download cap. A mail attachment has to survive SMTP limits anyway, which are far below this. */
export const DRIVE_MAX_BYTES = 25 * 1024 * 1024

/**
 * The export format each Google-native type is attached as. Documents become PDFs rather than
 * .docx: a PDF is what the recipient can definitely open, and the point of attaching is that they
 * can read it without a Google account.
 */
const EXPORT_TYPES: Record<string, { mimeType: string; extension: string }> = {
  'application/vnd.google-apps.document': { mimeType: 'application/pdf', extension: '.pdf' },
  'application/vnd.google-apps.presentation': { mimeType: 'application/pdf', extension: '.pdf' },
  'application/vnd.google-apps.spreadsheet': {
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    extension: '.xlsx'
  },
  'application/vnd.google-apps.drawing': { mimeType: 'image/png', extension: '.png' }
}

/** Is this a Google-native document (no bytes of its own)? */
export function isGoogleDoc(mimeType: string): boolean {
  return mimeType.startsWith('application/vnd.google-apps.')
}

/** How a file should be fetched: exported to another format, or downloaded as-is. */
export function downloadPlan(file: Pick<DriveFile, 'id' | 'name' | 'mimeType'>): {
  url: string
  filename: string
} {
  const exportAs = EXPORT_TYPES[file.mimeType]
  if (exportAs) {
    const query = new URLSearchParams({ mimeType: exportAs.mimeType })
    return {
      url: `${DRIVE_FILES_ENDPOINT}/${encodeURIComponent(file.id)}/export?${query.toString()}`,
      // Drive names a native doc without an extension; add the one it's being exported to, or the
      // saved file has no hint of what it is.
      filename: file.name.endsWith(exportAs.extension)
        ? file.name
        : `${file.name}${exportAs.extension}`
    }
  }
  // A Google-native type with no export mapping (a Form, say) has nothing to download at all —
  // `listFiles` marks those, and the caller refuses before reaching here.
  return {
    url: `${DRIVE_FILES_ENDPOINT}/${encodeURIComponent(file.id)}?alt=media`,
    filename: file.name
  }
}

/** Can this file be attached at all? */
export function isAttachable(file: DriveFile): boolean {
  return !file.isGoogleDoc || file.mimeType in EXPORT_TYPES
}

/** Map an API response to files, dropping anything unusable. */
export function parseFiles(payload: unknown): DriveFile[] {
  const items = (payload as { files?: unknown })?.files
  if (!Array.isArray(items)) return []

  const files: DriveFile[] = []
  for (const raw of items as Record<string, unknown>[]) {
    const id = typeof raw?.id === 'string' ? raw.id : null
    const name = typeof raw?.name === 'string' ? raw.name.trim() : ''
    if (!id || !name) continue
    const mimeType = typeof raw.mimeType === 'string' ? raw.mimeType : 'application/octet-stream'
    const modified = typeof raw.modifiedTime === 'string' ? Date.parse(raw.modifiedTime) : NaN
    files.push({
      id,
      name,
      mimeType,
      // Drive returns `size` as a string, and omits it entirely for native docs.
      size: typeof raw.size === 'string' && raw.size !== '' ? Number(raw.size) : null,
      modifiedAt: Number.isFinite(modified) ? modified : null,
      isGoogleDoc: isGoogleDoc(mimeType)
    })
  }
  return files
}

/**
 * List files, most recently modified first. `query` narrows by name; a blank one lists everything
 * recent, which is the useful default when the picker opens.
 *
 * Trashed files are excluded — offering to attach something the user deleted is never what they
 * meant. The name filter is escaped: a stray apostrophe would otherwise terminate the query string
 * Drive parses and change what it means.
 */
export async function listFiles(
  params: { accessToken: string; query?: string; maxResults?: number },
  fetchImpl: typeof fetch = fetch
): Promise<DriveFile[]> {
  const clauses = ['trashed = false']
  const needle = params.query?.trim()
  if (needle) clauses.push(`name contains '${needle.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`)

  const search = new URLSearchParams({
    q: clauses.join(' and '),
    orderBy: 'modifiedTime desc',
    pageSize: String(params.maxResults ?? 25),
    fields: 'files(id,name,mimeType,size,modifiedTime)'
  })

  const res = await fetchImpl(`${DRIVE_FILES_ENDPOINT}?${search.toString()}`, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!res.ok) throw new Error(`Drive request failed (${res.status})`)
  return parseFiles(await res.json())
}

/** Fetch a file's bytes, exporting it first when it's a Google-native document. */
export async function downloadFile(
  params: { accessToken: string; file: Pick<DriveFile, 'id' | 'name' | 'mimeType'> },
  fetchImpl: typeof fetch = fetch
): Promise<{ filename: string; bytes: Uint8Array }> {
  const plan = downloadPlan(params.file)
  const res = await fetchImpl(plan.url, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!res.ok) throw new Error(`Drive download failed (${res.status})`)

  const buffer = await res.arrayBuffer()
  if (buffer.byteLength > DRIVE_MAX_BYTES) {
    throw new Error('That file is too large to attach.')
  }
  return { filename: plan.filename, bytes: new Uint8Array(buffer) }
}
