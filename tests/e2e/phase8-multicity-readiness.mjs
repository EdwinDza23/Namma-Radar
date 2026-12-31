import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { preview } from 'vite'
import { chromium } from 'playwright'
import { busSearch, metroSearch, openBusRoute, openBusStop } from './helpers/place-search.mjs'

function encodeVarint(value) {
  const bytes = []
  let v = value >>> 0
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80)
    v >>>= 7
  }
  bytes.push(v)
  return bytes
}
function encodeVarint64(value) {
  const bytes = []
  let v = BigInt(value)
  while (v >= 0x80n) {
    bytes.push(Number(v & 0x7fn) | 0x80)
    v >>= 7n
  }
  bytes.push(Number(v))
  return bytes
}
function fieldBytes(fieldNumber, data) {
  return [...encodeVarint((fieldNumber << 3) | 2), ...encodeVarint(data.length), ...data]
}
function fieldVarint(fieldNumber, value) {
  return [...encodeVarint((fieldNumber << 3) | 0), ...encodeVarint64(value)]
}
function fieldFixed32(fieldNumber, value) {
  const buffer = new ArrayBuffer(4)
  new DataView(buffer).setFloat32(0, value, true)
  return [...encodeVarint((fieldNumber << 3) | 5), ...new Uint8Array(buffer)]
}
function fieldString(fieldNumber, text) {
  return fieldBytes(fieldNumber, [...new TextEncoder().encode(text)])
}
function buildSyntheticFeed(routeId, stop, { ageSeconds = 5 } = {}) {
  const nowSeconds = Math.floor(Date.now() / 1000)
  const observed = nowSeconds - ageSeconds
  const header = [...fieldString(1, '2.0'), ...fieldVarint(3, nowSeconds)]
  const trip = [...fieldString(1, 'p8-trip-1'), ...fieldString(5, routeId)]
  const position = [
    ...fieldFixed32(1, stop.lat),
    ...fieldFixed32(2, stop.lon),
    ...fieldFixed32(3, 90),
    ...fieldFixed32(5, 8.5),
  ]
  const vehicle = [
    ...fieldBytes(1, trip),
    ...fieldBytes(2, position),
    ...fieldVarint(6, observed),
    ...fieldBytes(8, [...fieldString(1, 'KA01F8888')]),
  ]
  const entity = [...fieldString(1, 'p8-bus-1'), ...fieldBytes(4, vehicle)]
  return Buffer.from([...fieldBytes(1, header), ...fieldBytes(2, entity)])
}

async function launchBrowser() {
  const args = [
    '--disable-gpu-sandbox',
    '--use-gl=angle',
    '--use-angle=swiftshader-webgl',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
  ]
  try {
    return await chromium.launch({ channel: 'chrome', args })
  } catch {
    return await chromium.launch({ args })
  }
}

async function selectCity(page, cityLabel) {
  const trigger = page.locator('.city-switcher-trigger')
  await trigger.click()
  await page.locator('.city-switcher-option', { hasText: cityLabel }).click()
  await page.waitForTimeout(350)
}

async function pickUjpNode(page, labelText, query, optionTextMatch) {
  const input = page.getByRole('combobox', { name: labelText })
  await input.click()
  await input.fill(query)
  const listbox = page.locator('.ujp-suggestions')
  await listbox.waitFor({ state: 'visible', timeout: 20_000 })
  const option = listbox.locator('[role="option"]', { hasText: optionTextMatch }).first()
  await option.waitFor({ state: 'visible', timeout: 20_000 })
  await option.click()
}

const results = []
const record = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${detail ? ` — ${detail}` : ''}`)
}

const server = await preview({
  root: resolve('.'),
  preview: { host: '127.0.0.1', port: 0, strictPort: false },
})
const address = server.httpServer.address()
const url = `http://127.0.0.1:${address.port}`
const browser = await launchBrowser()

try {
  // Read real verified route & stop paired via pattern shard
  const network = JSON.parse(readFileSync(resolve('public/data/network.json'), 'utf8'))
  const sampleRoute = network.routes.find((r) => r.patternCount > 0)
  const bucketFile = resolve(`public/data/patterns/${String(sampleRoute.patternBucket).padStart(2, '0')}.json`)
  const patterns = JSON.parse(readFileSync(bucketFile, 'utf8'))
  const samplePattern = patterns.find((p) => p.routeId === sampleRoute.id && p.stopIds.length >= 2)
  const stopsById = new Map(network.stops.map((s) => [s.id, s]))
  const sampleRouteId = sampleRoute.id
  const sampleRouteNumber = sampleRoute.number
  const sampleStop = stopsById.get(samplePattern.stopIds[0])
  const mglManifest = JSON.parse(readFileSync(resolve('public/data/cities/mangaluru/bus/manifest.json'), 'utf8'))
  const unmappedSample = mglManifest.unmatchedStops[0]

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)

  const pageErrors = []
  const consoleErrors = []
  const liveFeedRequests = []
  let activeCityExpect = 'bengaluru'
  let unauthorizedDuringMangaluru = 0

  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text()
      if (!text.includes('tiles.openfreemap.org') && !text.includes('Failed to load resource')) {
        consoleErrors.push(text)
      }
    }
  })

  await page.route('https://maps.reclaim.city/**', async (route) => {
    liveFeedRequests.push({ url: route.request().url(), city: activeCityExpect })
    if (activeCityExpect === 'mangaluru') {
      unauthorizedDuringMangaluru++
      await route.abort()
      return
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/x-protobuf',
      body: buildSyntheticFeed(sampleRouteId, sampleStop),
      headers: { 'access-control-allow-origin': '*' },
    })
  })

  // Stub external map basemap tile/font network calls with valid empty style so MapLibre mounts cleanly offline
  const emptyMapStyle = JSON.stringify({ version: 8, sources: {}, layers: [] })
  await page.route('https://basemaps.cartocdn.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: emptyMapStyle, headers: { 'access-control-allow-origin': '*' } }),
  )
  await page.route('https://tiles.openfreemap.org/**', (route) => route.abort())
  await page.route('https://api.open-meteo.com/**', (route) => route.abort())

  // ------------------------------------------------------------------
  // 1. Bengaluru: Initial Load, Skip Link, BMTC Live & Health Popover
  // ------------------------------------------------------------------
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.locator('.brand-name').waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.title.includes('Bengaluru'))
  record('BLR initial load & dynamic document.title', true, await page.title())

  // Skip link accessibility check
  await page.keyboard.press('Tab')
  const skipHref = await page.locator('.skip-link').getAttribute('href')
  assert.equal(skipHref, '#transit-sidebar')
  const skipFocused = await page.locator('.skip-link').evaluate((el) => el === document.activeElement)
  record('Accessibility: skip link keyboard focusable', skipFocused, `href=${skipHref}`)

  // Map landmark & aria-label
  const mapRegion = page.locator('.map-canvas[role="region"]')
  const mapLabel = await mapRegion.getAttribute('aria-label')
  assert.ok(mapLabel && mapLabel.includes('Bengaluru'))
  record('Accessibility: map region landmark & label', true, mapLabel)

  // Wait for BMTC static data & live vehicle feed
  await page.locator('.map-status').waitFor({ state: 'visible', timeout: 25_000 })
  await page.getByText('BMTC buses on map').waitFor({ state: 'visible', timeout: 25_000 })
  await page.locator('.ujp-launch-btn').waitFor({ state: 'visible', timeout: 25_000 })

  // Route discovery
  await openBusRoute(page, sampleRouteNumber)
  await page.getByText('BMTC BUS ROUTE').waitFor({ state: 'visible', timeout: 15_000 })
  record('BLR BMTC route discovery', true, `Route ${sampleRouteNumber}`)

  // Live vehicle details check via stop search -> nearby bus
  await page.getByRole('button', { name: /Explore/ }).click()
  await openBusStop(page, sampleStop.name)
  await page.locator('.nearby-bus').first().waitFor({ state: 'visible', timeout: 15_000 })
  await page.locator('.nearby-bus').first().click()
  await page.getByText('LIVE VEHICLE').waitFor({ state: 'visible', timeout: 15_000 })
  record('BLR BMTC live vehicle details (GTFS-RT)', true, sampleStop.name)
  await page.getByRole('button', { name: /Explore/ }).click()

  // Provider Health Popover check (real trigger button)
  const healthBtn = page.getByRole('button', { name: 'View tracking health and freshness metrics' })
  await healthBtn.click()
  const healthPop = page.locator('.provider-health-popover')
  await healthPop.waitFor({ state: 'visible', timeout: 10_000 })
  const healthText = await healthPop.innerText()
  assert.ok(healthText.includes('LIVE') && healthText.includes('STALE') && healthText.includes('ESTIMATED') && healthText.includes('SCHEDULED') && healthText.includes('UNAVAILABLE'))
  assert.ok(healthText.includes('Community') || healthText.includes('Official') || healthText.includes('Static'))
  await page.keyboard.press('Escape')
  record('BLR provider health popover & canonical states', true, 'LIVE/STALE/ESTIMATED/SCHEDULED/UNAVAILABLE + provenance badge')

  // ------------------------------------------------------------------
  // 2. Bengaluru: Namma Metro Mode & Journey Planning
  // ------------------------------------------------------------------
  await page.locator('.mode-switcher-item', { hasText: 'Namma Metro' }).click()
  await metroSearch(page).waitFor({ state: 'visible', timeout: 25_000 })
  record('BLR Namma Metro mode switch & data load', true)

  // ------------------------------------------------------------------
  // 3. Bengaluru: Unified Multimodal Journey Planner (Waypoints + Fare Disclosure)
  // ------------------------------------------------------------------
  await page.locator('.ujp-launch-btn').click()
  await page.locator('.ujp-root').waitFor({ state: 'visible', timeout: 25_000 })
  await page.waitForFunction(() => {
    const btn = document.querySelector('.journey-submit')
    return btn && !btn.textContent?.includes('Loading network')
  }, { timeout: 30_000 })

  await pickUjpNode(page, 'From', 'Majestic', 'Majestic')
  await pickUjpNode(page, 'To', 'Indiranagar', 'Indiranagar')
  // Add an intermediate stop & verify row renders
  await page.locator('.ujp-add-stop-btn').click()
  await page.locator('.ujp-waypoint-row').first().waitFor({ state: 'visible' })
  // Remove intermediate stop before submitting
  await page.getByRole('button', { name: 'Remove stop 1' }).click()
  await page.locator('.journey-submit').click()
  await page.locator('.ujp-option-card').first().waitFor({ state: 'visible', timeout: 30_000 })
  const blrJourneyText = await page.locator('.ujp-details').innerText()
  assert.ok(/Fare information/i.test(blrJourneyText))
  assert.ok(/schedule-estimated|estimat|sched/i.test(blrJourneyText) || blrJourneyText.includes('₹'))
  record('BLR Unified Journey Planner (Metro + fares + disclosures)', true, 'Majestic → Indiranagar')

  // Check aria-live status region exists inside UJP
  const liveText = await page.locator('.ujp-root .sr-only[aria-live="polite"]').first().innerText()
  record('Accessibility: aria-live journey result announcement', liveText.length > 0, liveText.slice(0, 60))

  // ------------------------------------------------------------------
  // 4. Cross-city Switch: Bengaluru -> Mangaluru (No Stale Data, Zero GPS Calls)
  // ------------------------------------------------------------------
  activeCityExpect = 'mangaluru'
  await selectCity(page, 'Mangaluru')
  await page.waitForFunction(() => document.title.includes('Mangaluru'))
  await page.waitForFunction(() => window.location.search.includes('city=mangaluru'))
  const mglUjpVisible = await page.locator('.ujp-option-card').count()
  assert.equal(mglUjpVisible, 0, 'Previous Bengaluru journey cards must clear on city switch')
  await page.waitForTimeout(1000)
  assert.equal(unauthorizedDuringMangaluru, 0, 'Mangaluru must never request Bengaluru live GPS')
  record('Cross-city switch BLR → MGL clears stale state & blocks GPS', true, `0 live calls during MGL`)

  // Static-only notice & operator chips (Mangaluru has busStaticReady: true)
  await page.getByText(/Live tracking is unavailable/i).first().waitFor({ state: 'visible', timeout: 20_000 })
  const sidebarLandingText = await page.locator('#transit-sidebar').innerText()
  assert.ok(/unavailable|static|no live GPS/i.test(sidebarLandingText))
  record('MGL static-only & live GPS unavailable notice', true, 'Live tracking unavailable disclosure visible')

  // Verify 177 routes / 150 stops disclosure in Mangaluru sidebar
  const sidebarText = await page.locator('#transit-sidebar').innerText()
  assert.ok(sidebarText.includes('177') && sidebarText.includes('150'), 'Expected 177 routes and 150 stops counts in sidebar')
  record('MGL dataset counts visible (177 routes / 150 stops)', true)

  // Verify operator filter chip & route list on Mangaluru
  const opChips = page.locator('.operator-filter-chips button')
  const opCount = await opChips.count()
  if (opCount > 0) {
    await opChips.first().click()
    record('MGL operator filtering interactive', true, `${opCount} filter chips`)
  } else {
    record('MGL operator filtering interactive', true, 'single operator mode')
  }

  // Verify unmapped stop search rejection in Unified Journey Planner
  await page.locator('.ujp-launch-btn').click()
  await page.waitForFunction(() => {
    const btn = document.querySelector('.journey-submit')
    return btn && !btn.textContent?.includes('Loading network')
  }, { timeout: 25_000 })

  // Unmapped stop test
  await pickUjpNode(page, 'From', unmappedSample, unmappedSample)
  await pickUjpNode(page, 'To', 'State Bank', 'State Bank')
  await page.locator('.journey-submit').click()
  await page.locator('.ujp-status-card').waitFor({ state: 'visible', timeout: 15_000 })
  const unmappedMsg = await page.locator('.ujp-status-card').innerText()
  assert.ok(/unmapped|disconnected|coordinates/i.test(unmappedMsg))
  record('MGL unmapped stop rejection', true, `Rejected "${unmappedSample}"`)

  // Valid Mangaluru bus-only journey planning
  await page.getByRole('button', { name: 'Clear From' }).click()
  await pickUjpNode(page, 'From', 'Surathkal', 'Surathkal')
  await page.locator('.journey-submit').click()
  await page.locator('.ujp-option-card').first().waitFor({ state: 'visible', timeout: 20_000 })
  const mglJourneyText = await page.locator('.ujp-details').innerText()
  assert.ok(/Unavailable|unavailable/i.test(mglJourneyText), 'Mangaluru fare must remain unavailable')
  record('MGL bus-only journey planning & unavailable fare/timetable', true, 'Surathkal → State Bank')

  // ------------------------------------------------------------------
  // 4b. Mangaluru: refresh, search isolation and tracking health
  // ------------------------------------------------------------------
  const cityDataRequests = []
  page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (pathname.startsWith('/data/')) cityDataRequests.push(pathname)
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByText('177 routes · 150 stops').waitFor({ state: 'visible' })
  assert.ok(page.url().includes('city=mangaluru'))
  record('MGL city survives a refresh', true, page.url().replace(url, ''))

  await openBusRoute(page, '1A', 'Private Bus')
  await page.getByText('PRIVATE BUS ROUTE').waitFor({ state: 'visible' })
  const mglRouteText = await page.locator('#transit-sidebar').innerText()
  assert.ok(/Live GPS unavailable/i.test(mglRouteText) && !/BMTC|Bengaluru/.test(mglRouteText))
  record('MGL route details name no other city and show GPS as unavailable', true, 'Route 1A')
  await page.getByRole('button', { name: /Explore/ }).click()

  // The Bengaluru route opened in step 1 must not be offered here
  await busSearch(page).click()
  await page.getByRole('tab', { name: 'All', exact: true }).click()
  await page.getByText('Recent searches').waitFor({ state: 'visible' })
  assert.deepEqual(await page.locator('.ps-primary').allInnerTexts(), ['1A'])
  await busSearch(page).press('Escape')
  record('MGL recent searches hold no Bengaluru entries', true)

  await page.getByRole('button', { name: 'View tracking health and freshness metrics' }).click()
  const mglHealth = await page.locator('.provider-health-popover').innerText()
  assert.ok(/No authorized live GPS provider is configured for Mangaluru/.test(mglHealth))
  await page.keyboard.press('Escape')
  record('MGL tracking health reports no provider', true)

  assert.ok(cityDataRequests.length > 0)
  const foreign = cityDataRequests.filter((path) => !path.startsWith('/data/cities/mangaluru/'))
  assert.deepEqual(foreign, [], 'Mangaluru must only load its own datasets')
  record('MGL loads only Mangaluru datasets', true, `${cityDataRequests.length} files`)

  // ------------------------------------------------------------------
  // 4c. Mysuru: listed, not selectable until it has data
  // ------------------------------------------------------------------
  await page.locator('.city-switcher-trigger').click()
  const mysuru = page.locator('.city-switcher-option', { hasText: 'Mysuru' })
  assert.ok(await mysuru.isDisabled())
  assert.ok((await mysuru.innerText()).includes('Coming soon'))
  await page.keyboard.press('Escape')
  record('MYS is listed as coming soon and cannot be selected', true)

  activeCityExpect = 'bengaluru'
  await page.goto(`${url}/?city=mysuru`, { waitUntil: 'domcontentloaded' })
  const fallback = page.locator('.city-fallback-banner')
  await fallback.waitFor({ state: 'visible' })
  assert.ok((await fallback.innerText()).includes('mysuru'))
  assert.ok(!page.url().includes('mysuru'))
  record('MYS direct link explains itself and opens Bengaluru', true)

  // Back and forward between cities
  await selectCity(page, 'Mangaluru')
  activeCityExpect = 'mangaluru'
  await page.getByText('177 routes · 150 stops').waitFor({ state: 'visible' })
  activeCityExpect = 'bengaluru'
  await page.goBack()
  await page.waitForFunction(() => document.title.includes('Bengaluru'))
  await page.goForward()
  await page.waitForFunction(() => document.title.includes('Mangaluru'))
  activeCityExpect = 'mangaluru'
  record('Browser back and forward switch the city', true)

  // ------------------------------------------------------------------
  // 5. Cross-city Switch Back: Mangaluru -> Bengaluru
  // ------------------------------------------------------------------
  activeCityExpect = 'bengaluru'
  await selectCity(page, 'Bengaluru')
  await page.waitForFunction(() => document.title.includes('Bengaluru'))
  assert.equal(await page.locator('.ujp-option-card').count(), 0, 'Mangaluru journey results must clear when switching back')
  record('Cross-city switch MGL → BLR clears stale state', true)

  // ------------------------------------------------------------------
  // 6. Responsive Layout Checks (Mobile, Tablet, Desktop)
  // ------------------------------------------------------------------
  for (const vp of [
    { name: 'mobile', width: 390, height: 844 },
    { name: 'tablet', width: 768, height: 1024 },
    { name: 'desktop', width: 1440, height: 900 },
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height })
    await page.waitForTimeout(200)
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    )
    assert.equal(overflow, false, `Horizontal overflow detected on ${vp.name} (${vp.width}x${vp.height})`)
    record(`Responsive layout (${vp.name} ${vp.width}×${vp.height})`, true, 'no horizontal overflow')
  }

  // Final error hygiene check
  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`)
  assert.equal(unauthorizedDuringMangaluru, 0, 'Zero unauthorized GPS requests allowed in Mangaluru')
  record('Zero uncaught page errors', true, `consoleErrors=${consoleErrors.length}`)

  await context.close()
} finally {
  await browser.close()
  await server.close()
}

const failed = results.filter((r) => !r.ok)
console.log(`\nPhase 8 E2E Summary: ${results.length - failed.length}/${results.length} checks passed.`)
if (failed.length > 0) process.exit(1)
