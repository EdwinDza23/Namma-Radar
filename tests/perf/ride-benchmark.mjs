/**
 * Repeatable 3D ride benchmark: the same route, trains, clock, weather and camera views each time.
 *
 *   npm run build && npm run bench            about 4 minutes; use this for decisions
 *   npm run bench -- --quick                  about 90 seconds; a rough check only
 *   npm run bench -- --save-baseline          also stores the result as tests/perf/baseline.json
 *   npm run bench -- --tier=balanced          quality tier to test (high by default)
 *   npm run bench -- --adaptive               let the app lower its quality on slow rides, as for users
 *   npm run bench -- --dpr=1.5                screen sharpness to test (1 by default)
 *
 * Plug the laptop in and close other windows that use the GPU first: both change frame times a
 * lot. The benchmark reports them. The basemap is the live one, so an internet connection is
 * needed. Results and one screenshot per view go to test-results/perf, which Git ignores.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import { preview } from 'vite'
import { chromium } from 'playwright'
import { createBusFeed } from '../e2e/helpers/bus-feed.mjs'
import { openBusStop } from '../e2e/helpers/place-search.mjs'

const flags = new Map(
  process.argv.slice(2).map((arg) => {
    const [name, value = 'true'] = arg.replace(/^--/, '').split('=')
    return [name, value]
  }),
)
const known = ['quick', 'save-baseline', 'tier', 'adaptive', 'dpr']
for (const name of flags.keys()) {
  if (!known.includes(name)) throw new Error(`Unknown option --${name}. Use: ${known.join(', ')}`)
}
const quick = flags.has('quick')
const saveBaseline = flags.has('save-baseline')
if (quick && saveBaseline) throw new Error('A quick run is too short to be a baseline')
const settings = {
  tier: flags.get('tier') ?? 'high',
  // Fixed quality draws the same scene on every run; only then can draw calls be compared
  quality: flags.has('adaptive') ? 'adaptive' : 'fixed',
  devicePixelRatio: Number(flags.get('dpr') ?? 1),
  viewport: '1280x800',
  // The ride may lower its own resolution from its 13th second on, so the warm-up must outlast that
  warmupSec: quick ? 16 : 25,
  sampleSec: quick ? 5 : 10,
  samples: quick ? 1 : 3,
}
const [width, height] = settings.viewport.split('x').map(Number)

const OUT = 'test-results/perf'
const BASELINE = 'tests/perf/baseline.json'
/** Wednesday 16 December 2026, 09:00 in Bengaluru: trains run, and no seasonal event is on. */
const CLOCK = Date.UTC(2026, 11, 16, 3, 30)
const BUSY_GPU_PERCENT = 5
mkdirSync(OUT, { recursive: true })

/** Counts draw calls and triangles per animation frame, for all WebGL2 contexts of the page. */
function installProbe() {
  const gl = WebGL2RenderingContext.prototype
  let calls = 0
  let triangles = 0
  const count = (mode, vertices, instances = 1) => {
    calls++
    if (mode === 4) triangles += (vertices / 3) * instances
    else if (mode === 5 || mode === 6) triangles += Math.max(0, vertices - 2) * instances
  }
  const wrap = (name, read) => {
    const original = gl[name]
    gl[name] = function (...args) {
      read(args)
      return original.apply(this, args)
    }
  }
  wrap('drawArrays', ([mode, , vertices]) => count(mode, vertices))
  wrap('drawElements', ([mode, vertices]) => count(mode, vertices))
  wrap('drawRangeElements', ([mode, , , vertices]) => count(mode, vertices))
  wrap('drawArraysInstanced', ([mode, , vertices, instances]) => count(mode, vertices, instances))
  wrap('drawElementsInstanced', ([mode, vertices, , , instances]) =>
    count(mode, vertices, instances),
  )
  window.benchSample = (ms) =>
    new Promise((done) => {
      const frames = []
      let last
      let until
      const step = (now) => {
        if (last === undefined) until = now + ms
        else frames.push([now - last, calls, triangles])
        last = now
        calls = 0
        triangles = 0
        if (now < until) return requestAnimationFrame(step)
        const canvas = document.querySelector('.maplibregl-canvas')
        done({
          frames,
          canvas: `${canvas.width}x${canvas.height}`,
          heapMb: (performance.memory?.usedJSHeapSize ?? 0) / 1048576,
        })
      }
      requestAnimationFrame(step)
    })
}

function powershell(script) {
  if (process.platform !== 'win32') return ''
  try {
    return execFileSync('powershell', ['-NoProfile', '-Command', script], {
      encoding: 'utf8',
      timeout: 30_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return ''
  }
}

/** Whether a laptop runs on its battery, which slows the GPU. Windows only. */
function onBattery() {
  const status = powershell('(Get-CimInstance -Namespace root/wmi BatteryStatus).PowerOnline')
  return status === '' ? undefined : !/True/.test(status)
}

/** GPU load of every program except the benchmark's own browser. Windows only. */
function otherGpuPercent() {
  const script = `
    $own = @(Get-CimInstance Win32_Process -Filter "Name LIKE 'chrom%'" |
      Where-Object { $_.CommandLine -match 'playwright_chromiumdev_profile' } |
      ForEach-Object { $_.ProcessId })
    $sets = Get-Counter '\\GPU Engine(*engtype_3D)\\Utilization Percentage' -SampleInterval 1 -MaxSamples 2 -ErrorAction SilentlyContinue
    $sum = 0
    foreach ($s in $sets[-1].CounterSamples) {
      if ($s.InstanceName -match 'pid_(\\d+)_' -and $own -notcontains [int]$Matches[1]) { $sum += $s.CookedValue }
    }
    [math]::Round($sum, 1).ToString([cultureinfo]::InvariantCulture)`
  const value = powershell(script)
  return value === '' ? undefined : Number(value)
}

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]
const median = (values) =>
  quantile(
    [...values].sort((a, b) => a - b),
    0.5,
  )
const round = (value, digits = 1) => Number(value.toFixed(digits))

function summarise({ frames, canvas, heapMb }) {
  const times = frames.map(([ms]) => ms).sort((a, b) => a - b)
  return {
    fps: round((1000 * times.length) / times.reduce((sum, ms) => sum + ms, 0)),
    medianMs: round(quantile(times, 0.5)),
    p95Ms: round(quantile(times, 0.95)),
    longestMs: round(times.at(-1)),
    drawCalls: Math.round(median(frames.map(([, calls]) => calls))),
    triangles: Math.round(median(frames.map(([, , triangles]) => triangles))),
    canvas,
    heapMb: Math.round(heapMb),
  }
}

/** One figure per view: the middle of its samples, with the spread that shows how far to trust it. */
function combine(samples) {
  const middle = (key) => median(samples.map((sample) => sample[key]))
  const fps = samples.map((sample) => sample.fps)
  return {
    fps: middle('fps'),
    fpsRange: [Math.min(...fps), Math.max(...fps)],
    medianMs: middle('medianMs'),
    p95Ms: middle('p95Ms'),
    longestMs: Math.max(...samples.map((sample) => sample.longestMs)),
    drawCalls: middle('drawCalls'),
    triangles: middle('triangles'),
    canvas: samples.at(-1).canvas,
    heapMb: middle('heapMb'),
    samples,
  }
}

const bus = createBusFeed()
const server = await preview({ preview: { host: '127.0.0.1', port: 4481, open: false } })
const origin = server.resolvedUrls.local[0].replace(/\/$/, '')
const browser = await chromium.launch({
  channel: 'chrome',
  args: [
    '--ignore-gpu-blocklist',
    '--enable-gpu',
    '--enable-precise-memory-info',
    ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : []),
  ],
})

async function openPage() {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: settings.devicePixelRatio,
    timezoneId: 'Asia/Kolkata',
    colorScheme: 'light',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(30_000)
  page.on('pageerror', (error) => warnings.add(`Page error: ${error.message}`))
  const startedAt = Date.now()
  const offset = CLOCK - startedAt
  await page.addInitScript(installProbe)
  await page.addInitScript(
    ([ms, tier, fixed]) => {
      const real = Date.now.bind(Date)
      Date.now = () => real() + ms
      if (fixed) window.__nammaRadarQuality = tier
      else localStorage.setItem('namma-radar:render-quality', tier)
    },
    [offset, settings.tier, settings.quality === 'fixed'],
  )
  await page.route(/vehicle_positions\.pb/, (route) =>
    route.fulfill({
      contentType: 'application/x-protobuf',
      headers: { 'access-control-allow-origin': '*' },
      body: bus.feed((Date.now() - startedAt) / 1000, Date.now() + offset),
    }),
  )
  await page.route('https://api.open-meteo.com/**', (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: { current: { weather_code: 0, temperature_2m: 24, precipitation: 0, cloud_cover: 0 } },
    }),
  )
  await page.goto(`${origin}/?event=none`)
  return page
}

async function openBusRide() {
  const page = await openPage()
  await openBusStop(page, bus.startStop.name)
  await page.locator('.nearby-bus').first().click()
  await page.getByRole('button', { name: /Ride in 3D/ }).click()
  await page.getByLabel('3D bus ride controls').waitFor()
  return page
}

async function openMetroRide() {
  const page = await openPage()
  await page.getByRole('radio', { name: 'Namma Metro' }).click()
  await page.getByText(/active trains on map/i).waitFor({ state: 'attached' })
  await page.getByRole('button', { name: 'Inspect active Metro trains' }).click()
  await page.locator('.metro-fleet-card').getByRole('button', { name: 'Ride in 3D' }).click()
  await page.getByText('Loading 3D Metro…').waitFor({ state: 'hidden' })
  return page
}

const RIDES = [
  { name: 'bus', open: openBusRide, views: { chase: '1', front: '2' } },
  { name: 'metro', open: openMetroRide, views: { front: '1', orbit: '2', chase: '3' } },
]

const warnings = new Set()
const views = {}
const otherGpu = []
let gpu = ''

try {
  for (const ride of RIDES) {
    const page = await ride.open()
    gpu ||= await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2')
      const info = gl.getExtension('WEBGL_debug_renderer_info')
      return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
    })
    if (/swiftshader|llvmpipe|basic render/i.test(gpu)) {
      throw new Error(`The browser is not using the real GPU (${gpu}), so frame times mean nothing`)
    }
    await page.waitForTimeout(settings.warmupSec * 1000)
    const load = otherGpuPercent()
    if (load !== undefined) otherGpu.push(load)
    if (load > BUSY_GPU_PERCENT) {
      warnings.add(`Other programs used ${load}% of the GPU during the ${ride.name} ride`)
    }
    for (const [view, key] of Object.entries(ride.views)) {
      await page.keyboard.press(key)
      // The controls may have hidden themselves, but they still say which view is on
      await page
        .locator(`[role="radio"][aria-checked="true"][aria-label="${view} camera" i]`)
        .waitFor({ state: 'attached' })
        .catch(async (error) => {
          await page.screenshot({ path: join(OUT, 'failure.png') })
          throw new Error(
            `The ${ride.name} ride did not switch to ${view}; see ${OUT}/failure.png`,
            {
              cause: error,
            },
          )
        })
      await page.waitForTimeout(2_000)
      const samples = []
      for (let i = 0; i < settings.samples; i++) {
        samples.push(
          summarise(await page.evaluate((ms) => window.benchSample(ms), settings.sampleSec * 1000)),
        )
      }
      const name = `${ride.name} ${view}`
      views[name] = combine(samples)
      await page.screenshot({ path: join(OUT, `${ride.name}-${view}.png`) })
      console.error(`measured ${name}`)
    }
    await page.context().close()
  }
} finally {
  await browser.close()
  await new Promise((done) => server.httpServer.close(done))
}

const report = {
  measuredAt: new Date().toISOString(),
  settings,
  machine: {
    cpu: cpus()[0].model.trim(),
    memoryGb: Math.round(totalmem() / 2 ** 30),
    gpu,
    onBattery: onBattery(),
  },
  otherGpuPercent: otherGpu,
  views,
}
writeFileSync(join(OUT, 'latest.json'), `${JSON.stringify(report, null, 2)}\n`)

console.table(
  Object.fromEntries(
    Object.entries(views).map(([name, view]) => [
      name,
      {
        fps: view.fps,
        'fps range': view.fpsRange.join('–'),
        'median ms': view.medianMs,
        'p95 ms': view.p95Ms,
        'longest ms': view.longestMs,
        'draw calls': view.drawCalls,
        'triangles M': round(view.triangles / 1e6, 2),
        canvas: view.canvas,
        'heap MB': view.heapMb,
      },
    ]),
  ),
)
console.log(`GPU: ${gpu}. Used by other programs: ${otherGpu.join('%, ') || 'unknown'}%`)
if (report.machine.onBattery) {
  console.log('On battery: frame rates are lower than on mains power. Draw calls are not affected.')
}
for (const warning of warnings) console.warn(`WARNING: ${warning}`)

if (saveBaseline) {
  if (warnings.size) {
    console.error('Baseline NOT saved because of the warnings above.')
    process.exitCode = 1
  } else {
    writeFileSync(BASELINE, `${JSON.stringify(report, null, 2)}\n`)
    console.log(`Saved as ${BASELINE}`)
  }
} else if (existsSync(BASELINE)) {
  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'))
  // Another duration finds the vehicles in another place, so every setting must match
  const sameRun = Object.keys(settings).every((key) => baseline.settings[key] === settings[key])
  const sameSpeed =
    baseline.machine.gpu === gpu && baseline.machine.onBattery === report.machine.onBattery
  if (!sameRun) console.log('Not compared: the baseline was measured with other settings.')
  else {
    const change = (now, before) => `${now >= before ? '+' : ''}${round((now / before - 1) * 100)}%`
    console.log(`Change since the baseline of ${baseline.measuredAt.slice(0, 10)}:`)
    console.table(
      Object.fromEntries(
        Object.entries(views)
          .filter(([name]) => baseline.views[name])
          .map(([name, view]) => {
            const before = baseline.views[name]
            return [
              name,
              {
                'draw calls': change(view.drawCalls, before.drawCalls),
                triangles: change(view.triangles, before.triangles),
                fps: sameSpeed ? change(view.fps, before.fps) : 'other GPU or power',
                canvas: view.canvas === before.canvas ? 'same' : `was ${before.canvas}`,
              },
            ]
          }),
      ),
    )
  }
}
