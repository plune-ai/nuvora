/**
 * Tracking-pixel detection for the reading pane (#53).
 *
 * Remote images are blocked by the email iframe's CSP regardless (#29) — this module only
 * *classifies*: it tells a tracking pixel from an ordinary remote image so the banner can say
 * what was actually blocked. It never gates anything security-relevant; a miss just downgrades
 * the banner's wording. Pure regex heuristics over the stored HTML, unit-tested — no DOM.
 *
 * A pixel is a remote `<img>` that is invisible by construction or provenance:
 *  - declared/inline dimensions of 0–1 px (the classic 1×1 opener),
 *  - hidden inline styling (`display:none`, `visibility:hidden`, `opacity:0`),
 *  - or served from a known open-tracking host (a short suffix list — senders rotate paths,
 *    not their tracking infrastructure).
 */

/** Known open-tracking hosts, matched as suffixes of the image host (dot-boundary). */
const TRACKER_HOST_SUFFIXES = [
  'sendgrid.net',
  'mailgun.net',
  'mandrillapp.com',
  'mcot.net', // Mailchimp open tracking
  'list-manage.com', // Mailchimp
  'hubspotemail.net',
  'activehosted.com',
  'mailersend.net'
] as const

const IMG_TAG = /<img\b[^>]*>/gi
const ATTR = (name: string): RegExp =>
  new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
const SRC_ATTR = ATTR('src')
const WIDTH_ATTR = ATTR('width')
const HEIGHT_ATTR = ATTR('height')
const STYLE_ATTR = ATTR('style')

/** The host of a URL-ish attribute value, lowercased; null when not a remote http(s) URL. */
function remoteHost(rawUrl: string | null): string | null {
  // Group 1 of the attr match carries the surrounding quotes when the value was quoted.
  const url = (rawUrl ?? '').replace(/^["']|["']$/g, '')
  if (!/^https?:\/\//i.test(url)) return null
  const rest = url.slice(url.indexOf('//') + 2)
  const host = rest.split('/')[0]?.split('?')[0]?.toLowerCase() ?? ''
  return host || null
}

function attrNumber(raw: string | null): number | null {
  if (!raw) return null
  const value = raw.replace(/^["']|["']$/g, '')
  const n = parseInt(value, 10)
  return Number.isFinite(n) ? n : null
}

/** Hidden or 0–1px by inline style/attributes? */
function isInvisible(tag: string): boolean {
  const width = attrNumber(tag.match(WIDTH_ATTR)?.[1] ?? null)
  const height = attrNumber(tag.match(HEIGHT_ATTR)?.[1] ?? null)
  if ((width != null && width <= 1) || (height != null && height <= 1)) return true

  const style = (tag.match(STYLE_ATTR)?.[1] ?? '').replace(/^["']|["']$/g, '')
  if (/(^|;)\s*display\s*:\s*none/i.test(style)) return true
  if (/(^|;)\s*visibility\s*:\s*hidden/i.test(style)) return true
  if (/(^|;)\s*opacity\s*:\s*0(\.0+)?\s*(;|$)/i.test(style)) return true
  // width/height in the style attribute, e.g. width:1px — a unitless 0 counts too
  // (width:0;height:0 is the second-most-common pixel shape).
  if (/\bwidth\s*:\s*[01](?:px)?\s*(;|$)/i.test(style)) return true
  if (/\bheight\s*:\s*[01](?:px)?\s*(;|$)/i.test(style)) return true
  return false
}

function isKnownTrackerHost(host: string | null): boolean {
  if (!host) return false
  return TRACKER_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
}

/** What the banner reports: how many tracking pixels were found, and whose. */
export interface TrackerReport {
  pixels: number
  /** Deduplicated, sorted hosts the pixels point at. */
  hosts: string[]
}

/**
 * Detect tracking pixels in an email body's HTML. Only remote `<img>` tags are classified
 * (CSS `background: url(…)` openers are rare and invisible to most senders' analytics anyway —
 * a consciously narrower net, safe because the CSP blocks those images regardless).
 */
export function detectTrackers(html: string | null): TrackerReport {
  if (!html) return { pixels: 0, hosts: [] }
  const hosts = new Set<string>()
  let pixels = 0

  for (const tag of html.match(IMG_TAG) ?? []) {
    const src = tag.match(SRC_ATTR)?.[1] ?? null
    const host = remoteHost(src ?? '')
    if (!host) continue
    if (isInvisible(tag) || isKnownTrackerHost(host)) {
      pixels += 1
      hosts.add(host)
    }
  }
  return { pixels, hosts: [...hosts].sort() }
}
