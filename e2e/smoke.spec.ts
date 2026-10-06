import { test, expect, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright-core'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * E2E smoke tests (#62): the app **boots**, shows the onboarding a new user sees, and
 * its shell preferences work. These are the tests the unit suite structurally cannot
 * be (no DOM there) — they catch the "renderer renders a white rectangle" class of
 * regression, plus broken preload wiring (`window.mailAPI` missing), which no unit
 * test can see.
 *
 * Every test launches Electron with a fresh throwaway userData dir — no real account,
 * no mail, no network.
 */

async function launchApp(): Promise<{ page: Page; cleanup: () => Promise<void> }> {
  const userData = mkdtempSync(join(tmpdir(), 'nuvora-e2e-'))
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      // Keep OAuth unconfigured so no real sign-in can start — the tests only touch
      // the offline shell. The userData redirect is honored by main (#62 hook).
      GOOGLE_OAUTH_CLIENT_ID: '',
      NUVORA_E2E_USER_DATA: userData
    }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return {
    page,
    cleanup: async () => {
      await app.close()
    }
  }
}

test.describe('app boot (#62)', () => {
  test('boots to the onboarding provider picker on a fresh profile', async () => {
    const { page, cleanup } = await launchApp()
    try {
      // A fresh profile has no accounts → the provider-first onboarding renders.
      await expect(page.locator('.provider-list')).toBeVisible()
      // The renderer↔preload bridge is wired: a typed API exists on the window.
      await expect(
        page.evaluate(() => typeof window.mailAPI?.listAccounts === 'function')
      ).resolves.toBe(true)
    } finally {
      await cleanup()
    }
  })

  test('theme toggle walks the cycle to dark on the document root (#56)', async () => {
    const { page, cleanup } = await launchApp()
    try {
      const toggle = page.locator('.onboarding__theme')
      await expect(toggle).toBeVisible()

      // The cycle is system → light → dark; walk it until the stored preference is
      // 'dark' (at most two clicks from any state), then the root must resolve dark.
      for (let i = 0; i < 3; i++) {
        const stored = await page.evaluate(() => window.localStorage.getItem('nv-theme'))
        if (stored === 'dark') break
        await toggle.click()
      }
      await expect(page.evaluate(() => window.localStorage.getItem('nv-theme'))).resolves.toBe(
        'dark'
      )
      await expect(page.evaluate(() => document.documentElement.dataset.theme)).resolves.toBe(
        'dark'
      )
    } finally {
      await cleanup()
    }
  })

  test('manual account form validates before anything is stored (#20)', async () => {
    const { page, cleanup } = await launchApp()
    try {
      // "Other mailbox" → the manual IMAP/SMTP form. Targeted by row label so the
      // Google/Microsoft rows (which would start a real OAuth flow) are never clicked.
      const otherRow = page.locator('.provider-row', { hasText: 'Other mailbox' })
      await otherRow.locator('.provider-row__action').click()
      await expect(page.locator('.onb-form')).toBeVisible()

      // Submit with nothing filled: validation errors render as data, nothing is stored.
      await page.locator('button[type="submit"]').click()
      await expect(page.locator('.onb-field__problem').first()).toBeVisible()
    } finally {
      await cleanup()
    }
  })
})
