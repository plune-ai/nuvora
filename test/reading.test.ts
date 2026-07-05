import { describe, expect, it } from 'vitest'

import {
  buildEmailDocument,
  buildInnerCsp,
  escapeHtml,
  formatBytes,
  hasRemoteImages
} from '../src/renderer/src/inbox/reading'

// The reading pane's security-relevant decisions live in pure helpers (Vitest has no DOM;
// the React shell around them is thin glue). These assert the email-iframe CSP, the
// document assembly and the attachment/size formatting — the parts a regression could
// quietly weaken (e.g. leaking remote images past the default block).

describe('buildInnerCsp', () => {
  it('blocks remote images by default — only inline data: URIs load', () => {
    const csp = buildInnerCsp(false)
    expect(csp).toContain('img-src data:')
    // The whole point of the default: no http/https image source is permitted.
    expect(csp).not.toContain('https:')
    expect(csp).not.toContain('http:')
  })

  it('widens img-src to https: only when the user opts in', () => {
    expect(buildInnerCsp(true)).toContain('img-src data: https:')
  })

  it('locks everything else down: default-src none, no scripts, form-action none', () => {
    const csp = buildInnerCsp(false)
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("form-action 'none'")
    // No script source is ever granted — the sandbox kills scripts, and the CSP agrees.
    expect(csp).not.toContain('script-src')
  })
})

describe('buildEmailDocument', () => {
  it('embeds the CSP meta and reset style ahead of the untrusted body', () => {
    const doc = buildEmailDocument({ html: '<p>hi</p>', text: null, allowRemoteImages: false })
    expect(doc.startsWith('<!doctype html>')).toBe(true)
    expect(doc).toContain('http-equiv="Content-Security-Policy"')
    // The body's own markup must come after the CSP + style so it can't shadow them.
    expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(doc.indexOf('<p>hi</p>'))
    expect(doc.indexOf('<style>')).toBeLessThan(doc.indexOf('<body>'))
  })

  it('carries the opt-in policy through to the document', () => {
    expect(buildEmailDocument({ html: '<p/>', text: null, allowRemoteImages: true })).toContain(
      'img-src data: https:'
    )
    expect(buildEmailDocument({ html: '<p/>', text: null, allowRemoteImages: false })).toContain(
      "content=\"default-src 'none'; img-src data:;"
    )
  })

  it('renders the HTML body as-is (sandbox neutralizes it, so no escaping)', () => {
    const doc = buildEmailDocument({
      html: '<a href="x">click</a>',
      text: null,
      allowRemoteImages: false
    })
    expect(doc).toContain('<a href="x">click</a>')
  })

  it('falls back to an escaped <pre> when there is no HTML part', () => {
    const doc = buildEmailDocument({
      html: null,
      text: 'a < b & c > d',
      allowRemoteImages: false
    })
    expect(doc).toContain('<pre class="nv-plain">a &lt; b &amp; c &gt; d</pre>')
  })

  it('treats a blank HTML body as absent and uses the text fallback', () => {
    const doc = buildEmailDocument({ html: '   ', text: 'plain', allowRemoteImages: false })
    expect(doc).toContain('<pre class="nv-plain">plain</pre>')
  })

  it('handles a message with neither body (empty pre, no throw)', () => {
    const doc = buildEmailDocument({ html: null, text: null, allowRemoteImages: false })
    expect(doc).toContain('<pre class="nv-plain"></pre>')
  })
})

describe('hasRemoteImages', () => {
  it('detects http/https images in src, srcset, background and CSS url()', () => {
    expect(hasRemoteImages('<img src="https://track.example/x.gif">')).toBe(true)
    expect(hasRemoteImages('<img src="http://a/x.png">')).toBe(true)
    expect(hasRemoteImages('<img srcset="https://a/x.png 2x">')).toBe(true)
    expect(hasRemoteImages('<td background="https://a/bg.png">')).toBe(true)
    expect(hasRemoteImages('<div style="background:url(https://a/bg.png)">')).toBe(true)
  })

  it('ignores inline data: images and null bodies (nothing to unblock)', () => {
    expect(hasRemoteImages('<img src="data:image/png;base64,AAAA">')).toBe(false)
    expect(hasRemoteImages('<p>no images here</p>')).toBe(false)
    expect(hasRemoteImages(null)).toBe(false)
  })
})

describe('escapeHtml', () => {
  it('escapes the HTML metacharacters', () => {
    expect(escapeHtml('<b>&"</b>')).toBe('&lt;b&gt;&amp;&quot;&lt;/b&gt;')
  })
})

describe('formatBytes', () => {
  it('formats bytes, KB, MB with one decimal under 10', () => {
    expect(formatBytes(820)).toBe('820 B')
    expect(formatBytes(1024)).toBe('1.0 KB')
    expect(formatBytes(4300)).toBe('4.2 KB')
    expect(formatBytes(13 * 1024 * 1024)).toBe('13 MB')
  })

  it('returns an empty string for a null or negative size', () => {
    expect(formatBytes(null)).toBe('')
    expect(formatBytes(-5)).toBe('')
  })
})
