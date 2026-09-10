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
  await page.screenshot({ path: 'app-screenshots/01-onboarding-picker-fixed.png', fullPage: true })
  console.log('Saved: 01-onboarding-picker-fixed.png')

  // Click on "Other mailbox" to go to manual form
  await page.click('text=Set up')
  await page.waitForTimeout(1500)

  await page.screenshot({ path: 'app-screenshots/02-onboarding-manual-fixed.png', fullPage: true })
  console.log('Saved: 02-onboarding-manual-fixed.png')

  await electronApp.close()
})()
