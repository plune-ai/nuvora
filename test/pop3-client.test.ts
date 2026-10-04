import { createServer, type Server, type Socket } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildAuthPlainLine, connectPop3 } from '../src/main/pop3/client'

// The POP3 client (#91) runs against a **fake server on loopback** — a real TCP socket
// (so line-splitting, byte-stuffing and the reply queue are exercised for real) with a
// scripted responder. No external network, per repo convention.

interface FakeServer {
  port: number
  /** The lines the client sent, in order. */
  received: string[]
  close: () => Promise<void>
  /** Push raw lines to the client out-of-band (simulating a server error drop). */
  send: (lines: string[]) => void
}

/**
 * Start a scripted POP3 server. `authMode` decides how AUTH PLAIN answers; every
 * command gets a canned reply. Multi-line payloads are emitted directly.
 */
async function startFakePop3(opts: { authOk?: boolean } = {}): Promise<FakeServer> {
  const authOk = opts.authOk ?? true
  const server: Server = createServer((socket: Socket) => {
    socket.write('+OK POP3 fake ready\r\n')
    socket.setEncoding('utf8')
    let buf = ''
    socket.on('data', (chunk) => {
      buf += chunk
      let i: number
      while ((i = buf.indexOf('\r\n')) !== -1) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 2)
        const cmd = line.toUpperCase()
        if (cmd === 'CAPA') {
          socket.write('+OK\r\nUIDL\r\nTOP\r\n.\r\n')
        } else if (cmd.startsWith('USER')) {
          socket.write('+OK\r\n')
        } else if (cmd.startsWith('PASS')) {
          socket.write(authOk ? '+OK logged in\r\n' : '-ERR bad password\r\n')
        } else if (cmd.startsWith('AUTH PLAIN')) {
          socket.write(authOk ? '+OK logged in\r\n' : '-ERR auth failed\r\n')
        } else if (cmd === 'STAT') {
          socket.write('+OK 2 340\r\n')
        } else if (cmd === 'UIDL') {
          socket.write('+OK\r\n1 uid-alpha\r\n2 uid-beta\r\n.\r\n')
        } else if (cmd.startsWith('RETR')) {
          // Byte-stuffed payload: a body line starting with '.' arrives as '..'
          socket.write(
            '+OK 128 octets\r\nFrom: Alice <alice@x.com>\r\nSubject: Hi\r\n\r\nHello\r\n..dotline\r\n.\r\n'
          )
        } else if (cmd.startsWith('TOP')) {
          socket.write('+OK\r\nFrom: Alice\r\n\r\nHello\r\n.\r\n')
        } else if (cmd.startsWith('DELE')) {
          socket.write('+OK\r\n')
        } else if (cmd === 'NOOP' || cmd === 'RSET') {
          socket.write('+OK\r\n')
        } else if (cmd === 'QUIT') {
          socket.write('+OK bye\r\n')
          socket.end()
        } else {
          socket.write('-ERR unknown\r\n')
        }
        serverState.received.push(line)
      }
    })
  })

  const serverState: FakeServer = {
    port: 0,
    received: [],
    close: () => new Promise((r) => server.close(() => r())),
    send: (lines) => {
      // Broadcast on the first open connection.
      const s = (server as unknown as { connections?: Set<Socket> }).connections
      void s
      for (const socket of allSockets) socket.write(lines.join('\r\n') + '\r\n')
    }
  }
  const allSockets = new Set<Socket>()
  server.on('connection', (s) => {
    allSockets.add(s)
    s.on('close', () => allSockets.delete(s))
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  serverState.port = typeof addr === 'object' && addr ? addr.port : 0
  ;(serverState as unknown as { _server: Server })._server = server
  // attach close of sockets
  const origClose = serverState.close
  serverState.close = async () => {
    for (const s of allSockets) s.destroy()
    await origClose()
  }
  return serverState
}

let fake: FakeServer

beforeEach(async () => {
  fake = await startFakePop3()
})
afterEach(async () => {
  await fake.close()
})

describe('connectPop3 (#91)', () => {
  it('authenticates with USER/PASS and reads STAT + UIDL', async () => {
    const client = await connectPop3({
      host: '127.0.0.1',
      port: fake.port,
      secure: false,
      user: 'me@x.com',
      password: 'secret'
    })
    const stat = await client.stat()
    expect(stat).toEqual({ count: 2, octets: 340 })

    const uidl = await client.uidl()
    expect(uidl).toEqual([
      { n: 1, id: 'uid-alpha' },
      { n: 2, id: 'uid-beta' }
    ])
    expect(fake.received.some((l) => l === 'USER me@x.com')).toBe(true)
    expect(fake.received.some((l) => l === 'PASS secret')).toBe(true)
    await client.quit()
  })

  it('authenticates OAuth2 via AUTH PLAIN carrying the XOAUTH2 blob', async () => {
    const client = await connectPop3({
      host: '127.0.0.1',
      port: fake.port,
      secure: false,
      user: 'me@x.com',
      oauth2: 'base64xoauth2blob'
    })
    expect(fake.received.some((l) => l === buildAuthPlainLine('base64xoauth2blob'))).toBe(true)
    expect(fake.received.some((l) => l.startsWith('USER '))).toBe(false) // no password path
    const noopDone = await client.noop()
    void noopDone
    await client.quit()
  })

  it('returns RETR payloads byte-unstuffed (.. → .)', async () => {
    const client = await connectPop3({
      host: '127.0.0.1',
      port: fake.port,
      secure: false,
      user: 'me@x.com',
      password: 'secret'
    })
    const data = await client.retr(1)
    expect(data.status).toContain('+OK')
    expect(data.lines).toContain('From: Alice <alice@x.com>')
    expect(data.lines).toContain('.dotline') // '..dotline' unstuffed
    expect(data.lines).not.toContain('..dotline')
    await client.quit()
  })

  it('throws a coded failure when auth is rejected', async () => {
    await fake.close()
    const bad = await startFakePop3({ authOk: false })
    try {
      await expect(
        connectPop3({
          host: '127.0.0.1',
          port: bad.port,
          secure: false,
          user: 'me@x.com',
          password: 'wrong'
        })
      ).rejects.toThrow('POP3 pass failed')
    } finally {
      await bad.close()
    }
  })

  it('dele and rset round-trip', async () => {
    const client = await connectPop3({
      host: '127.0.0.1',
      port: fake.port,
      secure: false,
      user: 'me@x.com',
      password: 'secret'
    })
    await client.dele(1)
    await client.rset()
    expect(fake.received).toContain('DELE 1')
    expect(fake.received).toContain('RSET')
    await client.quit()
  })

  it('rejects when nothing listens on the port', async () => {
    // Port 1 on loopback is practically never listening.
    await expect(
      connectPop3({
        host: '127.0.0.1',
        port: 1,
        secure: false,
        user: 'u',
        password: 'p',
        timeoutMs: 500
      })
    ).rejects.toThrow(/POP3 connect failed/)
  })

  it('buildAuthPlainLine carries the blob verbatim', () => {
    expect(buildAuthPlainLine('abc123')).toBe('AUTH PLAIN abc123')
  })
})
