import assert from 'node:assert/strict'
import { preview } from 'vite'
import { chromium } from 'playwright'

const server = await preview({ preview: { host: '127.0.0.1', port: 4449, open: false } })
const origin = server.resolvedUrls.local[0].replace(/\/$/, '')
const args = ['--enable-unsafe-swiftshader']
const browser = await chromium
  .launch({ channel: 'chrome', args })
  .catch(() => chromium.launch({ args }))

const pass = (name, detail = '') => console.log(`[PASS] ${name}${detail ? `: ${detail}` : ''}`)

async function openPage(path = '/') {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    timezoneId: 'Asia/Kolkata',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  page.errors = []
  page.on('pageerror', (error) => page.errors.push(error.message))
  await page.route('https://maps.reclaim.city/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/octet-stream', body: Buffer.alloc(0) }),
  )
  await page.goto(origin + path, { waitUntil: 'domcontentloaded' })
  return page
}

try {
  // 1. Open Events Studio Admin Dashboard via sidebar button & inspect Overview
  const page = await openPage('/')
  await page.getByRole('button', { name: 'Events Studio Admin' }).waitFor()
  await page.getByRole('button', { name: 'Events Studio Admin' }).click()

  const dialog = page.getByRole('dialog', { name: 'Namma Radar Events Studio Admin Dashboard' })
  await dialog.waitFor({ state: 'visible' })
  await dialog.getByText('Christmas Mode').first().waitFor()
  await dialog.getByText('New Year Mode').first().waitFor()
  await dialog.getByText('Upcoming Event Schedule').waitFor()
  pass('Overview dashboard renders KPIs, Christmas & New Year cards, and upcoming schedule')

  // 2. Editor: trigger invalid timezone validation and verify Export is blocked
  await dialog.getByRole('button', { name: 'Editor', exact: true }).click()
  const tzInput = dialog.getByLabel('IANA timezone identifier')
  await tzInput.fill('Mars/Olympus')
  await dialog.getByText(/unknown IANA timezone/i).waitFor()

  await dialog.getByRole('button', { name: /Import \/ Export/i }).click()
  const downloadBtn = dialog.getByRole('button', { name: /Download events\.json/i })
  assert.equal(await downloadBtn.isDisabled(), true)
  pass('Inline validation detects invalid timezone and blocks export')

  // Fix timezone and confirm export re-enables
  await dialog.getByRole('button', { name: 'Editor', exact: true }).click()
  await tzInput.fill('Asia/Kolkata')
  await dialog.getByRole('button', { name: /Import \/ Export/i }).click()
  assert.equal(await downloadBtn.isDisabled(), false)
  pass('Export re-enables after resolving validation errors')

  // 3. Live Preview: simulated clock presets, timezone switch, cross-year transition, reset
  await dialog.getByRole('button', { name: /Live Preview/i }).click()
  await dialog.getByRole('button', { name: /Dec 25/i }).click()
  await dialog.getByText('Active: Christmas Mode').waitFor()
  assert.equal(
    await dialog.locator('[data-preview-stage="true"]').getAttribute('data-preview-active-event'),
    'christmas',
  )
  await dialog.getByRole('button', { name: /Jan 1/i }).click()
  await dialog.getByText('Active: New Year Mode').waitFor()
  assert.equal(
    await dialog.locator('[data-preview-stage="true"]').getAttribute('data-preview-active-event'),
    'new-year',
  )
  await dialog.getByLabel('Simulated timezone').selectOption('UTC')
  await dialog.getByRole('button', { name: /Reset to System Time/i }).click()
  pass('Live Preview simulates Christmas -> New Year cross-year transition and resets clock')

  // 4. Effects configuration panel
  await dialog.getByRole('button', { name: 'Effects', exact: true }).click()
  await dialog.getByText('Canvas 2D Particle Layers').waitFor()
  await dialog.getByText('Greeting Banner').waitFor()
  await dialog.getByText('Theme Tokens').waitFor()
  await dialog.getByText('Audio Playlist').waitFor()
  pass('Effects panel renders Canvas 2D, Greeting, Theme Tokens, and Audio Playlist sections')

  // 5. Import validation rejects malformed JSON
  await dialog.getByRole('button', { name: /Import \/ Export/i }).click()
  await dialog.getByLabel('Import events JSON').fill('{broken')
  await dialog.getByRole('button', { name: /Validate & Preview/i }).click()
  await dialog.getByText(/Import rejected/i).first().waitFor()
  pass('Import rejects malformed JSON with clear error feedback')

  // 6. Close dashboard and confirm existing Christmas Mode & storage key remain intact
  await dialog.getByRole('button', { name: 'Close Events Studio' }).click()
  await dialog.waitFor({ state: 'hidden' })
  const xmasBtn = page.getByRole('button', { name: 'Christmas Mode' })
  await xmasBtn.click()
  assert.equal(await xmasBtn.getAttribute('aria-pressed'), 'true')
  const stored = await page.evaluate(() => localStorage.getItem('bmtcradar-christmas'))
  assert.equal(stored, 'on')
  assert.deepEqual(page.errors, [])
  pass('Closing admin leaves Christmas Mode and bmtcradar-christmas storage unaffected')

  await page.context().close()

  // 7. Opening via ?admin=events query parameter
  const direct = await openPage('/?admin=events')
  await direct
    .getByRole('dialog', { name: 'Namma Radar Events Studio Admin Dashboard' })
    .waitFor({ state: 'visible' })
  assert.deepEqual(direct.errors, [])
  pass('Direct ?admin=events deep-link opens Events Studio Admin Dashboard')
  await direct.context().close()
} finally {
  await browser.close()
  server.httpServer.close()
}
