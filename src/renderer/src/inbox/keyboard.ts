/**
 * Keyboard navigation primitives for the message feed (#41) — and the arrow-key navigation left as
 * a follow-up by #32.4.
 *
 * Which keystroke means what is the configurable scheme's job (`shortcuts.ts`, #42); what remains
 * here are the two decisions that don't depend on the scheme: which row a move lands on, and
 * whether a keystroke was meant for the feed at all rather than for something being typed into.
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
