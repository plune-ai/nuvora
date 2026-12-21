import { describe, expect, it, vi } from 'vitest'

import { createLogger, MAX_BACKUPS, MAX_LOG_BYTES, type LogSink } from '../src/main/logger'

// The logger's rotation logic (#59), tested against an in-memory fake of the fs
// surface — the real sink (log-sink.ts) is a five-line adapter over node:fs.

function fakeFs(): {
  files: Map<string, string>
  sink: LogSink
} {
  const files = new Map<string, string>()
  const sink: LogSink = {
    dir: '/logs',
    append: (file, line) => files.set(file, (files.get(file) ?? '') + line),
    shift: (from, to) => {
      const data = files.get(from)
      if (data !== undefined) {
        files.set(to, data)
        files.delete(from)
      }
    },
    size: (file) => (files.get(file) ?? '').length,
    exists: (file) => files.has(file)
  }
  return { files, sink }
}

describe('file logger (#59)', () => {
  it('is inert until a sink is set — nothing writes, nothing throws', () => {
    const { files, sink } = fakeFs()
    const logger = createLogger({ ...sink, dir: '' })
    logger.error('[test] no sink yet', new Error('x'))
    logger.info('[test] still nothing')
    expect(files.size).toBe(0)
  })

  it('writes JSON lines with level, parsed scope and message', () => {
    const { files, sink } = fakeFs()
    const logger = createLogger(sink, () => new Date('2026-09-06T12:00:00Z'))
    logger.setSink('/logs')
    logger.error('[sync] sweep failed', { attempt: 2 })

    const line = JSON.parse(files.get('/logs/nuvora.log')!)
    expect(line).toEqual({
      ts: '2026-09-06T12:00:00.000Z',
      level: 'error',
      scope: 'sync',
      message: 'sweep failed',
      detail: { attempt: 2 }
    })
  })

  it('parses the [scope] tag out of the message', () => {
    const { files, sink } = fakeFs()
    const logger = createLogger(sink)
    logger.setSink('/logs')
    logger.warn('no scope tag here')
    const line = JSON.parse(files.get('/logs/nuvora.log')!)
    expect(line.scope).toBe('app')
    expect(line.message).toBe('no scope tag here')
  })

  it('serializes an Error detail with name/message/stack', () => {
    const { files, sink } = fakeFs()
    const logger = createLogger(sink)
    logger.setSink('/logs')
    logger.error('[x] boom', new Error('the reason'))
    const line = JSON.parse(files.get('/logs/nuvora.log')!)
    expect(line.detail).toMatchObject({ name: 'Error', message: 'the reason' })
    expect(String(line.detail.stack)).toContain('the reason')
  })

  it('rotates when the active file passes MAX_LOG_BYTES, keeping MAX_BACKUPS', () => {
    const { files, sink } = fakeFs()
    const logger = createLogger(sink)
    logger.setSink('/logs')
    // The console mirror would print megabytes on one line, which CI log readers take
    // half an hour to process.
    vi.spyOn(console, 'error').mockImplementation(() => {})

    // One entry almost the size cap, then a second one pushes past it → rotation.
    const big = 'x'.repeat(MAX_LOG_BYTES - 20)
    logger.error(`[t] ${big}`)
    logger.error('[t] this one tips it over')
    expect(files.has('/logs/nuvora.log.1')).toBe(true) // the previous active moved down
    expect(files.get('/logs/nuvora.log.1')!).toContain('"scope":"t"')
    expect(files.get('/logs/nuvora.log')!).toContain('tips it over')
    expect(
      Object.keys(files).filter((f) => f.startsWith('/logs/nuvora.log')).length
    ).toBeLessThanOrEqual(MAX_BACKUPS + 1)
    vi.restoreAllMocks()
  })

  it('never throws from the write path, even if the sink breaks', () => {
    const broken: LogSink = {
      dir: '/logs',
      append: () => {
        throw new Error('disk gone')
      },
      shift: () => {},
      size: () => 0,
      exists: () => false
    }
    const logger = createLogger(broken)
    logger.setSink('/logs')
    expect(() => logger.error('[t] survives a broken sink')).not.toThrow()
  })
})
