import { describe, it, expect, vi, beforeEach } from 'vitest'

// `navigation.ts` reaches for `shell.openExternal` at runtime; stub the whole
// `electron` module so the security helpers can be exercised without a real app.
const { openExternal } = vi.hoisted(() => ({ openExternal: vi.fn() }))
vi.mock('electron', () => ({ shell: { openExternal } }))

import { secureWebPreferences } from '../src/main/security/webPreferences'
import { installNavigationGuards } from '../src/main/security/navigation'
import { buildContentSecurityPolicy, installContentSecurityPolicy } from '../src/main/security/csp'

beforeEach(() => {
  openExternal.mockClear()
})

interface FakeContents {
  on(event: string, cb: (...args: unknown[]) => void): void
  getURL(): string
  setWindowOpenHandler(cb: (details: { url: string }) => { action: string }): void
  fireWillNavigate(url: string): { preventDefault: ReturnType<typeof vi.fn> }
  fireWindowOpen(url: string): { action: string }
}

/** Minimal stand-in for an Electron `WebContents` exercising the guards. */
function createFakeContents(currentUrl: string): FakeContents {
  const handlers: Record<string, (...args: unknown[]) => void> = {}
  let openHandler: (details: { url: string }) => { action: string }

  return {
    on(event: string, cb: (...args: unknown[]) => void) {
      handlers[event] = cb
    },
    getURL: () => currentUrl,
    setWindowOpenHandler(cb: (details: { url: string }) => { action: string }) {
      openHandler = cb
    },
    fireWillNavigate(url: string) {
      const event = { preventDefault: vi.fn() }
      handlers['will-navigate'](event, url)
      return event
    },
    fireWindowOpen: (url: string) => openHandler({ url })
  }
}

describe('secureWebPreferences', () => {
  it('pins the security-critical flags required by #10', () => {
    const prefs = secureWebPreferences('/abs/preload/index.js')
    expect(prefs).toMatchObject({
      preload: '/abs/preload/index.js',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    })
  })
})

describe('installNavigationGuards — will-navigate', () => {
  it('allows same-origin navigation (in-app routing, dev full reload)', () => {
    const contents = createFakeContents('http://localhost:5173/')
    installNavigationGuards(contents as never)
    const event = contents.fireWillNavigate('http://localhost:5173/inbox')
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('blocks cross-origin navigation and opens external http(s) in the browser', () => {
    const contents = createFakeContents('http://localhost:5173/')
    installNavigationGuards(contents as never)
    const event = contents.fireWillNavigate('https://evil.example/phish')
    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(openExternal).toHaveBeenCalledWith('https://evil.example/phish')
  })

  it('blocks non-web schemes without handing them to the OS browser', () => {
    const contents = createFakeContents('http://localhost:5173/')
    installNavigationGuards(contents as never)
    const event = contents.fireWillNavigate('mailto:someone@example.com')
    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(openExternal).not.toHaveBeenCalled()
  })
})

describe('installNavigationGuards — setWindowOpenHandler', () => {
  it('denies every popup and routes external http(s) to the browser', () => {
    const contents = createFakeContents('http://localhost:5173/')
    installNavigationGuards(contents as never)
    const result = contents.fireWindowOpen('https://example.com/')
    expect(result).toEqual({ action: 'deny' })
    expect(openExternal).toHaveBeenCalledWith('https://example.com/')
  })
})

describe('buildContentSecurityPolicy', () => {
  it('emits a strict production policy with no eval and no remote sources', () => {
    const policy = buildContentSecurityPolicy(false)
    expect(policy).toContain("default-src 'self'")
    expect(policy).toContain("script-src 'self'")
    expect(policy).toContain("object-src 'none'")
    expect(policy).toContain("frame-src 'none'")
    // #29: remote email images are permitted at the app level so the reading pane's sandboxed
    // iframe can widen to them on user opt-in (blocked by default by the iframe's own <meta> CSP).
    expect(policy).toContain("img-src 'self' data: https:")
    expect(policy).not.toContain('unsafe-eval')
    // style-src is the only place inline is allowed.
    expect(policy).toMatch(/style-src 'self' 'unsafe-inline'/)
    expect(policy).not.toMatch(/script-src[^;]*unsafe-inline/)
    expect(policy).not.toContain('ws://')
  })

  it('relaxes only HMR essentials in development', () => {
    const policy = buildContentSecurityPolicy(true)
    expect(policy).toMatch(/script-src 'self' 'unsafe-inline' 'unsafe-eval'/)
    expect(policy).toContain('ws://localhost:*')
  })
})

describe('installContentSecurityPolicy', () => {
  it('sets the CSP header on responses, strict in production', () => {
    let captured: (
      details: { responseHeaders: Record<string, string[]> },
      cb: (r: { responseHeaders: Record<string, string[]> }) => void
    ) => void = () => {}
    const fakeSession = {
      webRequest: {
        onHeadersReceived: (handler: typeof captured) => {
          captured = handler
        }
      }
    }

    installContentSecurityPolicy(fakeSession as never, false)

    const result = vi.fn()
    captured({ responseHeaders: { 'x-existing': ['1'] } }, result)

    expect(result).toHaveBeenCalledOnce()
    const headers = result.mock.calls[0][0].responseHeaders
    expect(headers['x-existing']).toEqual(['1'])
    const csp = headers['Content-Security-Policy'][0]
    expect(csp).toContain("default-src 'self'")
    expect(csp).not.toContain('unsafe-eval')
  })
})
