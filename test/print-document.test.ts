import { describe, expect, it } from 'vitest'

import { buildPrintCsp, buildPrintDocument } from '../src/shared/print-document'

// The print document (#275) is the print path's security and fidelity core, so the
// tests pin what the shared builder emits for both body forms.

describe('buildPrintDocument (#275)', () => {
  it('renders the HTML body with an images-allowed CSP', () => {
    const doc = buildPrintDocument({ html: '<p>Hello</p>', text: null })
    expect(doc).toContain('<p>Hello</p>')
    expect(doc).toContain('img-src data: https:')
    expect(doc).toContain("default-src 'none'")
    expect(doc).toContain("form-action 'none'")
  })

  it('falls back to the escaped plaintext body', () => {
    const doc = buildPrintDocument({ html: null, text: '<script>x</script>\nline 2' })
    expect(doc).toContain('&lt;script&gt;x&lt;/script&gt;')
    expect(doc).not.toContain('<script>')
    expect(doc).toContain('nv-plain')
  })

  it('prefers the HTML body when both exist', () => {
    const doc = buildPrintDocument({ html: '<b>html</b>', text: 'text' })
    expect(doc).toContain('<b>html</b>')
    expect(doc).not.toContain('>text<')
  })

  it('emits @page margins for paper', () => {
    expect(buildPrintDocument({ html: '<p>x</p>', text: null })).toContain('@page')
  })

  it('exposes the print CSP builder', () => {
    expect(buildPrintCsp()).toContain('img-src data: https:')
  })
})
