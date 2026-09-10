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
  await page.waitForTimeout(3000)

  await page.screenshot({ path: 'app-screenshots/app.png', fullPage: true })
  console.log('Screenshot saved to app-screenshots/app.png')

  await electronApp.close()
})()
