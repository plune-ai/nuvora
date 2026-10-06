/**
 * The message-window route (#97): the hash a popped-out window is opened with.
 * A pure module of its own so both the entry point (main.tsx) and the window
 * component import it without tripping react-refresh (component files export
 * components only).
 */

/** Parse the `#message=<id>` route; null when the hash isn't exactly that. */
export function messageIdFromHash(hash: string): number | null {
  const match = /^#message=(\d+)$/.exec(hash)
  return match ? Number(match[1]) : null
}
