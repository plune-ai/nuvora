import { describe, expect, it } from 'vitest'

import {
  closeBehaviorLabel,
  loadCloseBehavior,
  saveCloseBehavior,
  toggleCloseBehavior
} from '../src/renderer/src/inbox/close-behavior'

describe('close behavior preference (#280)', () => {
  it('toggles between quit and tray', () => {
    expect(toggleCloseBehavior('quit')).toBe('tray')
    expect(toggleCloseBehavior('tray')).toBe('quit')
  })

  it('persists the preference and falls back to quit for unknown values', () => {
    const storage = fakeStorage()
    saveCloseBehavior(storage, 'tray')
    expect(loadCloseBehavior(storage)).toBe('tray')
    storage.setItem('nv-close-behavior', 'minimize')
    expect(loadCloseBehavior(storage)).toBe('quit') // unknown → the safe default
    expect(loadCloseBehavior(fakeStorage())).toBe('quit') // nothing stored → quit
  })

  it('labels the toggle by what WILL happen on close', () => {
    expect(closeBehaviorLabel('quit')).toBe('Close: quit')
    expect(closeBehaviorLabel('tray')).toBe('Close: to tray')
  })
})

function fakeStorage(): {
  getItem: (k: string) => string | null
  setItem: (k: string, v: string) => void
} {
  const data = new Map<string, string>()
  return {
    getItem: (k: string): string | null => data.get(k) ?? null,
    setItem: (k: string, v: string): void => void data.set(k, v)
  }
}
