import { defineConfig } from '@playwright/test'

/**
 * E2E config (#62): Electron smoke tests via Playwright's `_electron` launcher.
 *
 * The app under test boots with a **fresh, throwaway userData directory** (see the
 * helper in smoke.spec.ts) — no real account, no network; the onboarding screen is
 * the first thing a user (and a test) sees. `test:e2e` runs headed-less electron via
 * xvfb on Linux CI (see the `e2e` job in ci.yml); locally it opens a real window.
 *
 * Kept separate from the Vitest unit suite on purpose: different runtime (a full
 * Electron app vs pure modules), different speed budget, different failure mode.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  // Electron tests don't parallelize well (each launches an app instance with its own
  // userData dir); workers stay at 1 for determinism.
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'list' : 'list',
  use: {
    trace: 'retain-on-failure'
  }
})
