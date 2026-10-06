/**
 * Close-behavior preference (#280): what closing the main window does — quit the app
 * (the default, unchanged semantics) or hide to the tray. A renderer preference like the
 * keymap (#42) and theme (#56): localStorage here, pushed to main over
 * `shell:setCloseBehavior` (main can't read this storage).
 *
 * Pure decisions are exported for tests; the DOM/IPC writes are thin.
 */

export type CloseBehavior = 'quit' | 'tray'

const STORAGE_KEY = 'nv-close-behavior'

/** Read the stored preference; anything unknown falls back to 'quit'. */
export function loadCloseBehavior(storage: Pick<Storage, 'getItem'>): CloseBehavior {
  return storage.getItem(STORAGE_KEY) === 'tray' ? 'tray' : 'quit'
}

export function saveCloseBehavior(storage: Pick<Storage, 'setItem'>, value: CloseBehavior): void {
  storage.setItem(STORAGE_KEY, value)
}

/** The other state of the toggle. */
export function toggleCloseBehavior(current: CloseBehavior): CloseBehavior {
  return current === 'quit' ? 'tray' : 'quit'
}

/** The toggle's label — says what WILL happen on close, not just the mode name. */
export function closeBehaviorLabel(current: CloseBehavior): string {
  return current === 'tray' ? 'Close: to tray' : 'Close: quit'
}
