import type { EmailAddress, ReplyContext } from '@shared/ipc'
import { emptyDraft, type ComposeDraft } from './compose'

/**
 * Pure reply / reply-all / forward logic (#158): turn a message's {@link ReplyContext} (fetched by
 * the main process) into a prefilled {@link ComposeDraft}. Kept out of the composer component so the
 * recipient math, subject prefixing, quoting and RFC 5322 threading are all unit-tested (the
 * renderer has no DOM under Vitest). The composer just opens with the draft this returns.
 */

export type ReplyMode = 'reply' | 'replyAll' | 'forward'

/** The composer dialog title for a given reply mode. */
export function replyTitle(mode: ReplyMode): string {
  if (mode === 'reply') return 'Reply'
  if (mode === 'replyAll') return 'Reply all'
  return 'Forward'
}

/** Leading `Re:` prefixes to collapse before adding one back (case-insensitive, repeatable). */
const RE_PREFIX = /^\s*re:\s*/i
/** Leading `Fwd:` / `Fw:` / `Forward:` prefixes to collapse on a forward. */
const FWD_PREFIX = /^\s*(?:fwd?|forward):\s*/i

/** Render one address as `Name <addr>`, or bare `addr` when there's no display name — or when the
 *  name holds a `,` `;` or newline, which the composer's naive recipient split would break on. */
function formatAddress(a: EmailAddress): string {
  if (a.name && !/[,;\n]/.test(a.name)) return `${a.name} <${a.address}>`
  return a.address
}

/** Join addresses into the comma-separated string the composer's To/Cc fields hold. */
function formatAddressList(list: EmailAddress[]): string {
  return list.map(formatAddress).join(', ')
}

/** Strip every leading occurrence of `re` from `s` so `Re: Re: x` collapses to `x`. */
function stripLeading(s: string, re: RegExp): string {
  let out = s
  let prev: string
  do {
    prev = out
    out = out.replace(re, '')
  } while (out !== prev)
  return out
}

/**
 * Build the reply/forward subject. A reply collapses leading `Re:` and re-adds one (keeping any
 * inner `Fwd:` — Gmail's "Re: Fwd: …"); a forward does the mirror with `Fwd:`.
 */
export function replySubject(subject: string | null, mode: ReplyMode): string {
  const base = subject?.trim() ?? ''
  if (mode === 'forward') return `Fwd: ${stripLeading(base, FWD_PREFIX)}`
  return `Re: ${stripLeading(base, RE_PREFIX)}`
}

/**
 * Recipients for a reply. `to` is the original's Reply-To when set, else its From (the RFC 5322
 * intent). Reply-All additionally Cc's everyone else on the original (To + Cc) minus the sending
 * account and anyone already in `to`, deduped by address. Reply and Forward add no Cc.
 */
export function replyRecipients(
  ctx: ReplyContext,
  mode: ReplyMode
): { to: EmailAddress[]; cc: EmailAddress[] } {
  const to = ctx.replyTo.length > 0 ? ctx.replyTo : ctx.from
  if (mode !== 'replyAll') return { to, cc: [] }

  const self = ctx.accountEmail.toLowerCase()
  const already = new Set(to.map((a) => a.address.toLowerCase()))
  const cc: EmailAddress[] = []
  for (const a of [...ctx.to, ...ctx.cc]) {
    const key = a.address.toLowerCase()
    if (key === self || already.has(key)) continue
    already.add(key) // also dedupes within the combined To+Cc list
    cc.push(a)
  }
  return { to, cc }
}

/**
 * The `In-Reply-To` / `References` pair for a reply (#158). Per RFC 5322 the reply's References is
 * the original's References chain with the original's own Message-ID appended, and In-Reply-To is
 * that Message-ID. Returns empty strings when the original had no Message-ID (nothing to thread on).
 */
export function replyThreading(ctx: ReplyContext): { inReplyTo: string; references: string } {
  const id = ctx.messageId ?? ''
  const chain = [ctx.references?.trim(), id].filter((s): s is string => !!s)
  return { inReplyTo: id, references: chain.join(' ') }
}

/** Prefix every line of the quoted original with `> ` (RFC 3676-style plain-text quoting). */
function quoteLines(text: string): string {
  return text
    .split('\n')
    .map((line) => (line.length > 0 ? `> ${line}` : '>'))
    .join('\n')
}

/**
 * A deterministic UTC date stamp for the quote attribution / forward header.
 * ponytail: UTC (`toUTCString`), not the user's locale/timezone — unambiguous and test-stable;
 * localize only if users ask.
 */
function formatQuoteDate(ms: number): string {
  return new Date(ms).toUTCString()
}

/** `Name <addr>` list for a quote/forward header line; `(unknown sender)` when empty. */
function headerAddresses(list: EmailAddress[]): string {
  return list.length > 0 ? formatAddressList(list) : '(unknown sender)'
}

/** The quoted body for a reply: a blank editing area, an attribution line, then the `>`-quoted original. */
function quotedReplyBody(ctx: ReplyContext): string {
  const who = headerAddresses(ctx.from)
  const attribution =
    ctx.date != null ? `On ${formatQuoteDate(ctx.date)}, ${who} wrote:` : `${who} wrote:`
  return `\n\n${attribution}\n${quoteLines(ctx.bodyText ?? '')}`
}

/** The quoted body for a forward: a blank editing area, then a forwarded-message header + original. */
function forwardedBody(ctx: ReplyContext): string {
  const lines = [
    '',
    '',
    '---------- Forwarded message ----------',
    `From: ${headerAddresses(ctx.from)}`
  ]
  if (ctx.date != null) lines.push(`Date: ${formatQuoteDate(ctx.date)}`)
  lines.push(`Subject: ${ctx.subject ?? ''}`)
  if (ctx.to.length > 0) lines.push(`To: ${formatAddressList(ctx.to)}`)
  if (ctx.cc.length > 0) lines.push(`Cc: ${formatAddressList(ctx.cc)}`)
  lines.push('', ctx.bodyText ?? '')
  return lines.join('\n')
}

/**
 * Build the prefilled draft for a Reply / Reply All / Forward off a message's {@link ReplyContext}.
 * The sending account defaults to the one that holds the original (`ctx.accountId`). A forward starts
 * a *new* thread — no recipients (the user addresses it) and no threading headers; a reply carries
 * the computed recipients plus the `In-Reply-To` / `References` chain.
 *
 * ponytail: the quoted/forwarded body is the original's plain text only — an HTML-only message
 * quotes empty, and a forward does not re-attach the original's attachments. Add both when a user
 * hits it; a broken quote is still an editable draft.
 */
export function buildReplyDraft(ctx: ReplyContext, mode: ReplyMode): ComposeDraft {
  const draft = emptyDraft(ctx.accountId)
  draft.subject = replySubject(ctx.subject, mode)

  if (mode === 'forward') {
    draft.body = forwardedBody(ctx)
    return draft
  }

  const { to, cc } = replyRecipients(ctx, mode)
  draft.to = formatAddressList(to)
  draft.cc = formatAddressList(cc)
  draft.body = quotedReplyBody(ctx)
  const { inReplyTo, references } = replyThreading(ctx)
  if (inReplyTo) draft.inReplyTo = inReplyTo
  if (references) draft.references = references
  return draft
}

/**
 * Build a {@link ComposeDraft} to *resume editing* a stored draft (#159) — the inverse of
 * {@link buildReplyDraft}: no subject prefixing, no quoting, no threading headers. The draft's own
 * To / Cc / Bcc (from its dofetched ENVELOPE — Bcc survives because the APPEND kept it) plus its
 * subject and body are restored verbatim into the composer. `bodyText` is the freshly-fetched body
 * (main's on-open fetch); attachments are not restored yet (ponytail: re-attach on resume is a
 * follow-up — the body and recipients are the draft's substance).
 */
export function draftFromContext(ctx: ReplyContext, bodyText: string | null): ComposeDraft {
  const draft = emptyDraft(ctx.accountId)
  draft.to = formatAddressList(ctx.to)
  draft.cc = formatAddressList(ctx.cc)
  draft.bcc = formatAddressList(ctx.bcc)
  draft.subject = ctx.subject ?? ''
  draft.body = bodyText ?? ''
  return draft
}
