/* eslint-disable @typescript-eslint/no-require-imports */
const path = require('path')
const { _electron: electron } = require('playwright')

const OUT = 'app-screenshots'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const app = await electron.launch({
    executablePath: path.resolve('node_modules/electron/dist/electron.exe'),
    args: [path.resolve('out/main/index.js')]
  })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await sleep(4000)

  await page.locator('button.sidebar__item', { hasText: 'Accounts…' }).first().click()
  await sleep(1200)
  await page.screenshot({ path: `${OUT}/accounts-healthy.png` })
  console.log('accounts-healthy')

  await app.close()
  console.log('done')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
