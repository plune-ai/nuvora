/**
 * Structured file logging with rotation (#59).
 *
 * A module-level singleton the whole main process shares: modules call
 * `logger.error(scope, message, detail)` and entries land as JSON lines in
 * `<userData>/logs/nuvora.log` once the entry point calls `logger.setSink(dir)`.
 * Until a sink is set (unit tests, early boot) the logger is inert — no files
 * are created, nothing throws. Everything is mirrored to `console` so DevTools
 * and CI keep working.
 *
 * Rotation is size-based (the simple, honest scheme for a desktop app): when the
 * active file passes 1 MB it is shifted `nuvora.log.1` ← `.2` ← `.3` and a fresh
 * file starts — three backups, oldest dropped. All fs is injected so the rotation
 * logic unit-tests against a fake without touching a real disk.
 */

/** Entries over this size shift the files. 1 MB of JSON lines is ~10k entries. */
export const MAX_LOG_BYTES = 1024 * 1024
/** How many rotated backups to keep (nuvora.log.1 … .3). */
export const MAX_BACKUPS = 3

export type LogLevel = 'info' | 'warn' | 'error'

/** One log entry as it lands in the file — a JSON line. */
export interface LogLine {
  ts: string
  level: LogLevel
  scope: string
  message: string
  detail?: unknown
}

/** The fs surface the sink needs; injectable for tests. */
export interface LogSink {
  dir: string
  append: (file: string, line: string) => void
  shift: (from: string, to: string) => void
  size: (file: string) => number
  exists: (file: string) => boolean
}

const noopSink: LogSink = {
  dir: '',
  append: () => {},
  shift: () => {},
  size: () => 0,
  exists: () => false
}

export interface Logger {
  setSink(dir: string): void
  info(message: string, detail?: unknown): void
  warn(message: string, detail?: unknown): void
  error(message: string, detail?: unknown): void
}

export function createLogger(io: LogSink = noopSink, clock: () => Date = () => new Date()): Logger {
  let sink: LogSink = io

  function write(level: LogLevel, message: string, detail?: unknown): void {
    // Call sites carry their own `[scope]` tag (the console.error convention this
    // logger replaced); parse it out so the JSON line stays structured.
    const tagged = /^\[(.+?)\]\s*(.*)$/.exec(message)
    const scope = tagged ? tagged[1] : 'app'
    const body = tagged ? tagged[2] : message
    const line: LogLine = {
      ts: clock().toISOString(),
      level,
      scope,
      message: body,
      ...(detail === undefined ? {} : { detail: stringify(detail) })
    }
    const text = JSON.stringify(line)
    // Console mirror first: DevTools/CI always see entries, even without a sink.
    const c = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log
    c(message, detail ?? '')

    if (sink === noopSink || !sink.dir) return
    const active = `${sink.dir}/nuvora.log`
    try {
      if (sink.exists(active) && sink.size(active) + text.length + 1 > MAX_LOG_BYTES) rotate(sink)
      sink.append(active, text + '\n')
    } catch {
      // A logging failure must never take the app down — swallow, mirror only.
    }
  }

  function rotate(s: LogSink): void {
    const base = `${s.dir}/nuvora.log`
    // .2 → .3, .1 → .2, active → .1 (oldest dropped) — done backwards to avoid clobbering.
    for (let i = MAX_BACKUPS; i >= 1; i--) {
      const from = i === 1 ? base : `${base}.${i - 1}`
      const to = `${base}.${i}`
      if (s.exists(from)) s.shift(from, to)
    }
  }

  return {
    setSink(dir: string): void {
      sink = io === noopSink ? noopSink : { ...io, dir }
    },
    info: (message, detail) => write('info', message, detail),
    warn: (message, detail) => write('warn', message, detail),
    error: (message, detail) => write('error', message, detail)
  }
}

/** Errors serialize with their stack; anything else JSONs as-is, with a fallback for junk. */
function stringify(detail: unknown): unknown {
  if (detail instanceof Error) {
    return { name: detail.name, message: detail.message, stack: detail.stack }
  }
  try {
    JSON.stringify(detail)
    return detail
  } catch {
    return String(detail)
  }
}

/** The process-wide logger. The file sink is off until `setSink` runs in the entry point. */
export const logger: Logger = createLogger()
