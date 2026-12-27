import assert from 'node:assert/strict'
import { preview } from 'vite'
import { chromium } from 'playwright'

const server = await preview({ preview: { host: '127.0.0.1', port: 4450, open: false } })
const origin = server.resolvedUrls.local[0].replace(/\/$/, '')
const args = ['--enable-unsafe-swiftshader']
const browser = await chromium
  .launch({ channel: 'chrome', args })
  .catch(() => chromium.launch({ args }))

const pass = (name, detail = '') => console.log(`[PASS] ${name}${detail ? `: ${detail}` : ''}`)

async function openContext(viewport = { width: 1440, height: 900 }) {
  const context = await browser.newContext({
    viewport,
    timezoneId: 'Asia/Kolkata',
    acceptDownloads: true,
  })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  page.errors = []
  page.on('pageerror', (error) => page.errors.push(error.message))
  await page.route('https://maps.reclaim.city/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/octet-stream', body: Buffer.alloc(0) }),
  )
  await page.goto(origin, { waitUntil: 'domcontentloaded' })
  return page
}

try {
  // 1. Accessibility & Focus Management
  const page = await openContext()
  const trigger = page.getByRole('button', { name: 'Events Studio Admin' })
  await trigger.waitFor()
  await trigger.click()

  const dialog = page.getByRole('dialog', { name: 'Namma Radar Events Studio Admin Dashboard' })
  await dialog.waitFor({ state: 'visible' })
  // Focus should enter the dialog automatically (close button).
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    'Close Events Studio',
  )
  // Active nav item reports aria-current="page".
  assert.equal(
    await dialog.getByRole('button', { name: 'Overview', exact: true }).getAttribute('aria-current'),
    'page',
  )
  // Escape closes the dialog and restores focus back to the trigger button.
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    'Events Studio Admin',
  )
  pass('Accessibility: focus entry, aria-current, Escape close, and focus restoration')

  // 2. Full End-to-End Authoring -> Validation -> Download -> Re-import Diff -> Apply
  await trigger.click()
  await dialog.waitFor({ state: 'visible' })
  await dialog.getByRole('button', { name: /New Draft Event/i }).click()

  const idInput = dialog.getByLabel('Event ID')
  await idInput.fill('INVALID ID')
  assert.equal(await idInput.getAttribute('aria-invalid'), 'true')
  const describedBy = await idInput.getAttribute('aria-describedby')
  assert.ok(describedBy, 'invalid input should reference inline error via aria-describedby')
  await idInput.fill('ugadi-fest')
  await dialog.getByLabel('Event name').fill('Ugadi Celebration')
  assert.equal(await idInput.getAttribute('aria-invalid'), 'false')

  // Preview the newly created custom event in simulated time
  await dialog.getByRole('button', { name: /Live Preview/i }).click()
  await dialog.getByRole('button', { name: /Motion:/i }).click() // Toggle reduced motion
  await dialog.getByText(/Motion: Reduced/i).waitFor()

  // Export and verify downloaded events.json includes ugadi-fest
  await dialog.getByRole('button', { name: /Import \/ Export/i }).click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: /Download events\.json/i }).click(),
  ])
  const stream = await download.createReadStream()
  let downloadedJson = ''
  for await (const chunk of stream) downloadedJson += chunk.toString('utf8')
  const parsedDownload = JSON.parse(downloadedJson)
  assert.equal(parsedDownload.schema, 1)
  assert.ok(parsedDownload.events.some((e) => e.id === 'ugadi-fest'))
  pass('Full E2E flow: create custom event, validate, preview reduced-motion, and download valid events.json')

  // Reset draft, then re-import downloaded JSON and verify diff shows 1 added event
  await dialog.getByRole('button', { name: /^Reset$/i }).click()
  await dialog.getByLabel('Import events JSON').fill(downloadedJson)
  await dialog.getByRole('button', { name: /Validate & Preview/i }).click()
  await dialog.getByText('Added: 1').waitFor()
  await dialog.getByRole('button', { name: /Apply Imported Catalog/i }).click()
  await dialog.getByRole('button', { name: 'Overview', exact: true }).click()
  await dialog.getByText('Ugadi Celebration').first().waitFor()
  assert.deepEqual(page.errors, [])
  pass('Re-import diff preview and apply restores custom event cleanly')
  await page.context().close()

  // 3. Mobile responsive layout & zero horizontal overflow (390x844)
  const mobile = await openContext({ width: 390, height: 844 })
  await mobile.getByRole('button', { name: 'Events Studio Admin' }).click()
  const mobileDialog = mobile.getByRole('dialog', {
    name: 'Namma Radar Events Studio Admin Dashboard',
  })
  await mobileDialog.waitFor({ state: 'visible' })
  const tabList = mobileDialog.getByRole('tablist', { name: 'Events Studio sections' })
  await tabList.waitFor({ state: 'visible' })
  const overflows = await mobile.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  )
  assert.equal(overflows, false, 'mobile Events Studio must not overflow horizontally')
  assert.deepEqual(mobile.errors, [])
  pass('Mobile 390x844 layout renders accessible tablist with zero horizontal overflow')
  await mobile.context().close()

  // 4. Generic ?event=<id> URL override compatibility check
  const queryPage = await openContext()
  await queryPage.goto(`${origin}/?event=new-year`, { waitUntil: 'domcontentloaded' })
  const nyBtn = queryPage.getByRole('button', { name: 'New Year Mode' })
  await nyBtn.waitFor()
  assert.equal(await nyBtn.getAttribute('aria-pressed'), 'true')
  assert.deepEqual(queryPage.errors, [])
  pass('?event=new-year activates New Year Mode cleanly')
  await queryPage.context().close()
} finally {
  await browser.close()
  server.httpServer.close()
}
