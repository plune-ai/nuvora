import { describe, expect, it, vi, type Mock } from 'vitest'
import type { Transporter, SendMailOptions } from 'nodemailer'
import type SMTPTransport from 'nodemailer/lib/smtp-transport'
import type { Account } from '../src/main/db/models'
import type { SecretStore } from '../src/main/accounts/secrets'
import type { AccessToken } from '../src/main/accounts/auth-provider'
import type { ComposedMessage } from '../src/shared/ipc'
import { sendMessage, SendError, buildMimeMessage } from '../src/main/mail/send'

// The transport layer for outbound mail (#156). Like the IMAP connection tests, the nodemailer
// client is injected so the auth branching, envelope mapping and error classification are
// exercised with no real SMTP socket.

function account(over: Partial<Account> = {}): Account {
  return {
    id: 1,
    email: 'me@x.com',
    display_name: null,
    provider: 'imap',
    auth_type: 'password',
    imap_host: null,
    imap_port: null,
    imap_secure: 1,
    smtp_host: 'smtp.x.com',
    smtp_port: 465,
    smtp_secure: 1,
    created_at: '',
    updated_at: '',
    ...over
  }
}

function store(password: string | null): SecretStore {
  return { get: () => password, set: () => {}, remove: () => {} }
}

/** A fake nodemailer transport that records what it was built with and what it was asked to send. */
function fakeTransport(behaviour: { throws?: unknown } = {}): {
  createTransport: (o: SMTPTransport.Options) => Transporter<SMTPTransport.SentMessageInfo>
  sendMail: Mock
  close: Mock
  opts: SMTPTransport.Options[]
  sent: SendMailOptions[]
} {
  const opts: SMTPTransport.Options[] = []
  const sent: SendMailOptions[] = []
  const sendMail = vi.fn(async (o: SendMailOptions) => {
    sent.push(o)
    if (behaviour.throws) throw behaviour.throws
    return { messageId: '<id@x>', accepted: ['to@x.com'], rejected: [] }
  })
  const close = vi.fn()
  const createTransport = (
    o: SMTPTransport.Options
  ): Transporter<SMTPTransport.SentMessageInfo> => {
    opts.push(o)
    return { sendMail, close } as unknown as Transporter<SMTPTransport.SentMessageInfo>
  }
  return { createTransport, sendMail, close, opts, sent }
}

const msg: ComposedMessage = { to: ['to@x.com'], subject: 'hi', html: '<p>hi</p>' }

describe('sendMessage — auth resolution', () => {
  it('uses the stored password for a password account, wiring host/port/secure', async () => {
    const t = fakeTransport()
    const res = await sendMessage(account(), store('secret'), msg, {
      createTransport: t.createTransport
    })

    expect(t.opts[0]).toMatchObject({
      host: 'smtp.x.com',
      port: 465,
      secure: true,
      requireTLS: true, // credentials never sent over an unencrypted/downgraded connection
      auth: { user: 'me@x.com', pass: 'secret' }
    })
    expect(res).toEqual({ messageId: '<id@x>', accepted: ['to@x.com'], rejected: [] })
    expect(t.close).toHaveBeenCalledOnce()
  })

  it('uses an XOAUTH2 access token for an oauth2 account', async () => {
    const t = fakeTransport()
    const getAccessToken = vi.fn(async (): Promise<AccessToken> => ({
      user: 'me@x.com',
      accessToken: 'ya29.tok'
    }))
    await sendMessage(account({ auth_type: 'oauth2' }), store(null), msg, {
      createTransport: t.createTransport,
      getAccessToken:
        getAccessToken as unknown as typeof import('../src/main/accounts/auth-provider').getAccessToken
    })

    expect(t.opts[0].auth).toEqual({ type: 'OAuth2', user: 'me@x.com', accessToken: 'ya29.tok' })
    expect(getAccessToken).toHaveBeenCalledOnce()
  })

  it('throws SendError(auth) when a password account has no stored secret — before any transport', async () => {
    const t = fakeTransport()
    await expect(
      sendMessage(account(), store(null), msg, { createTransport: t.createTransport })
    ).rejects.toMatchObject({ kind: 'auth' })
    expect(t.createTransport).toBeDefined()
    expect(t.opts).toHaveLength(0) // failed before building the transport
    expect(t.close).not.toHaveBeenCalled()
  })

  it('maps a token-refresh failure to SendError(auth)', async () => {
    const t = fakeTransport()
    const getAccessToken = vi.fn(async () => {
      throw new Error('refresh rejected')
    })
    await expect(
      sendMessage(account({ auth_type: 'oauth2' }), store(null), msg, {
        createTransport: t.createTransport,
        getAccessToken: getAccessToken as never
      })
    ).rejects.toMatchObject({ kind: 'auth', message: 'refresh rejected' })
  })
})

describe('sendMessage — envelope', () => {
  it('sends from the account identity (name + address when a display name is set)', async () => {
    const t = fakeTransport()
    await sendMessage(account({ display_name: 'Me' }), store('secret'), msg, {
      createTransport: t.createTransport
    })
    expect(t.sent[0].from).toEqual({ name: 'Me', address: 'me@x.com' })
    expect(t.sent[0]).toMatchObject({ to: ['to@x.com'], subject: 'hi', html: '<p>hi</p>' })
  })

  it('carries reply threading headers (In-Reply-To / References) into the envelope', async () => {
    const t = fakeTransport()
    const reply: ComposedMessage = {
      to: ['a@x.com'],
      subject: 'Re: hi',
      text: 'body',
      inReplyTo: '<m1@x>',
      references: '<m0@x> <m1@x>'
    }
    await sendMessage(account(), store('secret'), reply, { createTransport: t.createTransport })
    expect(t.sent[0]).toMatchObject({ inReplyTo: '<m1@x>', references: '<m0@x> <m1@x>' })
  })

  it('leaves the threading headers unset for a non-reply message', async () => {
    const t = fakeTransport()
    await sendMessage(account(), store('secret'), msg, { createTransport: t.createTransport })
    expect(t.sent[0].inReplyTo).toBeUndefined()
    expect(t.sent[0].references).toBeUndefined()
  })

  it('carries cc/bcc and attachments (inline cid included) through to the envelope', async () => {
    const t = fakeTransport()
    const full: ComposedMessage = {
      to: ['a@x.com'],
      cc: ['c@x.com'],
      bcc: ['b@x.com'],
      subject: 's',
      text: 'body',
      attachments: [
        { filename: 'doc.pdf', path: '/tmp/doc.pdf', contentType: 'application/pdf' },
        { filename: 'logo.png', content: 'BYTES', cid: 'logo@1' }
      ]
    }
    await sendMessage(account(), store('secret'), full, { createTransport: t.createTransport })

    expect(t.sent[0]).toMatchObject({ cc: ['c@x.com'], bcc: ['b@x.com'], text: 'body' })
    expect(t.sent[0].attachments).toEqual([
      {
        filename: 'doc.pdf',
        path: '/tmp/doc.pdf',
        content: undefined,
        contentType: 'application/pdf',
        cid: undefined
      },
      {
        filename: 'logo.png',
        path: undefined,
        content: 'BYTES',
        contentType: undefined,
        cid: 'logo@1'
      }
    ])
  })
})

describe('sendMessage — error classification', () => {
  const cases: Array<[string, unknown, SendError['kind']]> = [
    ['EAUTH code', { code: 'EAUTH', message: 'bad creds' }, 'auth'],
    ['535 response', { responseCode: 535, message: 'auth failed' }, 'auth'],
    ['ETIMEDOUT code', { code: 'ETIMEDOUT', message: 'timed out' }, 'transient'],
    ['4xx greylist', { responseCode: 421, message: 'try later' }, 'transient'],
    ['5xx reject', { responseCode: 550, message: 'no such user' }, 'permanent'],
    ['unknown error', new Error('weird'), 'permanent']
  ]

  it.each(cases)(
    'classifies %s as %s and still closes the transport',
    async (_label, thrown, kind) => {
      const t = fakeTransport({ throws: thrown })
      const err = await sendMessage(account(), store('secret'), msg, {
        createTransport: t.createTransport
      }).catch((e) => e)

      expect(err).toBeInstanceOf(SendError)
      expect(err.kind).toBe(kind)
      expect(t.close).toHaveBeenCalledOnce() // finally runs even on failure
    }
  )
})

describe('buildMimeMessage — draft MIME (#159)', () => {
  it('compiles the account-identity envelope to MIME bytes without sending', async () => {
    const mime = (
      await buildMimeMessage(account({ display_name: 'Me' }), {
        to: ['to@x.com'],
        cc: ['c@x.com'],
        subject: 'Draft subject',
        text: 'draft body'
      })
    ).toString()

    expect(mime).toContain('From: Me <me@x.com>') // account identity, same mapping as a send
    expect(mime).toContain('To: to@x.com')
    expect(mime).toContain('Cc: c@x.com')
    expect(mime).toContain('Subject: Draft subject')
    expect(mime).toContain('draft body')
  })

  it('keeps the Bcc header so a resumed draft does not silently drop its Bcc', async () => {
    const mime = (
      await buildMimeMessage(account(), {
        to: ['to@x.com'],
        bcc: ['secret@x.com'],
        subject: 's',
        text: 'b'
      })
    ).toString()

    // A real send strips Bcc from the DATA; a stored draft must retain it (keepBcc).
    expect(mime).toContain('Bcc: secret@x.com')
  })
})
