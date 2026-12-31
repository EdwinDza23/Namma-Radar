/**
 * Downloads (or reads locally) the Mangaluru GTFS timetable feed, cleans bad trips/stops,
 * applies optional local overrides, and writes gitignored runtime JSON files to:
 *   public/data/cities/mangaluru/timetable/
 *
 * Raw and generated files stay strictly local & gitignored (no open redistribution license).
 *
 * Usage:
 *   npm run data:import:mangaluru-timetable
 *   npm run data:import:mangaluru-timetable:offline
 *   node scripts/build_mangaluru_timetable.ts --input path/to/bus.zip
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanTrips } from './mangaluru-timetable/clean.ts'
import {
  parseFeed,
  REQUIRED_COLUMNS,
  type GtfsFileName,
  type GtfsText,
} from './mangaluru-timetable/gtfs.ts'
import { buildOutput } from './mangaluru-timetable/output.ts'
import {
  applyOverrides,
  NO_OVERRIDES,
  parseOverrides,
} from './mangaluru-timetable/overrides.ts'
import { readZipTextEntries } from './mangaluru-timetable/zip.ts'

const SOURCE_URL =
  'https://raw.githubusercontent.com/reclaimchennai/India_GTFS/main/karnataka/mangaluru/bus.zip'
const DOWNLOAD_ATTEMPTS = 3
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_ZIP_PATH = join(ROOT, 'data/raw/mangaluru-bus.zip')
const OVERRIDES_PATH = join(ROOT, 'data/mangaluru-timetable-overrides.json')
const OUTPUT_DIR = join(ROOT, 'public/data/cities/mangaluru/timetable')
const REPORT_PATH = join(ROOT, 'data/mangaluru-timetable-report.md')
const FILE_NAMES = Object.keys(REQUIRED_COLUMNS) as GtfsFileName[]

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

function parseArgs(argv: readonly string[]): { offline: boolean; inputPath?: string } {
  let offline = false
  let inputPath: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--offline') offline = true
    else if (arg === '--input' && argv[i + 1]) {
      inputPath = resolve(argv[i + 1]!)
      i++
    }
  }
  return { offline, inputPath }
}

function textFromZip(bytes: Uint8Array): GtfsText {
  const entries = readZipTextEntries(bytes, new Set<string>(FILE_NAMES))
  const missing = FILE_NAMES.filter((name) => !entries[name])
  if (missing.length > 0) throw new Error(`GTFS ZIP is missing required files: ${missing.join(', ')}`)
  return entries as GtfsText
}

async function loadZipBytes(options: { offline: boolean; inputPath?: string }): Promise<Uint8Array> {
  if (options.inputPath) {
    return new Uint8Array(await readFile(options.inputPath))
  }
  if (options.offline) {
    try {
      return new Uint8Array(await readFile(DEFAULT_ZIP_PATH))
    } catch (error) {
      if (isMissing(error)) {
        throw new Error(
          `No cached Mangaluru GTFS ZIP at ${DEFAULT_ZIP_PATH}. Run "npm run data:import:mangaluru-timetable" online first.`,
        )
      }
      throw error
    }
  }

  console.log(`Downloading ${SOURCE_URL}`)
  let bytes: Uint8Array | undefined
  for (let attempt = 1; !bytes; attempt++) {
    try {
      const response = await fetch(SOURCE_URL, { signal: AbortSignal.timeout(30_000) })
      if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`)
      bytes = new Uint8Array(await response.arrayBuffer())
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (attempt >= DOWNLOAD_ATTEMPTS) {
        throw new Error(
          `Download failed after ${DOWNLOAD_ATTEMPTS} attempts: ${message}. Place the ZIP at ${DEFAULT_ZIP_PATH} and rerun with --offline.`,
        )
      }
      console.warn(`Attempt ${attempt} failed (${message}). Retrying...`)
    }
  }
  // Verify archive parses before replacing local cached ZIP.
  textFromZip(bytes)
  await mkdir(dirname(DEFAULT_ZIP_PATH), { recursive: true })
  const tempZip = `${DEFAULT_ZIP_PATH}.tmp`
  await writeFile(tempZip, bytes)
  await rename(tempZip, DEFAULT_ZIP_PATH)
  return bytes
}

async function loadOverrides() {
  try {
    return parseOverrides(await readFile(OVERRIDES_PATH, 'utf8'))
  } catch (error) {
    if (isMissing(error)) return NO_OVERRIDES
    throw error
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const bytes = await loadZipBytes(args)
  const feed = parseFeed(textFromZip(bytes))
  const overrides = await loadOverrides()
  const overridden = applyOverrides(feed, overrides)
  const cleaned = cleanTrips(feed, overridden.trips)
  const generatedAt = new Date().toISOString()
  const { index, files } = buildOutput(feed, cleaned.trips, { sample: false, generatedAt })

  const stagingDir = `${OUTPUT_DIR}.tmp`
  await rm(stagingDir, { recursive: true, force: true })
  await mkdir(join(stagingDir, 'routes'), { recursive: true })
  await writeFile(join(stagingDir, 'index.json'), JSON.stringify(index))
  for (const [relPath, file] of files) {
    await writeFile(join(stagingDir, relPath), JSON.stringify(file))
  }
  await rm(OUTPUT_DIR, { recursive: true, force: true })
  try {
    await rename(stagingDir, OUTPUT_DIR)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error
    // Windows Defender/indexer can briefly lock freshly written directories during rename.
    const { cp } = await import('node:fs/promises')
    await cp(stagingDir, OUTPUT_DIR, { recursive: true })
    await rm(stagingDir, { recursive: true, force: true })
  }

  const confidenceTotals = index.routes.reduce(
    (acc, r) => [acc[0] + r.confidence[0], acc[1] + r.confidence[1], acc[2] + r.confidence[2]] as const,
    [0, 0, 0] as readonly [number, number, number],
  )
  const removalCounts = new Map<string, number>()
  for (const entry of cleaned.removed) {
    for (const reason of entry.reasons) {
      removalCounts.set(reason.code, (removalCounts.get(reason.code) ?? 0) + 1)
    }
  }

  const reportLines = [
    '# Mangaluru Local Timetable Import Report',
    '',
    `- Generated: ${generatedAt}`,
    `- Feed version: \`${feed.version}\``,
    `- Calendar range: \`${feed.validFrom}\` .. \`${feed.validTo}\``,
    `- Routes kept: **${index.routes.length}** (source: ${feed.routes.size})`,
    `- Stops kept: **${index.stops.length}** (source: ${feed.stops.size})`,
    `- Trips kept: **${cleaned.trips.length}** (source: ${feed.trips.length})`,
    `- Trips disabled by overrides: ${overridden.disabled.length}`,
    `- Trips shifted by overrides: ${overridden.shifted}`,
    `- Trips removed by cleaning: ${cleaned.removed.length}`,
    `- Duplicate trips merged: ${cleaned.duplicates.length}`,
    `- Confidence breakdown: high=${confidenceTotals[0]}, medium=${confidenceTotals[1]}, low=${confidenceTotals[2]}`,
    `- Shared-timetable route groups: ${cleaned.sharedTimetables.length}`,
    '',
    '## Removal Reasons',
    ...[...removalCounts.entries()].map(([code, count]) => `- \`${code}\`: ${count}`),
    '',
    '## Parser Warnings',
    ...(feed.warnings.length ? feed.warnings.slice(0, 30).map((w) => `- ${w}`) : ['- None']),
  ]
  await mkdir(dirname(REPORT_PATH), { recursive: true })
  await writeFile(REPORT_PATH, `${reportLines.join('\n')}\n`)

  console.log(
    `Wrote Mangaluru timetable to ${OUTPUT_DIR}: ${index.routes.length} routes, ${index.stops.length} stops, ${cleaned.trips.length} trips (calendar ${feed.validFrom}..${feed.validTo}).`,
  )
  console.log(
    `Confidence: high=${confidenceTotals[0]}, medium=${confidenceTotals[1]}, low=${confidenceTotals[2]}. Report: ${REPORT_PATH}`,
  )
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
