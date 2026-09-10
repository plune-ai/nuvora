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
  page.on('console', (m) => console.log('[console]', m.type(), m.text()))
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await sleep(4000)

  const acc = await page.evaluate(() =>
    window.mailAPI
      .listAccounts()
      .then((a) => JSON.stringify(a))
      .catch((e) => 'ERR ' + e.message)
  )
  console.log('listAccounts →', acc)

  const onboarding = await page.locator('text=Set up').count()
  if (onboarding > 0) {
    console.log('ONBOARDING VISIBLE — aborting')
    await page.screenshot({ path: `${OUT}/debug-onboarding.png` })
    await app.close()
    process.exit(1)
  }

  await page.locator('button.sidebar__item', { hasText: 'Calendar' }).first().click()
  await sleep(2000)
  await page.screenshot({ path: `${OUT}/cal-week.png` })
  console.log('cal-week')

  await page.locator('.cal-seg__btn', { hasText: 'Month' }).click()
  await sleep(1500)
  await page.screenshot({ path: `${OUT}/cal-month.png` })
  console.log('cal-month')

  await page.locator('.cal-seg__btn', { hasText: 'Day' }).click()
  await sleep(1500)
  await page.screenshot({ path: `${OUT}/cal-day.png` })
  console.log('cal-day')

  await page.locator('.cal-seg__btn', { hasText: 'Week' }).click()
  await sleep(1000)
  await page.locator('button.cal-new').click()
  await sleep(1000)
  await page.screenshot({ path: `${OUT}/cal-editor.png` })
  console.log('cal-editor')
  await page.keyboard.press('Escape')
  await sleep(500)

  await page.locator('text=Design review').first().click()
  await sleep(1000)
  await page.screenshot({ path: `${OUT}/cal-details.png` })
  console.log('cal-details')
  await page.keyboard.press('Escape')
  await sleep(500)

  await page.evaluate("document.documentElement.dataset.theme = 'dark'")
  await sleep(1000)
  await page.screenshot({ path: `${OUT}/cal-week-dark.png` })
  console.log('cal-week-dark')

  await app.close()
  console.log('done')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
