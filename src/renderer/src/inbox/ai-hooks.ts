import { useEffect, useState } from 'react'
import type { AiTextResult } from '@shared/ipc'

/** The state one AI affordance carries (#51/#52). */
export interface AiChipState {
  running: boolean
  text: string | null
  error: string | null
}

export function useAiAvailable(): boolean | null {
  const [available, setAvailable] = useState<boolean | null>(null)
  useEffect(() => {
    let active = true
    window.mailAPI
      .aiAvailable()
      .then((r) => {
        if (active) setAvailable(r.available)
      })
      .catch(() => {
        if (active) setAvailable(false)
      })
    return () => {
      active = false
    }
  }, [])
  return available
}

/** Convenience runner: flips the chip into its running state around an async call. */
export async function runAi(
  setState: (updater: (cur: AiChipState) => AiChipState) => void,
  run: () => Promise<AiTextResult>
): Promise<void> {
  setState((cur) => ({ ...cur, running: true, error: null }))
  try {
    const result = await run()
    setState((cur) => ({
      ...cur,
      running: false,
      text: result.ok ? result.text : cur.text,
      error: result.ok ? null : result.message
    }))
  } catch (e) {
    setState((cur) => ({ ...cur, running: false, error: String((e as Error)?.message ?? e) }))
  }
}
