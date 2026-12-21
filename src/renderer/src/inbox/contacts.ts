import type { MailContact } from '@shared/ipc'

/**
 * Pure contact helpers (#40): the display name a contact shows, its avatar monogram, and the
 * recipient-field parsing the completion dropdown needs. The components around them are thin glue
 * (Vitest has no DOM here), so the decisions live where they can be unit-tested.
 */

/** What to call a contact: their name if we learned one, else the address itself. */
export function contactLabel(contact: Pick<MailContact, 'name' | 'email'>): string {
  return contact.name?.trim() || contact.email
}

/**
 * The avatar monogram: initials from a name ("Ada Lovelace" → "AL"), else the address's first
 * letter. Deliberately not Gravatar — that would send a hash of every correspondent's address to a
 * third party each time the list is opened, which is a poor trade in a local-first mail client.
 */
export function contactInitials(contact: Pick<MailContact, 'name' | 'email'>): string {
  const name = contact.name?.trim()
  if (name) {
    const parts = name.split(/\s+/).filter(Boolean)
    const initials = parts
      .slice(0, 2)
      .map((p) => p.charAt(0))
      .join('')
    if (initials) return initials.toUpperCase()
  }
  return contact.email.charAt(0).toUpperCase() || '?'
}

/** A contact as a recipient-field entry: `Ada Lovelace <ada@x.com>`, or the bare address. */
export function toRecipient(contact: Pick<MailContact, 'name' | 'email'>): string {
  const name = contact.name?.trim()
  return name ? `${name} <${contact.email}>` : contact.email
}

/**
 * Split a recipients field into the settled entries and the one being typed — the completion
 * dropdown queries on the last, and replacing it must leave the rest alone.
 *
 * Mirrors `parseRecipients`' separators (comma / semicolon / newline). A trailing separator means
 * the user finished an address, so the fragment is empty and everything before it is settled.
 */
export function splitRecipients(field: string): { settled: string[]; typing: string } {
  const parts = field.split(/[,;\n]/)
  const typing = parts[parts.length - 1] ?? ''
  return { settled: parts.slice(0, -1).map((p) => p.trim()), typing: typing.trim() }
}

/** Replace the fragment being typed with a chosen contact, keeping the settled entries. */
export function completeRecipients(
  field: string,
  contact: Pick<MailContact, 'name' | 'email'>
): string {
  const { settled } = splitRecipients(field)
  // A trailing ", " so the next address can be typed straight away.
  return [...settled.filter(Boolean), toRecipient(contact)].join(', ') + ', '
}

/** A contact's correspondence summary for the manager's row, or null when nothing is stored. */
export function contactStats(contact: MailContact): string | null {
  if (contact.messageCount === 0) return null
  return `${contact.messageCount} message${contact.messageCount === 1 ? '' : 's'}`
}
