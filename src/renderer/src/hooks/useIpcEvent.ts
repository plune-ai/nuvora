import { useEffect, useRef } from 'react'
import type { IpcEventMap } from '@shared/ipc'
import { throttle } from './throttle'

export interface UseIpcEventOptions {
  /** Coalesce bursts: deliver at most once per `throttleMs`, latest payload wins. */
  throttleMs?: number
}

/**
 * Subscribe to a typed push channel (#89) for the component's lifetime.
 *
 * The newest `handler` is always invoked — it is kept in a ref, so passing a fresh
 * inline function on every render neither re-subscribes nor goes stale. The listener
 * is wired once per `channel` / `throttleMs` and torn down — including any pending
 * throttled call — on unmount.
 *
 * @example
 *   useIpcEvent(IpcChannel.SyncProgress, setProgress, { throttleMs: 100 })
 */
export function useIpcEvent<C extends keyof IpcEventMap>(
  channel: C,
  handler: (payload: IpcEventMap[C]) => void,
  options: UseIpcEventOptions = {}
): void {
  const { throttleMs } = options
  const handlerRef = useRef(handler)
  // Keep the ref pointing at the newest handler without re-subscribing. Writing it in an
  // effect (not during render) satisfies react-hooks/refs; push events arrive async, so
  // the ref is always committed by the time one fires.
  useEffect(() => {
    handlerRef.current = handler
  })

  useEffect(() => {
    const deliver = (payload: IpcEventMap[C]): void => handlerRef.current(payload)
    const throttled = throttleMs ? throttle(deliver, throttleMs) : null
    const unsubscribe = window.mailAPI.on(channel, throttled ?? deliver)
    return () => {
      unsubscribe()
      throttled?.cancel()
    }
  }, [channel, throttleMs])
}
