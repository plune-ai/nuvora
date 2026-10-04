import { connect, type Socket } from 'node:net'
import { connect as tlsConnect, type TLSSocket } from 'node:tls'

/**
 * A minimal POP3 client (#91).
 *
 * POP3 is a simple line protocol: the server greets with `+OK`, every command gets a
 * `+OK`/`-ERR` reply, and multi-line data (RETR/TOP/LIST/UIDL bodies) terminates at a
 * lone `.` line with byte-stuffing (`..` → `.`). This client implements the subset a
 * mail *store* needs — CAPA, USER/PASS, AUTH PLAIN (carrying the XOAUTH2 string, which
 * is Gmail's POP3 OAuth path), STAT, UIDL, LIST, RETR, TOP, DELE, NOOP, RSET, QUIT —
 * and nothing more. Hand-rolled rather than a dependency, the same ruling as the iCal
 * subset (ADR 0008): the protocol is small, the supply-chain surface should be too.
 *
 * The socket factory is injected so tests drive a fake server over an in-memory duplex
 * pair — no real network in CI, the repo's convention for protocol code.
 */

/** One queued reply or the server greeting. */
interface Pending {
  resolve: (line: string) => void
  reject: (error: Error) => void
}

/** A multi-line data response: status line + the de-stuffed payload lines. */
export interface Pop3Data {
  /** The command's `+OK …` status line. */
  status: string
  /** Payload lines, byte-unstuffed (`..` at line start → `.`). */
  lines: string[]
}

export interface Pop3ConnectOptions {
  host: string
  port: number
  secure: boolean
  user: string
  /** Password auth. */
  password?: string
  /** OAuth2 auth: the base64 XOAUTH2 SASL string, sent via AUTH PLAIN (Gmail's POP3 path). */
  oauth2?: string
  connectFn?: typeof connect
  tlsConnectFn?: typeof tlsConnect
  timeoutMs?: number
}

export interface Pop3Client {
  /** STAT → message count and total octets. */
  stat(): Promise<{ count: number; octets: number }>
  /** UIDL (all) → `id` per message: the server's unique-id token, "n" the message number. */
  uidl(): Promise<{ n: number; id: string }[]>
  /** RETR n → the full RFC 822 message, status + raw lines. */
  retr(n: number): Promise<Pop3Data>
  /** TOP n lines → headers plus the first `lines` body lines. */
  top(n: number, lines: number): Promise<Pop3Data>
  /** DELE n — marks the message for deletion on QUIT. (The sync layer deliberately never calls it.) */
  dele(n: number): Promise<void>
  noop(): Promise<void>
  rset(): Promise<void>
  quit(): Promise<void>
  /** Force-close the socket without QUIT (error paths). */
  close(): void
}

/** POP3 status replies (+OK / -ERR), plus multi-line data terminated by a lone dot. */
const STAT_OK = /^\+OK/
const DOT_LINE = /^\.$/

/** Join a base64 XOAUTH2 string into an AUTH PLAIN initial-response line. */
export function buildAuthPlainLine(oauth2: string): string {
  // Gmail's POP3 accepts the SASL XOAUTH2 blob as the PLAIN initial response:
  // `AUTH PLAIN <base64>`. The blob is used verbatim.
  return `AUTH PLAIN ${oauth2}`
}

/** De-stuff a data line: a leading `..` collapses to `.`. */
function unstuff(line: string): string {
  return line.startsWith('..') ? line.slice(1) : line
}

export async function connectPop3(options: Pop3ConnectOptions): Promise<Pop3Client> {
  const timeoutMs = options.timeoutMs ?? 15_000
  // net/tls connect return the socket directly (not promises); connection failures
  // surface through the 'error' handler below, which rejects whatever is pending —
  // including the greeting wait, which is how "connect failed" reaches the caller.
  const socket: Socket = options.secure
    ? (options.tlsConnectFn ?? tlsConnect)(options.port, options.host)
    : (options.connectFn ?? connect)(options.port, options.host)
  socket.setTimeout(timeoutMs)

  const pending: Pending[] = []
  let buffer = ''
  let dataMode: { resolve: (d: Pop3Data) => void; status: string; lines: string[] } | null = null
  let closed = false
  let greeted = false

  const failAll = (message: string): void => {
    for (const p of pending.splice(0)) p.reject(new Error(message))
    if (dataMode) {
      dataMode.resolve({ status: dataMode.status, lines: dataMode.lines })
      dataMode = null
    }
  }

  socket.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    let index: number
    while ((index = buffer.indexOf('\r\n')) !== -1) {
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 2)
      if (dataMode) {
        if (DOT_LINE.test(line)) {
          const d = dataMode
          dataMode = null
          d.resolve({ status: d.status, lines: d.lines })
        } else {
          dataMode.lines.push(unstuff(line))
        }
        continue
      }
      const p = pending.shift()
      if (!p) continue // greeting/unsolicited — the greeting is consumed by connect() below
      p.resolve(line)
    }
  })
  socket.on('error', (e) =>
    failAll(greeted ? `POP3 socket error: ${String(e)}` : `POP3 connect failed: ${String(e)}`)
  )
  socket.on('timeout', () => failAll('POP3 socket timeout'))
  socket.on('close', () => {
    closed = true
    failAll('POP3 connection closed')
  })

  /** Send one command and wait for its +OK/-ERR status line. */
  function command(text: string): Promise<string> {
    return new Promise((resolve, reject) => {
      if (closed) {
        reject(new Error('POP3 connection closed'))
        return
      }
      pending.push({ resolve, reject })
      socket.write(`${text}\r\n`)
    })
  }

  async function expectOk(text: string, what: string): Promise<string> {
    const line = await command(text)
    if (!STAT_OK.test(line)) throw new Error(`POP3 ${what} failed: ${line}`)
    return line
  }

  /** Run a multi-line command: status line first, then payload until the dot. */
  function dataCommand(text: string, what: string): Promise<Pop3Data> {
    return new Promise<Pop3Data>((resolve, reject) => {
      pending.push({
        resolve: (status) => {
          if (!STAT_OK.test(status)) {
            reject(new Error(`POP3 ${what} failed: ${status}`))
            return
          }
          dataMode = { resolve, status, lines: [] }
        },
        reject
      })
      socket.write(`${text}\r\n`)
    })
  }

  try {
    // Greeting: the first +OK/-ERR line the server sends.
    await new Promise<void>((resolve, reject) => {
      pending.push({
        resolve: (line) => (
          (greeted = true),
          STAT_OK.test(line) ? resolve() : reject(new Error(`POP3 greeting: ${line}`))
        ),
        reject
      })
    })

    // Capabilities — best-effort, some servers lack CAPA; ignore a -ERR.
    await command('CAPA').catch(() => '')

    if (options.oauth2) {
      await expectOk(buildAuthPlainLine(options.oauth2), 'auth')
    } else {
      await expectOk(`USER ${options.user}`, 'user')
      await expectOk(`PASS ${options.password ?? ''}`, 'pass')
    }
  } catch (e) {
    socket.destroy()
    throw e
  }

  return {
    async stat() {
      const line = await expectOk('STAT', 'stat')
      const [, count, octets] = /\+OK\s+(\d+)\s+(\d+)/.exec(line) ?? []
      return { count: Number(count ?? 0), octets: Number(octets ?? 0) }
    },

    async uidl() {
      const { lines } = await dataCommand('UIDL', 'uidl')
      return lines
        .map((l) => /^(\d+)\s+(.+)$/.exec(l.trim()))
        .filter((m): m is RegExpExecArray => m != null)
        .map((m) => ({ n: Number(m[1]), id: m[2] }))
    },

    async retr(n) {
      return dataCommand(`RETR ${n}`, 'retr')
    },

    async top(n, lines) {
      return dataCommand(`TOP ${n} ${lines}`, 'top')
    },

    async dele(n) {
      await expectOk(`DELE ${n}`, 'dele')
    },

    async noop() {
      await expectOk('NOOP', 'noop')
    },

    async rset() {
      await expectOk('RSET', 'rset')
    },

    async quit() {
      try {
        await expectOk('QUIT', 'quit')
      } finally {
        socket.end()
      }
    },

    close() {
      socket.destroy()
    }
  }
}

/** TLS socket types re-exported for the injector's convenience. */
export type { TLSSocket }
