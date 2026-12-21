import { describe, it, expect, vi } from 'vitest'
import { resolveAutoconfig, parseIspdbXml } from '../src/main/accounts/autoconfig'

const ISPDB_SAMPLE = `<?xml version="1.0"?>
<clientConfig version="1.1">
  <emailProvider id="example.org">
    <domain>example.org</domain>
    <displayName>Example Mail</displayName>
    <incomingServer type="imap">
      <hostname>imap.example.org</hostname>
      <port>993</port>
      <socketType>SSL</socketType>
      <authentication>password-cleartext</authentication>
      <username>%EMAILADDRESS%</username>
    </incomingServer>
    <outgoingServer type="smtp">
      <hostname>smtp.example.org</hostname>
      <port>587</port>
      <socketType>STARTTLS</socketType>
      <authentication>password-cleartext</authentication>
      <username>%EMAILADDRESS%</username>
    </outgoingServer>
  </emailProvider>
</clientConfig>`

const OAUTH_ONLY = `<clientConfig><emailProvider id="x">
  <incomingServer type="imap"><hostname>imap.x</hostname><port>993</port><socketType>SSL</socketType><authentication>OAuth2</authentication></incomingServer>
  <outgoingServer type="smtp"><hostname>smtp.x</hostname><port>465</port><socketType>SSL</socketType><authentication>OAuth2</authentication></outgoingServer>
</emailProvider></clientConfig>`

/** A `fetch` stand-in that yields a fixed status/body without real network I/O. */
function fakeFetch(status: number, body: string): typeof fetch {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => body
  })) as unknown as typeof fetch
}

describe('resolveAutoconfig — builtin table', () => {
  it('resolves gmail from the bundled table and flags OAuth', async () => {
    const r = await resolveAutoconfig('me@gmail.com', fakeFetch(500, ''))
    expect(r.found).toBe(true)
    expect(r.source).toBe('builtin')
    expect(r.imap?.host).toBe('imap.gmail.com')
    expect(r.smtp?.host).toBe('smtp.gmail.com')
    expect(r.oauthRequired).toBe(true)
  })

  it('resolves alias domains (googlemail.com → gmail)', async () => {
    const r = await resolveAutoconfig('me@googlemail.com', fakeFetch(500, ''))
    expect(r.source).toBe('builtin')
    expect(r.imap?.host).toBe('imap.gmail.com')
  })

  it('never touches the network for a builtin domain', async () => {
    const fetchFn = fakeFetch(200, ISPDB_SAMPLE)
    await resolveAutoconfig('me@gmail.com', fetchFn)
    expect(fetchFn).not.toHaveBeenCalled()
  })
})

describe('resolveAutoconfig — ISPDB fallback', () => {
  it('parses ISPDB XML for an unknown domain', async () => {
    const r = await resolveAutoconfig('me@example.org', fakeFetch(200, ISPDB_SAMPLE))
    expect(r.found).toBe(true)
    expect(r.source).toBe('ispdb')
    expect(r.imap).toEqual({ host: 'imap.example.org', port: 993, secure: true })
    expect(r.smtp).toEqual({ host: 'smtp.example.org', port: 587, secure: false })
    expect(r.oauthRequired).toBe(false) // password auth is offered
    expect(r.displayName).toBe('Example Mail')
  })

  it('returns not-found when ISPDB has no record', async () => {
    const r = await resolveAutoconfig('me@nowhere.test', fakeFetch(404, 'Not found'))
    expect(r.found).toBe(false)
    expect(r.source).toBe('none')
  })

  it('returns not-found when the fetch throws (offline)', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch
    const r = await resolveAutoconfig('me@nowhere.test', fetchFn)
    expect(r.found).toBe(false)
  })
})

describe('resolveAutoconfig — bad input', () => {
  it('rejects a malformed email without touching the network', async () => {
    const fetchFn = fakeFetch(200, ISPDB_SAMPLE)
    const r = await resolveAutoconfig('not-an-email', fetchFn)
    expect(r.found).toBe(false)
    expect(fetchFn).not.toHaveBeenCalled()
  })
})

describe('parseIspdbXml', () => {
  it('flags oauthRequired when only OAuth2 is offered', () => {
    const p = parseIspdbXml(OAUTH_ONLY)
    expect(p.oauthRequired).toBe(true)
    expect(p.imap?.host).toBe('imap.x')
    expect(p.smtp?.secure).toBe(true)
  })
})
