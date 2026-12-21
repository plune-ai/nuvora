import { strict as assert } from 'node:assert'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright'

const executablePath = process.env.NUVORA_ELECTRON
if (!executablePath) throw new Error('Set NUVORA_ELECTRON to the local Electron executable')
const main = fileURLToPath(new URL('../rust/preview/main.cjs', import.meta.url))
const app = await _electron.launch({
  executablePath,
  args: [main],
  env: { ...process.env, NUVORA_DEMO_TEST: '1' }
})
try {
  const page = await app.firstWindow()
  const more = page.getByRole('button', { name: 'Load more' })
  await page.getByRole('button', { name: 'Design review' }).click()
  await page.getByText('Please review the new inbox layout.').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Roadmap notes' }).count(), 0)
  await more.click()
  await page.getByText('2 messages', { exact: true }).waitFor()
  assert.deepEqual(await page.locator('#messages button').allTextContents(), ['Design review', 'Roadmap notes'])
  assert.equal(await more.isVisible(), false)
  await page.getByText('Please review the new inbox layout.').waitFor()
  await page.getByRole('button', { name: 'Roadmap notes' }).click()
  await page.getByText('Bring the roadmap draft on Tuesday.').waitFor()
  await page.getByRole('searchbox').fill('Design')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await page.getByText('1 message', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Roadmap notes' }).count(), 0)
  await page.getByRole('button', { name: 'Design review' }).click()
  await page.getByText('Please review the new inbox layout.').waitFor()
  await page.getByRole('searchbox').fill('does-not-exist')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await page.getByText('No messages found.').waitFor()
  await page.getByRole('button', { name: 'Inbox', exact: true }).click()
  await page.getByText('1 message', { exact: true }).waitFor()
  await more.waitFor()
  assert.deepEqual(await page.locator('#messages button').allTextContents(), ['Design review'])
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
  console.log('PASS: paged Inbox, search, message body, empty results, reset and isolated renderer.')
} finally {
  await app.close()
}
