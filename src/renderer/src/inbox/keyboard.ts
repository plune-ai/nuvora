/**
 * Keyboard navigation for the message feed (#41) — and the arrow-key navigation left as a
 * follow-up by #32.4.
 *
 * Pure, so the two things that are easy to get wrong are testable: which row a keystroke moves to,
 * and whether a keystroke was meant for the feed at all rather than for something being typed into.
 */

/**
 * The id a move lands on, or null when there is nowhere to go.
 *
 * With nothing open, a move selects an end of the list rather than doing nothing — pressing Down
 * in a fresh feed should start at the top. Movement clamps at the ends instead of wrapping: a
 * wrapped list makes "how far down am I" unknowable by feel.
 */
export function moveFocus(ids: number[], current: number | null, delta: 1 | -1): number | null {
  if (ids.length === 0) return null
  if (current == null) return delta === 1 ? ids[0] : ids[ids.length - 1]
  const index = ids.indexOf(current)
  if (index === -1) return ids[0] // the open message left the feed — start over
  const next = index + delta
  if (next < 0 || next >= ids.length) return null // already at the end; stay put
  return ids[next]
}

/**
 * Is this event aimed at something the user is typing into?
 *
 * Every feed shortcut is a bare letter or arrow, so this guard is what keeps `r` from being
 * swallowed while writing a reply — without it, single-key shortcuts make every text field
 * unusable. Checked structurally (tag + contenteditable) rather than by tracking focus, so it
 * cannot fall out of step with the DOM.
 */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable ||
    // A dialog's controls belong to the dialog; the feed shouldn't act while a modal is up.
    target.closest('[role="dialog"]') !== null
  )
}

/** What a feed keystroke means, or null when it means nothing here. */
export type FeedAction = { kind: 'move'; delta: 1 | -1 } | { kind: 'open' } | { kind: 'reply' }

/**
 * Map a keystroke to a feed action. Arrows and `j`/`k` move (the pairing every mail and feed reader
 * shares), Enter opens, `r` replies. A modified keystroke is left alone — those belong to the OS
 * and the app's own accelerators.
 */
export function feedAction(
  key: string,
  modifiers: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } = {}
): FeedAction | null {
  if (modifiers.ctrlKey || modifiers.metaKey || modifiers.altKey) return null
  if (key === 'ArrowDown' || key === 'j') return { kind: 'move', delta: 1 }
  if (key === 'ArrowUp' || key === 'k') return { kind: 'move', delta: -1 }
  if (key === 'Enter') return { kind: 'open' }
  if (key === 'r') return { kind: 'reply' }
  return null
}
