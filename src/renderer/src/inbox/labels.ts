import type { InboxMessage, MailLabelsEvent } from '@shared/ipc'

/**
 * Patch a message list in place from a `mail:labels` push (#35): replace the label set of the one
 * row the event names, leaving every other row (and the order) untouched. Returns the same array
 * reference when the message isn't in the list, so an unrelated push causes no re-render.
 *
 * Used by both the inbox feed (InboxApp) and the reading pane's own thread copy (ThreadView), so a
 * single main-side push keeps every open view's chips in step without a refetch — the same pattern
 * as {@link applyFlagsEvent}, and generic for the same reason: a feed row carrying extras keeps them.
 */
export function applyLabelsEvent<T extends InboxMessage>(messages: T[], evt: MailLabelsEvent): T[] {
  const i = messages.findIndex((m) => m.id === evt.messageId)
  if (i === -1) return messages
  const next = messages.slice()
  next[i] = { ...next[i], labels: evt.labels }
  return next
}

/**
 * The account-catalog labels a message doesn't already carry — the add-picker's options (#35).
 * Case-sensitive set difference (Gmail label names are case-sensitive), preserving the catalog's
 * name order.
 */
export function addableLabels(catalog: string[], current: string[]): string[] {
  const has = new Set(current)
  return catalog.filter((name) => !has.has(name))
}
