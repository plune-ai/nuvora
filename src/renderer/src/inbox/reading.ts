/**
 * Pure helpers for the reading pane (#29).
 *
 * Everything with a decision — the sandboxed email document, its Content-Security-Policy, the
 * remote-image heuristic, attachment size formatting — lives here so it unit-tests directly
 * (Vitest has no DOM); the React components (`ThreadView`, `BodyFrame`) are thin glue.
 *
 * Security model (see also src/main/security/csp.ts): untrusted email HTML is NEVER injected into
 * the app DOM. It renders inside an `<iframe sandbox="" srcdoc>` — an opaque origin with scripts,
 * forms and navigation all disabled by the sandbox attribute — under the strict per-document CSP
 * {@link buildInnerCsp} builds. Remote images are blocked by that CSP until the user opts in; no
 * HTML sanitizer is needed because the sandbox already neutralizes scripts/handlers/`javascript:`.
 */

const AMP = /&/g
const LT = /</g
const GT = />/g
const QUOT = /"/g

/** Escape a plaintext string for safe interpolation into HTML (the text-only body fallback). */
export function escapeHtml(text: string): string {
  return text.replace(AMP, '&amp;').replace(LT, '&lt;').replace(GT, '&gt;').replace(QUOT, '&quot;')
}

/**
 * The Content-Security-Policy for the email iframe, set as a `<meta>` inside the srcdoc.
 *
 * `default-src 'none'` denies scripts, connects, frames, objects and media outright; only images
 * (data: inline always; https: added on opt-in), inline styles (emails lean on them heavily) and
 * data: fonts are allowed, plus an explicit `form-action 'none'`. Because a srcdoc document's
 * effective policy is the *intersection* of this and the inherited app policy, remote images also
 * require the app CSP to permit https: (it does, for exactly this) — so `data:` here is a hard
 * block regardless, and widening to `https:` is what lets the "show images" opt-in take effect.
 */
export function buildInnerCsp(allowRemoteImages: boolean): string {
  const img = allowRemoteImages ? 'data: https:' : 'data:'
  return [
    "default-src 'none'",
    `img-src ${img}`,
    "style-src 'unsafe-inline'",
    'font-src data:',
    "form-action 'none'"
  ].join('; ')
}

/** Baseline styles for the email frame: readable defaults + contain images and plaintext to width. */
const FRAME_STYLE = [
  'html{color-scheme:light}',
  'body{margin:0;padding:12px 16px;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#2b2f36;background:#fff;word-break:break-word;overflow-wrap:anywhere}',
  'img{max-width:100%;height:auto}',
  'table{max-width:100%}',
  'a{color:#4c8dff}',
  '.nv-plain{white-space:pre-wrap;font:inherit;margin:0}'
].join('')

/**
 * Build the full HTML document rendered inside the email iframe's `srcdoc`.
 *
 * Prefers the HTML body; falls back to the plaintext body wrapped in an escaped `<pre>` (the
 * ONLY place email content is escaped — HTML bodies render as-is inside the sandbox). The `<meta>`
 * CSP and the reset `<style>` lead the document so the untrusted body can't shadow them.
 */
export function buildEmailDocument(opts: {
  html: string | null
  text: string | null
  allowRemoteImages: boolean
}): string {
  const body =
    opts.html && opts.html.trim()
      ? opts.html
      : `<pre class="nv-plain">${escapeHtml(opts.text ?? '')}</pre>`
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${buildInnerCsp(opts.allowRemoteImages)}">` +
    `<style>${FRAME_STYLE}</style></head><body>${body}</body></html>`
  )
}

const REMOTE_ATTR = /(?:src|srcset|background)\s*=\s*["']?\s*https?:\/\//i
const REMOTE_CSS_URL = /url\(\s*["']?\s*https?:\/\//i

/**
 * Whether an HTML body references any remote (http/https) image — drives the "images blocked, show
 * them" banner, nothing security-relevant (the CSP is the real gate). ponytail: a regex heuristic,
 * not a parser; a miss just hides the banner (images stay blocked either way), never loads anything.
 */
export function hasRemoteImages(html: string | null): boolean {
  if (!html) return false
  return REMOTE_ATTR.test(html) || REMOTE_CSS_URL.test(html)
}

const SIZE_UNITS = ['KB', 'MB', 'GB', 'TB'] as const

/** Human attachment size: `820 B`, `4.2 KB`, `13 MB`. Empty string for a null/negative size. */
export function formatBytes(bytes: number | null): string {
  if (bytes == null || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${SIZE_UNITS[unit]}`
}
