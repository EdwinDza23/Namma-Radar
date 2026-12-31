/**
 * npm run data            download the timetable, clean it, write public/data
 * npm run data:offline    the same, using the copy downloaded last time
 * npm run data:sample     use the small invented dataset instead
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { cleanTrips } from './data/clean.ts'
import { parseFeed, REQUIRED_COLUMNS, type GtfsFileName, type GtfsText } from './data/gtfs.ts'
import { buildOutput } from './data/output.ts'
import { applyOverrides, NO_OVERRIDES, parseOverrides } from './data/overrides.ts'
import { buildReport, compareCounts } from './data/report.ts'

const SOURCE_URL = 'https://raw.githubusercontent.com/reclaimchennai/India_GTFS/main/karnataka/mangaluru/bus.zip'
const DOWNLOAD_ATTEMPTS = 3
const ROOT = join(import.meta.dirname, '..')
const ZIP_PATH = join(ROOT, 'data/raw/bus.zip')
const OVERRIDES_PATH = join(ROOT, 'data/overrides.json')
const SAMPLE_DIR = join(ROOT, 'tests/fixtures/sample-gtfs')
const OUTPUT_DIR = join(ROOT, 'public/data')
const REPORT_PATH = join(ROOT, 'data-quality-report.md')
const FILE_NAMES = Object.keys(REQUIRED_COLUMNS) as GtfsFileName[]

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

async function readZip(): Promise<GtfsText> {
  const bytes = await readFile(ZIP_PATH).catch((error: unknown) => {
    if (isMissing(error)) throw new Error('No downloaded timetable yet. Run "npm run data" while online first.')
    throw error
  })
  return textFromZip(bytes)
}

function textFromZip(bytes: Uint8Array): GtfsText {
  const wanted = new Set<string>(FILE_NAMES)
  const files = unzipSync(bytes, { filter: (file) => wanted.has(file.name) && file.originalSize < 100_000_000 })
  const missing = FILE_NAMES.filter((name) => !files[name])
  if (missing.length > 0) throw new Error(`The zip is missing: ${missing.join(', ')}`)
  const decoder = new TextDecoder()
  return Object.fromEntries(FILE_NAMES.map((name) => [name, decoder.decode(files[name])])) as GtfsText
}

async function download(): Promise<GtfsText> {
  console.log(`Downloading ${SOURCE_URL}`)
  let bytes: Uint8Array | undefined
  for (let attempt = 1; !bytes; attempt++) {
    try {
      const response = await fetch(SOURCE_URL, { signal: AbortSignal.timeout(30_000) })
      if (!response.ok) throw new Error(`the server answered ${response.status}`)
      bytes = new Uint8Array(await response.arrayBuffer())
    } catch (error) {
      const { message, cause } = error as Error
      const problem = cause instanceof Error ? `${message} (${cause.message})` : message
      if (attempt === DOWNLOAD_ATTEMPTS)
        throw new Error(`Download failed: ${problem}. To use the copy from last time, run "npm run data:offline".`)
      console.warn(`Attempt ${attempt} failed: ${problem}. Trying again.`)
    }
  }
  // Check the zip before it replaces the last good copy.
  const files = textFromZip(bytes)
  await mkdir(join(ROOT, 'data/raw'), { recursive: true })
  await writeFile(`${ZIP_PATH}.tmp`, bytes)
  await rename(`${ZIP_PATH}.tmp`, ZIP_PATH)
  return files
}

async function readSample(): Promise<GtfsText> {
  const entries = FILE_NAMES.map(async (name) => [name, await readFile(join(SAMPLE_DIR, name), 'utf8')])
  return Object.fromEntries(await Promise.all(entries)) as GtfsText
}

async function readOverrides() {
  try {
    return parseOverrides(await readFile(OVERRIDES_PATH, 'utf8'))
  } catch (error) {
    if (isMissing(error)) return NO_OVERRIDES
    throw error
  }
}

async function main() {
  const args = process.argv.slice(2)
  const unknown = args.filter((arg) => arg !== '--offline' && arg !== '--sample')
  if (unknown.length > 0) throw new Error(`Unknown option: ${unknown.join(' ')}`)
  const sample = args.includes('--sample')

  const files = sample ? await readSample() : args.includes('--offline') ? await readZip() : await download()
  const feed = parseFeed(files)
  // Overrides name real trips, so they do not apply to the sample.
  const overrides = applyOverrides(feed, sample ? NO_OVERRIDES : await readOverrides())
  const clean = cleanTrips(feed, overrides.trips)
  if (clean.trips.length === 0) throw new Error('No trips are left after cleaning. The old output was kept.')

  const warnings = [...feed.warnings, ...overrides.warnings]
  if (!sample) {
    for (const { name, expected, actual } of compareCounts(feed))
      if (expected !== actual) warnings.push(`${name}: expected ${expected}, found ${actual}. The source may have been updated.`)
  }

  const generatedAt = new Date().toISOString()
  const { index, files: routeFiles } = buildOutput(feed, clean.trips, { sample, generatedAt })
  await rm(join(OUTPUT_DIR, 'routes'), { recursive: true, force: true })
  await mkdir(join(OUTPUT_DIR, 'routes'), { recursive: true })
  let bytes = 0
  const write = async (path: string, data: unknown) => {
    const text = JSON.stringify(data)
    bytes += Buffer.byteLength(text)
    await writeFile(join(OUTPUT_DIR, path), text)
  }
  await Promise.all([...routeFiles].map(([path, data]) => write(path, data)))
  await write('index.json', index)
  await writeFile(
    REPORT_PATH,
    buildReport({ feed, overrides, clean, sample, generatedAt, warnings, source: sample ? 'the sample dataset' : SOURCE_URL }),
  )

  for (const warning of warnings) console.warn(`Warning: ${warning}`)
  const level = (name: string) => clean.trips.filter((trip) => trip.confidence === name).length
  console.log(`Trips: ${feed.trips.length} in the source, ${clean.trips.length} kept, ${clean.removed.length} removed, ${clean.duplicates.length} duplicates, ${overrides.disabled.length} disabled`)
  console.log(`Confidence: ${level('high')} high, ${level('medium')} medium, ${level('low')} low`)
  console.log(`Wrote index.json and ${routeFiles.size} route files (${Math.round(bytes / 1024)} KB) to public/data`)
  console.log('Wrote data-quality-report.md')
}

main().catch((error: unknown) => {
  console.error(`\nStopped: ${(error as Error).message}`)
  process.exitCode = 1
})
