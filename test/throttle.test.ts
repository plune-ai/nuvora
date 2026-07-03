import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { throttle } from '../src/renderer/src/hooks/throttle'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('throttle', () => {
  it('fires immediately on the leading edge', () => {
    const fn = vi.fn()
    throttle(fn, 100)('a')
    expect(fn).toHaveBeenCalledTimes(1)
    expect(fn).toHaveBeenLastCalledWith('a')
  })

  it('coalesces a burst and fires the latest args on the trailing edge', () => {
    const fn = vi.fn()
    const t = throttle(fn, 100)
    t(1) // leading
    t(2)
    t(3) // coalesced → only the latest should trail
    expect(fn).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(100)
    expect(fn).toHaveBeenCalledTimes(2)
    expect(fn).toHaveBeenLastCalledWith(3)
  })

  it('does not fire a trailing call when only the leading call happened', () => {
    const fn = vi.fn()
    throttle(fn, 100)('once')
    vi.advanceTimersByTime(100)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('leads again after the window elapses', () => {
    const fn = vi.fn()
    const t = throttle(fn, 100)
    t(1)
    vi.advanceTimersByTime(100)
    t(2)
    expect(fn).toHaveBeenCalledTimes(2)
    expect(fn).toHaveBeenLastCalledWith(2)
  })

  it('cancel() drops a pending trailing call', () => {
    const fn = vi.fn()
    const t = throttle(fn, 100)
    t(1)
    t(2)
    t.cancel()
    vi.advanceTimersByTime(100)
    expect(fn).toHaveBeenCalledTimes(1)
  })
})
