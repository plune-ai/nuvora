/**
 * Pure routing table for the onboarding provider picker (#136).
 *
 * The picker's *decision* logic — which provider maps to which onboarding action —
 * lives here as a plain function so it's unit-testable without a DOM (the renderer has
 * no React test env). Same shape as #25's AuthProvider: side effects at the edge, the
 * branching logic in a pure centre.
 */
export type ProviderId = 'google' | 'microsoft' | 'yahoo' | 'exchange' | 'other'

export interface ProviderRow {
  id: ProviderId
  label: string
  /** false → shown but disabled with a "coming soon" hint. */
  enabled: boolean
}

export type PickerAction =
  | { kind: 'oauth'; start: 'google' | 'microsoft' }
  | { kind: 'manual' }
  | { kind: 'disabled'; issue: number }

/** Rows in display order; mirrors the competitor's Choose-account list. */
export const PROVIDERS: readonly ProviderRow[] = [
  { id: 'google', label: 'Google', enabled: true },
  { id: 'microsoft', label: 'Microsoft', enabled: true },
  { id: 'yahoo', label: 'Yahoo', enabled: false },
  { id: 'exchange', label: 'Exchange', enabled: false },
  { id: 'other', label: 'Other / Import', enabled: true }
]

/** Map a chosen provider to the onboarding action the shell should take. */
export function actionFor(id: ProviderId): PickerAction {
  switch (id) {
    case 'google':
      return { kind: 'oauth', start: 'google' }
    case 'microsoft':
      return { kind: 'oauth', start: 'microsoft' }
    case 'other':
      return { kind: 'manual' }
    case 'yahoo':
      return { kind: 'disabled', issue: 23 }
    case 'exchange':
      return { kind: 'disabled', issue: 92 }
  }
}
