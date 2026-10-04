import { describe, expect, it } from 'vitest'

import { detectTrackers } from '../src/renderer/src/inbox/privacy'

// The tracker heuristics (#53): a pixel is an invisible-by-construction or known-tracking-host
// remote <img>. Ordinary remote images (newsletters' hero images) are NOT trackers — the banner
// must not cry wolf, and the CSP blocks everything regardless (this is classification only).

describe('detectTrackers (#53)', () => {
  it('flags a classic 1x1 pixel by attributes', () => {
    const html = '<img src="https://t.example.com/open?id=1" width="1" height="1" alt="">'
    const { pixels, hosts } = detectTrackers(html)
    expect(pixels).toBe(1)
    expect(hosts).toEqual(['t.example.com'])
  })

  it('flags 0px and attribute-less style dimensions', () => {
    expect(
      detectTrackers('<img src="https://a.com/p" style="width:0;height:0;border:0">').pixels
    ).toBe(1)
    expect(detectTrackers('<img src="https://a.com/p" style="width:1px">').pixels).toBe(1)
    expect(detectTrackers('<img src="https://a.com/p" width="0">').pixels).toBe(1)
  })

  it('flags hidden styling — display:none, visibility:hidden, opacity:0', () => {
    expect(detectTrackers('<img src="https://a.com/p" style="display:none">').pixels).toBe(1)
    expect(detectTrackers('<img src="https://a.com/p" style="visibility:hidden">').pixels).toBe(1)
    expect(detectTrackers('<img src="https://a.com/p" style="opacity:0">').pixels).toBe(1)
    // opacity:0.05 is visible — not a pixel by that rule.
    expect(detectTrackers('<img src="https://a.com/p" style="opacity:0.05">').pixels).toBe(0)
  })

  it('flags known open-tracking hosts even when the image is a plausible size', () => {
    const html = '<img src="https://u1234.ct.sendgrid.net/wf/open?md5=x" width="600" height="200">'
    const { pixels, hosts } = detectTrackers(html)
    expect(pixels).toBe(1)
    expect(hosts).toEqual(['u1234.ct.sendgrid.net'])
    expect(detectTrackers('<img src="https://mailgun.net/s/o.gif" width="2">').pixels).toBe(1)
    expect(detectTrackers('<img src="https://list-manage.com/track/open.php?u=x">').pixels).toBe(1)
  })

  it('does NOT flag ordinary remote images', () => {
    const html =
      '<img src="https://cdn.newsletter.com/hero.jpg" width="600" height="200">' +
      '<img src="https://cdn.newsletter.com/logo.png">'
    const report = detectTrackers(html)
    expect(report.pixels).toBe(0)
    expect(report.hosts).toEqual([])
  })

  it('ignores local data: URIs and non-img references', () => {
    expect(detectTrackers('<img src="data:image/png;base64,AAA" width="1">').pixels).toBe(0)
    expect(detectTrackers('<link href="https://fonts.example.com/x.css">').pixels).toBe(0)
  })

  it('deduplicates hosts and counts every pixel instance', () => {
    const html =
      '<img src="https://t.a.com/1" width="1">' +
      '<img src="https://t.a.com/2" width="1">' +
      '<img src="https://t.b.com/3" style="display:none">'
    const { pixels, hosts } = detectTrackers(html)
    expect(pixels).toBe(3)
    expect(hosts).toEqual(['t.a.com', 't.b.com'])
  })

  it('returns zero for empty or null bodies', () => {
    expect(detectTrackers(null).pixels).toBe(0)
    expect(detectTrackers('').hosts).toEqual([])
  })
})
