/**
 * Privacy Hub preferences (#54): per-message remote-image memory, and the trusted
 * senders allow-list.
 *
 * The default is set in the iframe CSP (#29): remote images are blocked until the
 * user opts in for a specific message. Two preferences extend that honestly:
 *
 * - **Per-message memory** (`shownFor`): a set of message ids where the user pressed
 *   "Show images" — re-opening the same message loads images at once instead of
 *   asking again. Message ids are local row ids; a re-synced duplicate has a new id
 *   and asks again, which is the safe direction.
 * - **Trusted senders** (`trusted`): addresses whose mail always loads images. Stored
 *   lowercase; matched case-insensitively.
 *
 * localStorage — a renderer preference like the keymap (#42) and theme (#56); the
 * mail process never reads it. All decisions are pure and unit-tested.
 */

const SHOWN_KEY = 'nv-privacy-shown'
const TRUSTED_KEY = 'nv-privacy-trusted'

function readSet(storage: Pick<Storage, 'getItem'>, key: string): Set<string> {
  const raw = storage.getItem(key) ?? ''
  return new Set(
    raw
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean)
  )
}

function writeSet(storage: Pick<Storage, 'setItem'>, key: string, values: Iterable<string>): void {
  storage.setItem(key, [...values].join(','))
}

// ---- per-message memory ----

/** Does this message already have its images remembered as shown? */
export function isShownFor(storage: Pick<Storage, 'getItem'>, messageId: number): boolean {
  return readSet(storage, SHOWN_KEY).has(String(messageId))
}

/** Remember "images shown" for this message. */
export function markShownFor(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  messageId: number
): void {
  const set = readSet(storage, SHOWN_KEY)
  set.add(String(messageId))
  writeSet(storage, SHOWN_KEY, set)
}

// ---- trusted senders ----

/** Is this sender trusted to always load images? Case-insensitive. */
export function isTrustedSender(
  storage: Pick<Storage, 'getItem'>,
  address: string | null
): boolean {
  if (!address) return false
  return readSet(storage, TRUSTED_KEY).has(address.toLowerCase())
}

/** Trust a sender; idempotent. Lowercased on the way in. */
export function trustSender(storage: Pick<Storage, 'getItem' | 'setItem'>, address: string): void {
  const cleaned = address.trim().toLowerCase()
  if (!cleaned) return
  const set = readSet(storage, TRUSTED_KEY)
  set.add(cleaned)
  writeSet(storage, TRUSTED_KEY, set)
}

/** Revoke a sender's trust. */
export function untrustSender(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  address: string
): void {
  const set = readSet(storage, TRUSTED_KEY)
  set.delete(address.trim().toLowerCase())
  writeSet(storage, TRUSTED_KEY, set)
}

/** The trusted list, sorted — the settings surface reads it. */
export function listTrusted(storage: Pick<Storage, 'getItem'>): string[] {
  return [...readSet(storage, TRUSTED_KEY)].sort()
}
