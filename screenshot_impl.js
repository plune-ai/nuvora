/* eslint-disable @typescript-eslint/no-require-imports */
const { chromium } = require('playwright-core')

;(async () => {
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })

  await page.goto(
    'file:///' + require('path').resolve('test-screenshots/invite-card.html').replace(/\\/g, '/')
  )
  await page.waitForTimeout(1000)

  await page.screenshot({ path: 'test-screenshots/invite-card-impl2.png', fullPage: true })
  console.log('Saved screenshot')

  await browser.close()
})()
