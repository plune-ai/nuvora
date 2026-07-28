import { describe, expect, it } from 'vitest'

import {
  DRIVE_MAX_BYTES,
  downloadFile,
  downloadPlan,
  isAttachable,
  isGoogleDoc,
  listFiles,
  parseFiles,
  type DriveFile
} from '../src/main/google/drive'

// Drive reads (#45). The part that would silently break without a test is the Google-native
// document path: those files have no bytes, so `alt=media` fails on them and they must be exported.

const file = (over: Partial<DriveFile> = {}): DriveFile => ({
  id: 'f1',
  name: 'Report',
  mimeType: 'application/pdf',
  size: 1024,
  modifiedAt: null,
  isGoogleDoc: false,
  ...over
})

describe('isGoogleDoc / isAttachable', () => {
  it('recognises Google-native types', () => {
    expect(isGoogleDoc('application/vnd.google-apps.document')).toBe(true)
    expect(isGoogleDoc('application/pdf')).toBe(false)
  })

  it('allows attaching a native doc only when there is a format to export it to', () => {
    const doc = (mimeType: string): DriveFile => file({ mimeType, isGoogleDoc: true, size: null })

    expect(isAttachable(doc('application/vnd.google-apps.document'))).toBe(true)
    expect(isAttachable(doc('application/vnd.google-apps.spreadsheet'))).toBe(true)
    // A Form has no file behind it at all.
    expect(isAttachable(doc('application/vnd.google-apps.form'))).toBe(false)
  })

  it('always allows an ordinary file', () => {
    expect(isAttachable(file())).toBe(true)
  })
})

describe('downloadPlan', () => {
  it('downloads an ordinary file as-is', () => {
    const plan = downloadPlan({ id: 'f1', name: 'Report.pdf', mimeType: 'application/pdf' })
    expect(plan.url).toContain('alt=media')
    expect(plan.url).not.toContain('/export')
    expect(plan.filename).toBe('Report.pdf')
  })

  it('exports a Google Doc to PDF and gives the file an extension', () => {
    // Drive names a native doc without one, so the saved file would otherwise be a mystery.
    const plan = downloadPlan({
      id: 'f1',
      name: 'Quarterly review',
      mimeType: 'application/vnd.google-apps.document'
    })
    expect(plan.url).toContain('/export')
    expect(plan.url).toContain('application%2Fpdf')
    expect(plan.filename).toBe('Quarterly review.pdf')
  })

  it('exports a Sheet to xlsx', () => {
    const plan = downloadPlan({
      id: 'f1',
      name: 'Budget',
      mimeType: 'application/vnd.google-apps.spreadsheet'
    })
    expect(plan.filename).toBe('Budget.xlsx')
  })

  it("doesn't double an extension the name already has", () => {
    const plan = downloadPlan({
      id: 'f1',
      name: 'Notes.pdf',
      mimeType: 'application/vnd.google-apps.document'
    })
    expect(plan.filename).toBe('Notes.pdf')
  })

  it('escapes an id into the URL', () => {
    expect(downloadPlan({ id: 'a/b', name: 'x', mimeType: 'text/plain' }).url).toContain('a%2Fb')
  })
})

describe('parseFiles', () => {
  it('maps a listing, reading the string size Drive returns', () => {
    const files = parseFiles({
      files: [
        {
          id: 'f1',
          name: 'Report.pdf',
          mimeType: 'application/pdf',
          size: '2048',
          modifiedTime: '2026-08-03T09:00:00Z'
        }
      ]
    })

    expect(files[0]).toEqual({
      id: 'f1',
      name: 'Report.pdf',
      mimeType: 'application/pdf',
      size: 2048,
      modifiedAt: Date.parse('2026-08-03T09:00:00Z'),
      isGoogleDoc: false
    })
  })

  it('leaves size null for a native doc, which has none until exported', () => {
    const files = parseFiles({
      files: [{ id: 'f1', name: 'Doc', mimeType: 'application/vnd.google-apps.document' }]
    })
    expect(files[0]).toMatchObject({ size: null, isGoogleDoc: true })
  })

  it('drops entries with no id or name', () => {
    const files = parseFiles({
      files: [{ name: 'nameless' }, { id: 'f2', name: '  ' }, { id: 'f3', name: 'ok' }]
    })
    expect(files.map((f) => f.id)).toEqual(['f3'])
  })

  it('survives a payload that is not a listing', () => {
    expect(parseFiles({})).toEqual([])
    expect(parseFiles({ files: 'nope' })).toEqual([])
    expect(parseFiles(null)).toEqual([])
  })
})

describe('listFiles', () => {
  const ok = (body: unknown): Response =>
    ({ ok: true, status: 200, json: async () => body }) as Response

  it('excludes trashed files and orders by recency', async () => {
    let url = ''
    await listFiles({ accessToken: 'tok' }, (async (u: string) => {
      url = u
      return ok({ files: [] })
    }) as never)

    const q = new URL(url).searchParams.get('q')
    expect(q).toContain('trashed = false')
    expect(new URL(url).searchParams.get('orderBy')).toBe('modifiedTime desc')
  })

  it('escapes an apostrophe in the search term', async () => {
    // An unescaped one would terminate the query string Drive parses and change what it means.
    let url = ''
    await listFiles({ accessToken: 'tok', query: "Bob's plan" }, (async (u: string) => {
      url = u
      return ok({ files: [] })
    }) as never)

    expect(new URL(url).searchParams.get('q')).toContain("Bob\\'s plan")
  })

  it('throws with the status on failure', async () => {
    await expect(
      listFiles({ accessToken: 'tok' }, (async () => ({ ok: false, status: 401 })) as never)
    ).rejects.toThrow('401')
  })
})

describe('downloadFile', () => {
  const bytes = (n: number): Response =>
    ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(n) }) as Response

  it('returns the bytes and the planned filename', async () => {
    const result = await downloadFile(
      {
        accessToken: 'tok',
        file: { id: 'f1', name: 'Doc', mimeType: 'application/vnd.google-apps.document' }
      },
      (async () => bytes(10)) as never
    )

    expect(result.filename).toBe('Doc.pdf')
    expect(result.bytes.byteLength).toBe(10)
  })

  it('refuses a file too large to attach', async () => {
    await expect(
      downloadFile(
        { accessToken: 'tok', file: { id: 'f1', name: 'Huge.zip', mimeType: 'application/zip' } },
        (async () => bytes(DRIVE_MAX_BYTES + 1)) as never
      )
    ).rejects.toThrow(/too large/i)
  })

  it('throws with the status when the download fails', async () => {
    await expect(
      downloadFile(
        { accessToken: 'tok', file: { id: 'f1', name: 'x', mimeType: 'text/plain' } },
        (async () => ({ ok: false, status: 404 })) as never
      )
    ).rejects.toThrow('404')
  })
})
