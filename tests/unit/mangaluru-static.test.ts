import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import { BENGALURU_CITY } from '../../src/cities/bengaluru/config.ts'
import {
  canTrackLiveBuses,
  getCityOperators,
  getCityProviders,
  getDatasetPath,
} from '../../src/cities/config-service.ts'
import { MANGALURU_CITY } from '../../src/cities/mangaluru/config.ts'
import { distanceMeters } from '../../src/core/geo.ts'
import { resolveRouteOperator } from '../../src/core/transit/index.ts'
import { CityCacheManager } from '../../src/data/cache.ts'
import {
  loadBusManifest,
  loadBusPatternBucket,
  loadBusRoutes,
  loadBusStops,
  unpackBusRoutes,
  unpackBusStops,
  type BusNetworkManifest,
  type PackedBusRoutes,
  type PackedBusStops,
} from '../../src/features/bmtc/bus-network.ts'
import { loadRouteShapes } from '../../src/features/bmtc/bus-roads.ts'
import { fetchNormalizedVehicles, fetchVehicles } from '../../src/realtime.ts'
import type { Pattern } from '../../src/types.ts'

const baseDir = new URL('../../public/data/cities/mangaluru/bus/', import.meta.url)
const osmStopsPath = new URL('../../scripts/data/mangaluru_osm_stops.json', import.meta.url)

function createDiskFetch(rootMap: Record<string, string>) {
  const calls: string[] = []
  const fetchImpl: typeof fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    calls.push(url)
    for (const [prefix, filePath] of Object.entries(rootMap)) {
      if (url === prefix) {
        return new Response(readFileSync(filePath, 'utf8'), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
    }
    if (url.startsWith('/data/cities/mangaluru/bus/patterns/')) {
      const file = url.slice('/data/cities/mangaluru/bus/patterns/'.length)
      return new Response(readFileSync(new URL(`patterns/${file}`, baseDir), 'utf8'), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response('Not found', { status: 404 })
  }
  return { fetchImpl, calls }
}

describe('Phase 5: Mangaluru static MIT + ODbL bus dataset', () => {
  const routesRaw = JSON.parse(
    readFileSync(new URL('routes.json', baseDir), 'utf8'),
  ) as PackedBusRoutes
  const stopsRaw = JSON.parse(
    readFileSync(new URL('stops.json', baseDir), 'utf8'),
  ) as PackedBusStops
  const shapesRaw = JSON.parse(
    readFileSync(new URL('shapes.json', baseDir), 'utf8'),
  ) as Record<string, string>
  const manifest = JSON.parse(
    readFileSync(new URL('manifest.json', baseDir), 'utf8'),
  ) as BusNetworkManifest
  const osmCatalog = JSON.parse(
    readFileSync(osmStopsPath, 'utf8').replace(/^\uFEFF/, ''),
  ) as { stops: Record<string, { osmId: string; lat: number; lon: number }> }

  it('uses permissive MIT + ODbL 1.0 licensing, zero fake road shapes, and no Chalo/India_GTFS attribution', () => {
    assert.match(manifest.license, /MIT/)
    assert.match(manifest.license, /ODbL 1\.0/)
    assert.equal(manifest.sources.length, 2)
    assert.ok(!/chalo|zophop|india_gtfs/i.test(JSON.stringify(manifest.sources)))
    assert.deepEqual(shapesRaw, {})
    assert.equal(manifest.counts.shapes, 0)
    assert.equal(manifest.counts.routes, 177)
    assert.equal(manifest.counts.stops, 150)
    assert.equal(manifest.counts.patterns, 177)
    assert.equal(manifest.counts.places, 150)
    assert.equal(manifest.counts.unmatchedStopNames, 98)
  })

  it('stores route colors without leading "#" matching the packed Bengaluru schema convention', () => {
    const routes = unpackBusRoutes(routesRaw)
    for (const route of routes.routes) {
      assert.match(route.color, /^[0-9a-f]{6}$/i, `Route ${route.id} has invalid hex color: ${route.color}`)
    }
  })

  it('unpacks cleanly with verified OSM provenance and bidirectional route-stop relationships', async () => {
    const routes = unpackBusRoutes(routesRaw)
    const stops = await unpackBusStops(stopsRaw, routes)
    assert.equal(routes.routes.length, manifest.counts.routes)
    assert.equal(stops.stops.length, manifest.counts.stops)

    const routeIds = new Set(routes.routes.map((r) => r.id))
    const patternStopsByRoute = new Map<string, Set<string>>()

    for (let bucket = 0; bucket < 32; bucket++) {
      const patterns = JSON.parse(
        readFileSync(new URL(`patterns/${String(bucket).padStart(2, '0')}.json`, baseDir), 'utf8'),
      ) as Pattern[]
      for (const pattern of patterns) {
        const set = patternStopsByRoute.get(pattern.routeId) ?? new Set<string>()
        for (const stopId of pattern.stopIds) set.add(stopId)
        patternStopsByRoute.set(pattern.routeId, set)
      }
    }

    // Every stop is inside Mangaluru bounds, has verified OSM provenance, and links back to routes.
    for (const stop of stops.stops) {
      assert.ok(
        stop.lat >= manifest.bounds.south && stop.lat <= manifest.bounds.north,
        `Stop ${stop.name} lat out of bounds: ${stop.lat}`,
      )
      assert.ok(
        stop.lon >= manifest.bounds.west && stop.lon <= manifest.bounds.east,
        `Stop ${stop.name} lon out of bounds: ${stop.lon}`,
      )
      const osmRef = osmCatalog.stops[stop.name]
      assert.ok(osmRef?.osmId, `Stop ${stop.name} missing OSM provenance`)
      assert.equal(stop.lat, osmRef.lat)
      assert.equal(stop.lon, osmRef.lon)
      assert.ok(stop.routes.length > 0, `Stop ${stop.id} serves zero routes`)
      for (const routeId of stop.routes) {
        assert.ok(routeIds.has(routeId), `Stop ${stop.id} references missing route ${routeId}`)
        assert.ok(
          patternStopsByRoute.get(routeId)?.has(stop.id),
          `Stop ${stop.id} lists route ${routeId}, which does not include the stop in its pattern`,
        )
      }
    }
  })

  it('never assigns fabricated coordinates to unmapped stops', async () => {
    const routes = unpackBusRoutes(routesRaw)
    const stops = await unpackBusStops(stopsRaw, routes)
    const mappedNames = new Set(stops.stops.map((s) => s.name))
    const unmatched = manifest.unmatchedStops ?? []
    assert.equal(unmatched.length, 98)
    for (const name of unmatched) {
      assert.equal(mappedNames.has(name), false, `Unmapped stop "${name}" should not be mapped`)
    }
  })

  it('ships all 32 pattern buckets with valid stop references and empty shapeId', async () => {
    const routes = unpackBusRoutes(routesRaw)
    const stops = await unpackBusStops(stopsRaw, routes)
    const routeIds = new Set(routes.routes.map((r) => r.id))
    let totalPatterns = 0
    for (let bucket = 0; bucket < 32; bucket++) {
      const bucketUrl = new URL(`patterns/${String(bucket).padStart(2, '0')}.json`, baseDir)
      assert.ok(existsSync(bucketUrl), `Missing pattern bucket ${bucket}`)
      const patterns = JSON.parse(readFileSync(bucketUrl, 'utf8')) as Pattern[]
      for (const pattern of patterns) {
        totalPatterns++
        assert.ok(routeIds.has(pattern.routeId), `Pattern ${pattern.id} missing route`)
        assert.equal(pattern.shapeId, '', `Pattern ${pattern.id} should not claim fake shapeId`)
        assert.ok(pattern.stopIds.length >= 2, `Pattern ${pattern.id} has < 2 stops`)
        for (const stopId of pattern.stopIds) {
          assert.ok(stops.stopMap.has(stopId), `Pattern ${pattern.id} missing stop ${stopId}`)
        }
      }
    }
    assert.equal(totalPatterns, manifest.counts.patterns)
  })

  it('keeps every stop in line with its neighbours, so no route detours to a namesake place', async () => {
    const MAX_KM_FROM_BOTH_NEIGHBOURS = 8
    const stops = await unpackBusStops(stopsRaw, unpackBusRoutes(routesRaw))
    const km = (fromId: string, toId: string) => {
      const from = stops.stopMap.get(fromId)!
      const to = stops.stopMap.get(toId)!
      return distanceMeters(from.lat, from.lon, to.lat, to.lon) / 1000
    }

    const outliers: string[] = []
    for (let bucket = 0; bucket < 32; bucket++) {
      const patterns = JSON.parse(
        readFileSync(new URL(`patterns/${String(bucket).padStart(2, '0')}.json`, baseDir), 'utf8'),
      ) as Pattern[]
      for (const { routeId, stopIds } of patterns) {
        for (let i = 1; i < stopIds.length - 1; i++) {
          const nearestKm = Math.min(km(stopIds[i - 1]!, stopIds[i]!), km(stopIds[i]!, stopIds[i + 1]!))
          if (nearestKm > MAX_KM_FROM_BOTH_NEIGHBOURS) {
            outliers.push(`${routeId}: ${stops.stopMap.get(stopIds[i]!)!.name}`)
          }
        }
      }
    }
    assert.deepEqual(outliers, [])
  })

  it('loads Mangaluru routes, stops, manifest, shapes, and patterns through shared city-aware services', async () => {
    const cache = new CityCacheManager()
    const { fetchImpl, calls } = createDiskFetch({
      '/data/cities/mangaluru/bus/routes.json': fileURLToPath(new URL('routes.json', baseDir)),
      '/data/cities/mangaluru/bus/stops.json': fileURLToPath(new URL('stops.json', baseDir)),
      '/data/cities/mangaluru/bus/shapes.json': fileURLToPath(new URL('shapes.json', baseDir)),
      '/data/cities/mangaluru/bus/manifest.json': fileURLToPath(new URL('manifest.json', baseDir)),
    })
    const opts = { city: MANGALURU_CITY, cache, fetchImpl }

    const loadedRoutes = await loadBusRoutes(undefined, opts)
    const loadedStops = await loadBusStops(loadedRoutes, undefined, opts)
    const loadedManifest = await loadBusManifest(undefined, opts)
    const loadedShapes = await loadRouteShapes(opts)
    const loadedBucket = await loadBusPatternBucket(0, undefined, opts)

    assert.equal(loadedRoutes.routes.length, 177)
    assert.equal(loadedStops.stops.length, 150)
    assert.equal(loadedManifest?.cityId, 'mangaluru')
    assert.deepEqual(loadedShapes, {})
    assert.ok(loadedBucket.length > 0)

    // Subsequent call hits city/provider-scoped cache with zero extra network calls.
    const callCountBefore = calls.length
    const cachedManifest = await loadBusManifest(undefined, opts)
    assert.equal(cachedManifest?.counts.routes, 177)
    assert.equal(calls.length, callCountBefore)

    // Bengaluru has no busManifest configured and performs zero requests.
    const blrManifest = await loadBusManifest(undefined, { city: BENGALURU_CITY, cache, fetchImpl })
    assert.equal(blrManifest, undefined)
    assert.equal(calls.length, callCountBefore)
  })

  it('keeps operator statuses accurate, schedules unavailable, and live GPS disabled with zero requests', async () => {
    const operators = getCityOperators('mangaluru')
    const dkPrivate = operators.find((op) => op.id === 'dk-private')
    const ksrtc = operators.find((op) => op.id === 'ksrtc-mangaluru')
    assert.equal(dkPrivate?.isVerifiedAgency, false)
    assert.equal(dkPrivate?.dataVerified, false)
    assert.equal(ksrtc?.isVerifiedAgency, true)
    assert.equal(ksrtc?.dataVerified, false)

    const staticProvider = getCityProviders('mangaluru', { mode: 'bus', enabledOnly: true })[0]
    assert.equal(staticProvider?.isLiveSource, false)
    assert.equal(staticProvider?.license, 'MIT + ODbL 1.0')
    assert.deepEqual(staticProvider?.operatorIds, ['dk-private'])

    const resolvedOp = resolveRouteOperator(operators, { number: '1A' }, {
      mode: 'bus',
      providerOperatorIds: staticProvider?.operatorIds,
    })
    assert.equal(resolvedOp?.id, 'dk-private')

    // No schedule dataset or files exist for Mangaluru.
    assert.equal(getDatasetPath(MANGALURU_CITY, 'busSchedules'), undefined)
    const dirEntries = readdirSync(baseDir)
    assert.equal(
      dirEntries.some((name) => /schedule|timetable|calendar/i.test(name)),
      false,
      'Unexpected unverified schedule file bundled in Mangaluru dataset',
    )

    // Live GPS stays strictly unavailable with zero network requests.
    assert.equal(canTrackLiveBuses(MANGALURU_CITY), false)
    let fetchCalls = 0
    const spyFetch: typeof fetch = async () => {
      fetchCalls++
      throw new Error('Unavailable provider must never issue a network request')
    }
    const result = await fetchNormalizedVehicles({ city: MANGALURU_CITY, fetchImpl: spyFetch })
    assert.equal(fetchCalls, 0)
    assert.equal(result.normalized.trackingSource, 'UNAVAILABLE')
    assert.equal(result.normalized.isLiveSource, false)
    assert.deepEqual(result.normalized.vehicles, [])
    await assert.rejects(() => fetchVehicles(undefined, { city: MANGALURU_CITY, fetchImpl: spyFetch }))
    assert.equal(fetchCalls, 0)
  })

  it('isolates Mangaluru cache from Bengaluru and aborts stale cityEpoch requests', async () => {
    const cache = new CityCacheManager()
    cache.set('bengaluru', 'india-gtfs-bengaluru-bus:bus-routes', { routes: ['500D'] })
    cache.set('mangaluru', 'mangaluru-open-static-bus:bus-routes', { routes: ['1A'] })

    cache.clearCity('bengaluru')
    assert.equal(cache.has('bengaluru', 'india-gtfs-bengaluru-bus:bus-routes'), false)
    assert.equal(cache.has('mangaluru', 'mangaluru-open-static-bus:bus-routes'), true)

    let activeEpoch = 1
    let resolveDelayed!: (value: Response) => void
    const delayedFetch: typeof fetch = () =>
      new Promise<Response>((resolve) => {
        resolveDelayed = resolve
      })
    const staleRequest = loadBusRoutes(undefined, {
      city: BENGALURU_CITY,
      cache,
      cityEpoch: 1,
      getCurrentEpoch: () => activeEpoch,
      fetchImpl: delayedFetch,
    })

    // Simulate switching to Mangaluru before Bengaluru finishes.
    activeEpoch = 2
    resolveDelayed(new Response(JSON.stringify(routesRaw), { status: 200 }))
    await assert.rejects(() => staleRequest, (err: unknown) => err instanceof Error && err.name === 'AbortError')
    assert.equal(cache.has('bengaluru', 'india-gtfs-bengaluru-bus:bus-routes'), false)
  })
})
