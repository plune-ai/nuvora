/**
 * The print-ready email document (#275) — the exact HTML the reading pane's sandboxed
 * iframe renders, built for the hidden print window. Lives in `src/shared` because both
 * sides use it: the renderer's `BodyFrame` (via reading.ts, which re-exports) and the
 * main process's print window. Pure string building — no electron/Node/DOM imports,
 * per the shared-layer rule.
 *
 * Security note: the print window renders the same untrusted HTML under the same inner
 * CSP (images allowed — printing is an explicit user act on an already-fetched body),
 * in a sandboxed window with no preload and no Node. No sanitizer is needed for the
 * same reason the iframe needs none: scripts/handlers/javascript: are inert.
 */

const AMP = /&/g
const LT = /</g
const GT = />/g
const QUOT = /"/g

/** Escape a plaintext string for safe interpolation into HTML. */
export function escapeHtml(text: string): string {
  return text.replace(AMP, '&amp;').replace(LT, '&lt;').replace(GT, '&gt;').replace(QUOT, '&quot;')
}

/** The inner CSP for a print document: images allowed, everything else denied. */
export function buildPrintCsp(): string {
  return [
    "default-src 'none'",
    'img-src data: https:',
    "style-src 'unsafe-inline'",
    'font-src data:',
    "form-action 'none'"
  ].join('; ')
}

/** Baseline print styles: same reading defaults, minus screen-only affordances. */
const PRINT_STYLE = [
  'body{margin:24px;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#111;word-break:break-word;overflow-wrap:anywhere}',
  'img{max-width:100%;height:auto}',
  'table{max-width:100%}',
  'a{color:#111}',
  '.nv-plain{white-space:pre-wrap;font:inherit;margin:0}',
  '@page{margin:16mm}'
].join('')

/**
 * Build the full HTML document a print window renders. Prefers the HTML body; falls
 * back to the plaintext body wrapped in an escaped `<pre>` (the only place email
 * content is escaped). The CSP `<meta>` and reset `<style>` lead the document.
 */
export function buildPrintDocument(opts: { html: string | null; text: string | null }): string {
  const body =
    opts.html && opts.html.trim()
      ? opts.html
      : `<pre class="nv-plain">${escapeHtml(opts.text ?? '')}</pre>`
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${buildPrintCsp()}">` +
    `<style>${PRINT_STYLE}</style></head><body>${body}</body></html>`
  )
}
