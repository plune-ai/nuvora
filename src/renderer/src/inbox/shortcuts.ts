/**
 * The configurable shortcut scheme (#42).
 *
 * #41 mapped keystrokes to feed actions in code; this turns that mapping into data — a keymap the
 * user can change, stored per-scheme with a Gmail-like preset alongside the default.
 *
 * Pure: binding a key, resolving a keystroke, detecting a conflict and rendering the cheat-sheet
 * are all decisions, so they live here rather than in the component that listens for keydown.
 */

/** Everything the keyboard can do. The cheat-sheet is generated from this list, in this order. */
export const SHORTCUT_ACTIONS = [
  'moveDown',
  'moveUp',
  'open',
  'reply',
  'replyAll',
  'forward',
  'archive',
  'delete',
  'markRead',
  'star',
  'compose',
  'search',
  'nextAccount',
  'prevAccount',
  'help'
] as const

export type ShortcutAction = (typeof SHORTCUT_ACTIONS)[number]

/** A keymap binds each action to one key (`KeyboardEvent.key`), or to nothing. */
export type KeyMap = Partial<Record<ShortcutAction, string>>

/** Human labels for the cheat-sheet and the editor. */
export const ACTION_LABELS: Record<ShortcutAction, string> = {
  moveDown: 'Next message',
  moveUp: 'Previous message',
  open: 'Open message',
  reply: 'Reply',
  replyAll: 'Reply all',
  forward: 'Forward',
  archive: 'Archive',
  delete: 'Move to Trash',
  markRead: 'Toggle read',
  star: 'Toggle star',
  compose: 'New message',
  search: 'Search',
  nextAccount: 'Next account',
  prevAccount: 'Previous account',
  help: 'Keyboard shortcuts'
}

/**
 * The built-in scheme: arrow keys to move, and single letters that mostly match what mail clients
 * have converged on (`r`, `a`, `f`, `e`, `c`, `/`, `?`).
 */
export const DEFAULT_KEYMAP: KeyMap = {
  moveDown: 'ArrowDown',
  moveUp: 'ArrowUp',
  open: 'Enter',
  reply: 'r',
  replyAll: 'a',
  forward: 'f',
  archive: 'e',
  delete: '#',
  markRead: 'u',
  star: 's',
  compose: 'c',
  search: '/',
  nextAccount: ']',
  prevAccount: '[',
  help: '?'
}

/**
 * The Gmail-like preset. Gmail moves with `j`/`k`, opens with `o`, stars with `x` and toggles read
 * with `I`; everything else already matches, since Gmail's scheme is where most of these
 * conventions came from.
 */
export const GMAIL_KEYMAP: KeyMap = {
  ...DEFAULT_KEYMAP,
  moveDown: 'j',
  moveUp: 'k',
  open: 'o',
  markRead: 'I',
  star: 'x'
}

export const PRESETS: { id: string; name: string; keymap: KeyMap }[] = [
  { id: 'default', name: 'Nuvora', keymap: DEFAULT_KEYMAP },
  { id: 'gmail', name: 'Gmail-like', keymap: GMAIL_KEYMAP }
]

/**
 * Alternate bindings that always work, whatever the scheme says. Arrows and `j`/`k` both move in
 * every scheme, because a user who rebinds movement still expects arrows to walk a list — and a
 * scheme that can strand you with no way to move at all is a scheme that can lock you out.
 */
const ALWAYS: KeyMap = { moveDown: 'ArrowDown', moveUp: 'ArrowUp' }

/**
 * Which action a keystroke triggers, or null. A modified keystroke is never a shortcut — those
 * belong to the OS and the app's own accelerators.
 *
 * Matching is case-sensitive, so `I` and `i` are different bindings (Gmail relies on that).
 */
export function resolveAction(
  key: string,
  keymap: KeyMap,
  modifiers: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } = {}
): ShortcutAction | null {
  if (modifiers.ctrlKey || modifiers.metaKey || modifiers.altKey) return null
  for (const action of SHORTCUT_ACTIONS) {
    if (keymap[action] === key) return action
  }
  // The un-strandable fallbacks, only for keys the scheme didn't claim.
  for (const action of SHORTCUT_ACTIONS) {
    if (ALWAYS[action] === key && !Object.values(keymap).includes(key)) return action
  }
  return null
}

/** The action a key is already bound to, if any — what the editor warns about before rebinding. */
export function conflictFor(
  keymap: KeyMap,
  key: string,
  except: ShortcutAction
): ShortcutAction | null {
  for (const action of SHORTCUT_ACTIONS) {
    if (action !== except && keymap[action] === key) return action
  }
  return null
}

/**
 * Bind a key to an action, clearing whatever else held it — one key can't mean two things, and
 * silently leaving a duplicate would make the loser look broken rather than unbound.
 */
export function bindKey(keymap: KeyMap, action: ShortcutAction, key: string): KeyMap {
  const next: KeyMap = { ...keymap }
  const clash = conflictFor(keymap, key, action)
  if (clash) delete next[clash]
  next[action] = key
  return next
}

/** How a key reads in the cheat-sheet: `↓` beats `ArrowDown`, `Enter` stays as it is. */
export function keyLabel(key: string | undefined): string {
  if (!key) return '—'
  const named: Record<string, string> = {
    ArrowDown: '↓',
    ArrowUp: '↑',
    ArrowLeft: '←',
    ArrowRight: '→',
    Enter: 'Enter',
    ' ': 'Space',
    Escape: 'Esc'
  }
  return named[key] ?? key
}

const STORAGE_KEY = 'nuvora.keymap'

/**
 * Read the stored scheme, falling back to the default.
 *
 * `localStorage` rather than the database: a keymap is a renderer preference, not mail, so putting
 * it behind a migration, a DAO and an IPC channel would be infrastructure for a value the mail
 * process never reads. ponytail: move it into a settings table if preferences ever need to sync
 * between machines.
 *
 * Unknown or malformed entries are dropped rather than trusted — the value survives app upgrades
 * that rename actions, so a stale key must not resurrect a binding that no longer means anything.
 */
export function loadKeyMap(storage: Pick<Storage, 'getItem'>): KeyMap {
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_KEYMAP
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return DEFAULT_KEYMAP
    const entries = Object.entries(parsed as Record<string, unknown>).filter(
      (entry): entry is [ShortcutAction, string] =>
        (SHORTCUT_ACTIONS as readonly string[]).includes(entry[0]) &&
        typeof entry[1] === 'string' &&
        entry[1] !== ''
    )
    return entries.length > 0 ? Object.fromEntries(entries) : DEFAULT_KEYMAP
  } catch {
    return DEFAULT_KEYMAP
  }
}

/** Persist a scheme. A storage failure is ignored: a lost preference must not break the app. */
export function saveKeyMap(storage: Pick<Storage, 'setItem'>, keymap: KeyMap): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(keymap))
  } catch {
    // Quota or a disabled store — the scheme just won't persist past this session.
  }
}
