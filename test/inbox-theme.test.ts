import { describe, expect, it } from 'vitest'

import {
  importLegacyTheme,
  loadThemePreference,
  nextPreference,
  resolveTheme,
  saveThemePreference,
  themeIcon,
  themeLabel
} from '../src/renderer/src/inbox/theme'

/** A localStorage-shaped fake over a Map. */
function fakeStorage(): {
  getItem: (k: string) => string | null
  setItem: (k: string, v: string) => void
  removeItem: (k: string) => void
} {
  const data = new Map<string, string>()
  return {
    getItem: (k: string): string | null => data.get(k) ?? null,
    setItem: (k: string, v: string): void => void data.set(k, v),
    removeItem: (k: string): void => void data.delete(k)
  }
}

describe('theme preference (#56)', () => {
  it('cycles system → light → dark → system', () => {
    expect(nextPreference('auto')).toBe('light')
    expect(nextPreference('light')).toBe('dark')
    expect(nextPreference('dark')).toBe('auto')
  })

  it('resolves auto against the OS; light/dark pin it', () => {
    expect(resolveTheme('auto', true)).toBe('dark')
    expect(resolveTheme('auto', false)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('light', true)).toBe('light')
  })

  it('persists the preference and falls back to system for unknown values', () => {
    const storage = fakeStorage()
    saveThemePreference(storage, 'dark')
    expect(loadThemePreference(storage)).toBe('dark')
    saveThemePreference(storage, 'auto')
    expect(loadThemePreference(storage)).toBe('auto') // removed — the system default
    storage.setItem('nv-theme', 'hot-pink')
    expect(loadThemePreference(storage)).toBe('auto') // unknown value → system
  })

  it('imports only a valid initial theme and does not undo a later system choice', () => {
    const storage = fakeStorage()
    importLegacyTheme(storage, 'dark')
    expect(loadThemePreference(storage)).toBe('dark')
    saveThemePreference(storage, 'auto')
    importLegacyTheme(storage, 'dark')
    expect(loadThemePreference(storage)).toBe('auto')
  })

  it('keeps a saved Rust preference and rejects unknown legacy values', () => {
    const existing = fakeStorage()
    saveThemePreference(existing, 'light')
    importLegacyTheme(existing, 'dark')
    expect(loadThemePreference(existing)).toBe('light')
    const fresh = fakeStorage()
    importLegacyTheme(fresh, '<script>')
    expect(loadThemePreference(fresh)).toBe('auto')
    importLegacyTheme(fresh, 'light')
    expect(loadThemePreference(fresh)).toBe('auto')
  })

  it('labels the toggle in sentence case', () => {
    expect(themeLabel('auto')).toBe('Theme: system')
    expect(themeLabel('light')).toBe('Theme: light')
    expect(themeLabel('dark')).toBe('Theme: dark')
  })

  it('wears the glyph of the mode it is in', () => {
    expect(themeIcon('auto')).toBe('monitor')
    expect(themeIcon('light')).toBe('sun')
    expect(themeIcon('dark')).toBe('moon')
  })
})
