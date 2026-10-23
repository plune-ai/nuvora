import Icon from './icons'
import { type AiChipState } from './ai-hooks'

/**
 * The AI affordances' shared state (#51/#52): availability, and the loading/result
 * states of one ✨ call. Violet is reserved for AI by the design system — the
 * `sparkles` glyph and the `.ai-chip` styling are the only places it appears.
 *
 * `aiAvailable()` is asked once per mount: without a usable config the affordances
 * don't render at all (the AI simply doesn't exist for that install), and every
 * failure from the provider is shown as plain text in place.
 */

export type { AiChipState } from './ai-hooks'

/** The ✨ action button. Hidden while availability is unknown; absent when unavailable. */
export function AiChip({
  available,
  running,
  label,
  onClick
}: {
  available: boolean | null
  running: boolean
  label: string
  onClick: () => void
}): React.JSX.Element | null {
  if (available === null) return null // the availability probe hasn't landed yet
  if (!available) return null // no AI config — the affordance doesn't exist
  return (
    <button type="button" className="ai-chip" disabled={running} onClick={onClick}>
      <Icon name="sparkles" size={13} />
      {running ? 'Thinking…' : label}
    </button>
  )
}

/** The generated text block under the chip. */
export function AiBlock({ state }: { state: AiChipState }): React.JSX.Element | null {
  if (state.running) return null
  if (state.error) {
    return (
      <p className="ai-block ai-block--error" role="alert">
        {state.error}
      </p>
    )
  }
  if (state.text == null) return null
  return <div className="ai-block">{state.text}</div>
}
