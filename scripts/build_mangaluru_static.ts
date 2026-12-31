/**
 * Compiles the clean, permissively licensed Mangaluru static bus snapshot:
 * - Route numbers & ordered stop names: mrkushalsm/Mangalore-Bus-Routes (MIT License)
 * - Stop coordinates: OpenStreetMap contributors via Overpass/Nominatim (ODbL 1.0)
 *
 * Outputs runtime-fetched packed JSON under public/data/cities/mangaluru/bus/.
 * Emits zero fabricated timetables, shapes, or live GPS positions.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { packBusNetwork } from '../src/features/bmtc/bus-network.ts'
import type { Network, Pattern, Route, Stop } from '../src/types.ts'

const root = new URL('../', import.meta.url)
const routesCsvUrl = new URL('scripts/data/mangaluru_routes_mit.csv', root)
const osmStopsUrl = new URL('scripts/data/mangaluru_osm_stops.json', root)
const outDir = new URL('public/data/cities/mangaluru/bus/', root)
const patternsDir = new URL('patterns/', outDir)

const BBOX = { south: 12.68, west: 74.65, north: 13.15, east: 75.1 }
const BUCKETS = 32
// Stored without a leading "#" to match packed Bengaluru Route.color convention.
const DEFAULT_ROUTE_COLOR = '0f766e'
const EXPRESS_ROUTE_COLOR = '1d4ed8'

/**
 * The route lists use "Kaikamba" for three different places. The OSM catalog's plain "Kaikamba" is
 * the one near Ganeshapura; routes listed here mean another one, judged by their neighbouring stops.
 */
const STOP_NAME_BY_ROUTE: Record<string, Record<string, string>> = {
  'mlr-12a': { Kaikamba: 'Kaikamba (Gurupura)' },
  'mlr-12b': { Kaikamba: 'Kaikamba (Gurupura)' },
  'mlr-22': { Kaikamba: 'Kaikamba (Gurupura)' },
  'mlr-22a': { Kaikamba: 'Kaikamba (Gurupura)' },
  'mlr-4a': { Kaikamba: 'Kaikamba (Kulshekar)' },
  'mlr-4c': { Kaikamba: 'Kaikamba (Kulshekar)' },
  'mlr-4d': { Kaikamba: 'Kaikamba (Kulshekar)' },
  'mlr-21': { Kaikamba: 'Kaikamba (Kulshekar)' },
}

function parseCsvLine(line: string): string[] {
  const out: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"'
        i++
      } else {
        inQuotes = !inQuotes
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  out.push(current)
  return out
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function bucketOf(routeId: string): number {
  const digest = createHash('sha1').update(routeId).digest()
  return digest.readUInt32BE(0) % BUCKETS
}

interface OsmStopEntry {
  osmId: string
  osmName: string
  lat: number
  lon: number
  source: string
}

const osmPayload = JSON.parse(readFileSync(osmStopsUrl, 'utf8').replace(/^\uFEFF/, '')) as {
  fetchedAt: string
  stops: Record<string, OsmStopEntry>
}

const csvRaw = readFileSync(routesCsvUrl, 'utf8').replace(/^\uFEFF/, '')
const rows = csvRaw
  .split(/\r?\n/)
  .filter((line) => line.trim().length > 0)
  .slice(1)
  .map(parseCsvLine)

// Validate every OSM coordinate lies inside Mangaluru bounding box.
for (const [name, entry] of Object.entries(osmPayload.stops)) {
  if (
    !Number.isFinite(entry.lat) ||
    !Number.isFinite(entry.lon) ||
    entry.lat < BBOX.south ||
    entry.lat > BBOX.north ||
    entry.lon < BBOX.west ||
    entry.lon > BBOX.east
  ) {
    throw new Error(`Stop "${name}" (${entry.osmId}) is outside Mangaluru bounds: ${entry.lat}, ${entry.lon}`)
  }
}

const stopMap = new Map<string, Stop>()
const stopRouteSets = new Map<string, Set<string>>()
const unmatchedStops = new Set<string>()
const skippedRoutes: { number: string; description: string; mappedStops: number }[] = []
const routes: Route[] = []
const patternBuckets: Pattern[][] = Array.from({ length: BUCKETS }, () => [])

let patternCount = 0
let totalStopRefs = 0
let mappedStopRefs = 0
const usedRouteIds = new Set<string>()

for (const row of rows) {
  const idRaw = (row[0] ?? '').trim()
  const number = (row[1] ?? '').trim()
  const description = (row[2] ?? '').trim()
  const stopNames = (row[3] ?? '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)

  if (!number || stopNames.length < 2) continue

  const baseId = `mlr-${slugify(number || idRaw)}`
  let routeId = baseId
  let suffix = 2
  while (usedRouteIds.has(routeId)) {
    routeId = `${baseId}-${suffix++}`
  }
  usedRouteIds.add(routeId)

  const mappedStopIds: string[] = []
  for (const listedName of stopNames) {
    const name = STOP_NAME_BY_ROUTE[routeId]?.[listedName] ?? listedName
    totalStopRefs++
    const osm = osmPayload.stops[name]
    if (!osm) {
      unmatchedStops.add(name)
      continue
    }
    mappedStopRefs++
    const stopId = `mlr-stop-${slugify(name)}`
    if (!stopMap.has(stopId)) {
      stopMap.set(stopId, {
        id: stopId,
        name,
        lat: osm.lat,
        lon: osm.lon,
        routes: [],
      })
      stopRouteSets.set(stopId, new Set())
    }
    if (mappedStopIds.at(-1) !== stopId) {
      mappedStopIds.push(stopId)
    }
  }

  if (mappedStopIds.length < 2) {
    skippedRoutes.push({ number, description, mappedStops: mappedStopIds.length })
    continue
  }

  for (const stopId of mappedStopIds) {
    stopRouteSets.get(stopId)!.add(routeId)
  }

  const patternBucket = bucketOf(routeId)
  const isExpress = /\bexp(ress)?\b/i.test(`${number} ${description}`)
  const route: Route = {
    id: routeId,
    number,
    name: description || `${stopNames[0]} to ${stopNames.at(-1)}`,
    color: isExpress ? EXPRESS_ROUTE_COLOR : DEFAULT_ROUTE_COLOR,
    patternCount: 1,
    patternBucket,
  }
  routes.push(route)

  // Honest stop-to-stop sequence only: shapeId intentionally left empty (no fake road shape).
  patternBuckets[patternBucket]!.push({
    id: `${routeId}-0`,
    routeId,
    direction: '0',
    headsign: description || stopNames.at(-1) || '',
    shapeId: '',
    stopIds: mappedStopIds,
  })
  patternCount++
}

// Keep only stops referenced by at least one emitted route, with deterministic route order.
const stops: Stop[] = []
for (const stop of stopMap.values()) {
  const serving = [...(stopRouteSets.get(stop.id) ?? [])].sort()
  if (serving.length === 0) continue
  stops.push({ ...stop, routes: serving })
}
stops.sort((a, b) => a.name.localeCompare(b.name))
routes.sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }))

const builtAt = '2026-12-27T00:00:00.000Z'
const network: Network = {
  schema: 1,
  builtAt,
  source: 'mrkushalsm/Mangalore-Bus-Routes (MIT) + OpenStreetMap contributors (ODbL 1.0)',
  license: 'MIT + ODbL 1.0',
  routes,
  stops,
  counts: {
    routes: routes.length,
    stops: stops.length,
    patterns: patternCount,
    shapes: 0,
  },
}

const packed = packBusNetwork(network)

mkdirSync(patternsDir, { recursive: true })
writeFileSync(new URL('routes.json', outDir), JSON.stringify(packed.routes))
writeFileSync(new URL('stops.json', outDir), JSON.stringify(packed.stops))
writeFileSync(new URL('shapes.json', outDir), JSON.stringify({}))
for (let bucket = 0; bucket < BUCKETS; bucket++) {
  const file = `${String(bucket).padStart(2, '0')}.json`
  writeFileSync(new URL(file, patternsDir), JSON.stringify(patternBuckets[bucket]))
}

const manifest = {
  cityId: 'mangaluru',
  builtAt,
  schema: 1,
  license: 'MIT (route lists) + ODbL 1.0 (stop coordinates)',
  sources: [
    {
      name: 'mrkushalsm/Mangalore-Bus-Routes',
      url: 'https://github.com/mrkushalsm/Mangalore-Bus-Routes',
      license: 'MIT License',
      attribution: 'Copyright (c) 2025 Kushal Sonnad Math',
    },
    {
      name: 'OpenStreetMap',
      url: 'https://www.openstreetmap.org/copyright',
      license: 'ODbL 1.0',
      attribution: '© OpenStreetMap contributors',
    },
  ],
  bounds: BBOX,
  counts: {
    ...packed.routes.counts,
    sourceRoutes: rows.length,
    skippedRoutes: skippedRoutes.length,
    totalStopRefs,
    mappedStopRefs,
    unmatchedStopNames: unmatchedStops.size,
  },
  limitations: [
    'Community-compiled static routes only; no official timetables, fares, or live GPS feeds.',
    'shapeId is intentionally empty because OSM has no Mangaluru route=bus relations; lines connect stops in sequence.',
    'Unmatched stop names are omitted rather than assigned guessed coordinates.',
    'No KSRTC urban/regional separation is present in this snapshot.',
  ],
  skippedRoutes,
  unmatchedStops: [...unmatchedStops].sort(),
}
writeFileSync(new URL('manifest.json', outDir), JSON.stringify(manifest, null, 2))

console.log(
  `Built Mangaluru static dataset: ${routes.length} routes (${skippedRoutes.length} skipped), ${stops.length} stops (${mappedStopRefs}/${totalStopRefs} refs mapped), ${packed.routes.counts.places} places, ${patternCount} patterns, 0 shapes.`,
)
