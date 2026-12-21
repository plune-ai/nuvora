/**
 * Theme preference (#56): a renderer-side, three-state setting — `auto` follows
 * the OS, `light`/`dark` pin it. Storage is localStorage (a renderer preference
 * the mail process never reads — same ruling as the keymap, #42); the resolved
 * theme is applied as `data-theme` on the document root, which is what the CSS
 * token blocks key off (`:root[data-theme='dark']`).
 *
 * Pure decisions are exported for tests; `applyTheme` is the only DOM write — called once from
 * `main.tsx` before the first render, then again from App's `matchMedia` effect.
 */

export type ThemePreference = 'auto' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

const STORAGE_KEY = 'nv-theme'
const MIGRATION_KEY = 'nv-legacy-theme-initialized-v1'

/** Read the stored preference; anything unknown falls back to `auto`. */
export function loadThemePreference(storage: Pick<Storage, 'getItem'>): ThemePreference {
  const raw = storage.getItem(STORAGE_KEY)
  return raw === 'light' || raw === 'dark' ? raw : 'auto'
}

export function saveThemePreference(
  storage: Pick<Storage, 'setItem' | 'removeItem'>,
  preference: ThemePreference
): void {
  if (preference === 'auto') storage.removeItem(STORAGE_KEY)
  else storage.setItem(STORAGE_KEY, preference)
}

/**
 * Record the first Rust renderer startup even when there is no export.
 * A later legacy export must not replace an existing Rust choice (including system).
 */
export function importLegacyTheme(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  theme: unknown
): void {
  if (storage.getItem(MIGRATION_KEY) !== null) return
  if (storage.getItem(STORAGE_KEY) === null && (theme === 'light' || theme === 'dark')) {
    storage.setItem(STORAGE_KEY, theme)
  }
  storage.setItem(MIGRATION_KEY, '1')
}

/** Resolve a preference against the OS setting (`auto` → the system's answer). */
export function resolveTheme(preference: ThemePreference, systemDark: boolean): ResolvedTheme {
  if (preference === 'auto') return systemDark ? 'dark' : 'light'
  return preference
}

/** Apply the resolved theme to the document root — the CSS token blocks key off this. */
export function applyTheme(resolved: ResolvedTheme): void {
  document.documentElement.dataset.theme = resolved
}

/** The next preference in the toggle cycle: auto → light → dark → auto. */
export function nextPreference(current: ThemePreference): ThemePreference {
  return current === 'auto' ? 'light' : current === 'light' ? 'dark' : 'auto'
}

/** The toggle's label — sentence case, says what the mode does, not just its name. */
export function themeLabel(preference: ThemePreference): string {
  switch (preference) {
    case 'auto':
      return 'Theme: system'
    case 'light':
      return 'Theme: light'
    case 'dark':
      return 'Theme: dark'
  }
}

/**
 * The glyph the toggle wears, so the mode is legible without reading the label — the design's
 * monitor / sun / moon triple. Names are `icons.tsx` keys; the label still carries the meaning,
 * so the icon is never the only signal.
 */
export function themeIcon(preference: ThemePreference): 'monitor' | 'sun' | 'moon' {
  switch (preference) {
    case 'auto':
      return 'monitor'
    case 'light':
      return 'sun'
    case 'dark':
      return 'moon'
  }
}
