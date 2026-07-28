import type { InboxMessage, MailFlagsEvent } from '@shared/ipc'

/**
 * Patch the feed in place from a `mail:flags` push (#32): update the read/star state of the one row
 * the event names, leaving every other row (and the list order) untouched. Returns the same array
 * reference when the message isn't in the current feed, so an unrelated push causes no re-render.
 *
 * This keeps a flag toggle instant and local instead of refetching the whole feed the way a
 * sync-driven change does — the change already happened in main, this just mirrors it in the list.
 *
 * Generic over the row type so a feed carrying extras (a search `highlight`, a `snoozeUntil`)
 * keeps them through the patch instead of being widened back to a plain {@link InboxMessage}.
 */
export function applyFlagsEvent<T extends InboxMessage>(messages: T[], evt: MailFlagsEvent): T[] {
  const i = messages.findIndex((m) => m.id === evt.messageId)
  if (i === -1) return messages
  const next = messages.slice()
  next[i] = { ...next[i], seen: evt.seen, flagged: evt.flagged }
  return next
}
