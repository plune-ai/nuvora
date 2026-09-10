/* eslint-disable @typescript-eslint/no-require-imports */
const { _electron: electron } = require('playwright')
const path = require('path')

;(async () => {
  const electronPath = path.resolve('node_modules/electron/dist/electron.exe')
  const appPath = path.resolve('out/main/index.js')

  const electronApp = await electron.launch({
    executablePath: electronPath,
    args: [appPath]
  })

  const page = await electronApp.firstWindow()
  await page.setViewportSize({ width: 1440, height: 900 })

  // Wait for app to load
  await page.waitForTimeout(2000)

  // Screenshot onboarding picker
  await page.screenshot({ path: 'app-screenshots/01-onboarding-picker.png', fullPage: true })
  console.log('Saved: 01-onboarding-picker.png')

  // Click on "Other mailbox" to go to manual form
  await page.click('text=Other mailbox')
  await page.waitForTimeout(1500)

  await page.screenshot({ path: 'app-screenshots/02-onboarding-manual.png', fullPage: true })
  console.log('Saved: 02-onboarding-manual.png')

  // Go back
  await page.click('text=Back')
  await page.waitForTimeout(1000)

  // Click on Google
  await page.click('text=Google')
  await page.waitForTimeout(1000)

  // Cancel the OAuth flow (press Escape or look for cancel)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(1000)

  await page.screenshot({ path: 'app-screenshots/03-onboarding-oauth.png', fullPage: true })
  console.log('Saved: 03-onboarding-oauth.png')

  await electronApp.close()
})()
