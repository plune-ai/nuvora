/**
 * Reply / forward addressing context (#158).
 *
 * The local store keeps only `from` + a `to` snapshot per message (schema 001), so Reply / Reply
 * All need the original's `cc` and `reply-to` fetched fresh from its IMAP ENVELOPE. This module is
 * the pure mapping — a fetched envelope (with the stored row as fallback) → {@link ReplyContext};
 * the connection + fetch IO is the sync manager's `fetchReplyContext`, which mirrors `fetchBody`.
 * Recipient calculation, subject prefixing and quoting are the renderer's pure job (`inbox/reply.ts`).
 */
import type { EmailAddress, ReplyContext } from '@shared/ipc'
import type { Account, Message } from '@main/db/models'

/** One address as imapflow returns it in an ENVELOPE (both fields optional). */
export interface EnvelopeAddress {
  name?: string
  address?: string
}

/** The ENVELOPE address groups this module reads; imapflow's `MessageEnvelopeObject` satisfies it. */
export interface MessageEnvelope {
  from?: EnvelopeAddress[]
  replyTo?: EnvelopeAddress[]
  to?: EnvelopeAddress[]
  cc?: EnvelopeAddress[]
  /** Present in the ENVELOPE for a stored draft (its Bcc header is kept); stripped for received mail (#159). */
  bcc?: EnvelopeAddress[]
}

/** The one-message ENVELOPE fetch the manager runs; `ImapFlow` satisfies it structurally. */
export interface EnvelopeClient {
  fetchOne(
    seq: number,
    query: { envelope: true },
    options: { uid: true }
  ): Promise<{ envelope?: MessageEnvelope } | false>
}

/** FETCH query for one message's ENVELOPE — addresses + threading headers only, no body download. */
export const REPLY_ENVELOPE_QUERY = { envelope: true } as const

/** Map envelope address entries to {@link EmailAddress}, dropping any without an address. */
export function toEmailAddresses(list: EnvelopeAddress[] | undefined): EmailAddress[] {
  if (!list) return []
  const out: EmailAddress[] = []
  for (const a of list) {
    if (a.address) out.push({ name: a.name?.trim() || null, address: a.address })
  }
  return out
}

/** Parse the stored `to_addresses` JSON snapshot ({name?,address?}[]) — best-effort, [] on any fault. */
export function parseToSnapshot(json: string | null): EmailAddress[] {
  if (!json) return []
  try {
    const parsed: unknown = JSON.parse(json)
    return Array.isArray(parsed) ? toEmailAddresses(parsed as EnvelopeAddress[]) : []
  } catch {
    return []
  }
}

/**
 * Merge a fetched ENVELOPE with the stored message row into a {@link ReplyContext}.
 *
 * `envelope` is null when the fresh dofetch couldn't run (offline / no server UID): `from` and `to`
 * then fall back to the stored row (`from_*`, the `to_addresses` snapshot) while `cc` / `replyTo`
 * come back empty — a degraded but usable reply (missing only the original Cc). The threading fields
 * (`messageId`, `references`) and the quoted `bodyText` always come from the local row.
 */
export function mergeReplyContext(
  message: Message,
  account: Account,
  envelope: MessageEnvelope | null
): ReplyContext {
  const envFrom = toEmailAddresses(envelope?.from)
  const dbFrom: EmailAddress[] = message.from_address
    ? [{ name: message.from_name?.trim() || null, address: message.from_address }]
    : []
  const envTo = toEmailAddresses(envelope?.to)
  return {
    accountId: account.id,
    accountEmail: account.email,
    from: envFrom.length > 0 ? envFrom : dbFrom,
    replyTo: toEmailAddresses(envelope?.replyTo),
    to: envTo.length > 0 ? envTo : parseToSnapshot(message.to_addresses),
    cc: toEmailAddresses(envelope?.cc),
    // Only a stored draft carries Bcc in its envelope; empty otherwise. Lets a resumed draft keep
    // its Bcc (#159) — the reply logic (#158) ignores this field, replies never Bcc.
    bcc: toEmailAddresses(envelope?.bcc),
    subject: message.subject,
    date: message.date,
    messageId: message.message_id,
    references: message.reference_ids,
    bodyText: message.body_text
  }
}
