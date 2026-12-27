import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { BENGALURU_CITY } from '../../src/cities/bengaluru/config.ts'
import { BENGALURU_OPERATORS } from '../../src/cities/bengaluru/operators.ts'
import { BENGALURU_PROVIDERS } from '../../src/cities/bengaluru/providers.ts'
import { MANGALURU_CITY } from '../../src/cities/mangaluru/config.ts'
import { MANGALURU_OPERATORS } from '../../src/cities/mangaluru/operators.ts'
import { MANGALURU_PROVIDERS } from '../../src/cities/mangaluru/providers.ts'
import { getCityBounds, getCityMetroLineColors } from '../../src/cities/config-service.ts'
import {
  DatasetUnavailableError,
  createCityDataCacheKey,
  createTransitOperatorService,
  filterFreshVehicles,
  loadCityDataset,
  normalizeStopName,
  normalizeVehiclePositions,
} from '../../src/core/transit/index.ts'
import { CityCacheManager } from '../../src/data/cache.ts'
import {
  decodeGtfsRtVehiclePositions,
  fetchGtfsRealtimeFeed,
} from '../../src/data/providers/gtfs-realtime-provider.ts'
import { loadBusRoutes } from '../../src/features/bmtc/bus-network.ts'
import { buildStopPlaces } from '../../src/features/bmtc/bmtc-helpers.ts'
import { loadRouteShapes } from '../../src/features/bmtc/bus-roads.ts'
import { createCityTileSource } from '../../src/features/city/city-tiles.ts'
import {
  loadMetroInfrastructure,
  loadMetroNetwork,
  loadMetroPlannedNetwork,
} from '../../src/features/metro/metro-network.ts'
import { loadMetroFareCatalog, loadMetroFareMetadata } from '../../src/features/metro/metro-fares.ts'
import { fetchNormalizedVehicles, fetchVehicles } from '../../src/realtime.ts'
import {
  getServiceTypesForOperators,
  serviceTypeFor,
  vehicleMarker,
} from '../../src/vehicleMarkers.ts'
import type { Route, Stop, Vehicle } from '../../src/types.ts'

function encodeVarint(value: number): number[] {
  const bytes: number[] = []
  let v = value >>> 0
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80)
    v >>>= 7
  }
  bytes.push(v)
  return bytes
}

function encodeVarint64(value: number): number[] {
  const bytes: number[] = []
  let v = BigInt(value)
  while (v >= 0x80n) {
    bytes.push(Number(v & 0x7fn) | 0x80)
    v >>= 7n
  }
  bytes.push(Number(v))
  return bytes
}

function fieldBytes(fieldNumber: number, data: number[]): number[] {
  return [...encodeVarint((fieldNumber << 3) | 2), ...encodeVarint(data.length), ...data]
}

function fieldVarint(fieldNumber: number, value: number): number[] {
  return [...encodeVarint((fieldNumber << 3) | 0), ...encodeVarint64(value)]
}

function fieldFixed32(fieldNumber: number, value: number): number[] {
  const buffer = new ArrayBuffer(4)
  new DataView(buffer).setFloat32(0, value, true)
  return [...encodeVarint((fieldNumber << 3) | 5), ...new Uint8Array(buffer)]
}

function fieldString(fieldNumber: number, text: string): number[] {
  return fieldBytes(fieldNumber, [...new TextEncoder().encode(text)])
}

function buildGtfsRtMessage(
  timestampSec: number,
  entities: Array<{
    id: string
    tripId: string
    routeId: string
    lat: number
    lon: number
    bearing?: number
    speed?: number
    timestampSec?: number
  }>,
): Uint8Array {
  const header = [...fieldString(1, '2.0'), ...fieldVarint(3, timestampSec)]
  const body = entities.flatMap((entity) => {
    const trip = [...fieldString(1, entity.tripId), ...fieldString(5, entity.routeId)]
    const position = [
      ...fieldFixed32(1, entity.lat),
      ...fieldFixed32(2, entity.lon),
      ...(entity.bearing === undefined ? [] : fieldFixed32(3, entity.bearing)),
      ...(entity.speed === undefined ? [] : fieldFixed32(5, entity.speed)),
    ]
    const vp = [
      ...fieldBytes(1, trip),
      ...fieldBytes(2, position),
      ...fieldVarint(6, entity.timestampSec ?? timestampSec),
    ]
    const feedEntity = [...fieldString(1, entity.id), ...fieldBytes(4, vp)]
    return fieldBytes(2, feedEntity)
  })
  return new Uint8Array([...fieldBytes(1, header), ...body])
}

function listTsFiles(dir: string): string[] {
  const results: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) results.push(...listTsFiles(full))
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) results.push(full)
  }
  return results
}

describe('Phase 3: City-aware data loading & cache isolation', () => {
  it('partitions cached entries by city and provider and deduplicates concurrent loads', async () => {
    const cache = new CityCacheManager()
    let calls = 0
    const mockFetch: typeof fetch = async (input) => {
      calls++
      await new Promise((resolve) => setTimeout(resolve, 15))
      return new Response(JSON.stringify({ url: String(input), call: calls }), { status: 200 })
    }

    const [a1, a2, b1] = await Promise.all([
      loadCityDataset<{ url: string; call: number }>({
        city: BENGALURU_CITY,
        providerId: 'prov-a',
        datasetKey: 'routes',
        url: '/data/bus/routes.json',
        cache,
        fetchImpl: mockFetch,
      }),
      loadCityDataset<{ url: string; call: number }>({
        city: BENGALURU_CITY,
        providerId: 'prov-a',
        datasetKey: 'routes',
        url: '/data/bus/routes.json',
        cache,
        fetchImpl: mockFetch,
      }),
      loadCityDataset<{ url: string; call: number }>({
        city: BENGALURU_CITY,
        providerId: 'prov-b',
        datasetKey: 'routes',
        url: '/data/alt/routes.json',
        cache,
        fetchImpl: mockFetch,
      }),
    ])

    assert.equal(calls, 2)
    assert.deepEqual(a1, a2)
    assert.notEqual(a1.url, b1.url)
    assert.equal(createCityDataCacheKey('prov-a', 'routes'), 'prov-a:routes')
    assert.equal(cache.has('bengaluru', 'prov-a:routes'), true)
    assert.equal(cache.has('mangaluru', 'prov-a:routes'), false)
  })

  it('rejects stale async responses when cityEpoch advances mid-flight', async () => {
    const cache = new CityCacheManager()
    let activeEpoch = 1
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const mockFetch: typeof fetch = async () => {
      await gate
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    const pending = loadCityDataset({
      city: BENGALURU_CITY,
      providerId: 'p1',
      datasetKey: 'shapes',
      url: '/data/shapes.json',
      cache,
      cityEpoch: 1,
      getCurrentEpoch: () => activeEpoch,
      fetchImpl: mockFetch,
    })

    activeEpoch = 2
    release()

    await assert.rejects(pending, (err: unknown) => {
      return err instanceof Error && err.name === 'AbortError'
    })
    assert.equal(cache.has('bengaluru', 'p1:shapes'), false)
  })

  it('aborts in-flight requests cleanly via AbortController without populating cache', async () => {
    const cache = new CityCacheManager()
    const controller = new AbortController()
    const mockFetch: typeof fetch = async (_input, init) => {
      await new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        )
      })
      return new Response('{}', { status: 200 })
    }

    const pending = loadCityDataset({
      city: BENGALURU_CITY,
      datasetKey: 'bus-routes',
      url: '/data/bus/routes.json',
      cache,
      signal: controller.signal,
      fetchImpl: mockFetch,
    })
    controller.abort()

    await assert.rejects(pending, (err: unknown) => err instanceof Error && err.name === 'AbortError')
    assert.equal(cache.has('bengaluru', 'default:bus-routes'), false)
  })

  it('handles unavailable Mangaluru non-bus datasets gracefully with zero network requests', async () => {
    let fetchCount = 0
    const forbiddenFetch: typeof fetch = async () => {
      fetchCount++
      throw new Error('Should not have issued a network request for unavailable dataset')
    }

    const cache = new CityCacheManager()
    await assert.rejects(
      loadMetroNetwork(undefined, { city: MANGALURU_CITY, cache, fetchImpl: forbiddenFetch }),
      DatasetUnavailableError,
    )
    await assert.rejects(
      loadMetroFareCatalog(undefined, { city: MANGALURU_CITY, cache, fetchImpl: forbiddenFetch }),
      DatasetUnavailableError,
    )

    const planned = await loadMetroPlannedNetwork(undefined, {
      city: MANGALURU_CITY,
      cache,
      fetchImpl: forbiddenFetch,
    })
    const infra = await loadMetroInfrastructure(undefined, {
      city: MANGALURU_CITY,
      cache,
      fetchImpl: forbiddenFetch,
    })
    const metadata = await loadMetroFareMetadata(undefined, {
      city: MANGALURU_CITY,
      cache,
      fetchImpl: forbiddenFetch,
    })
    assert.equal(planned.lines.length, 0)
    assert.equal(infra.corridors.length, 0)
    assert.equal(metadata, undefined)
    assert.equal(fetchCount, 0)

    const tiles = createCityTileSource(forbiddenFetch, {
      cityId: MANGALURU_CITY.id,
      available: false,
    })
    assert.equal(tiles.isReady(), true)
    assert.equal(tiles.get(10, 20), undefined)
    assert.equal(fetchCount, 0)
  })
})

describe('Phase 3: Real-time provider abstraction & provenance invariants', () => {
  const bmtcRtProvider = BENGALURU_PROVIDERS.find((p) => p.id === 'reclaim-bmtc-rt')!
  const scheduleProvider = BENGALURU_PROVIDERS.find(
    (p) => p.id === 'bengaluru-metro-schedule-estimator',
  )!

  it('decodes, bounds-checks, and attaches ProviderMetadata provenance for GTFS-RT feeds', async () => {
    const nowSec = 1_766_500_000
    const bytes = buildGtfsRtMessage(nowSec, [
      {
        id: 'KA01-1',
        tripId: 't-1',
        routeId: 'r-335',
        lat: 12.9716,
        lon: 77.5946,
        bearing: 90,
        speed: 8.5,
      },
      {
        id: 'OUTSIDE-1',
        tripId: 't-2',
        routeId: 'r-999',
        lat: 19.076,
        lon: 72.8777, // Mumbai - outside Bengaluru bounds
      },
      {
        id: 'BAD-SPEED',
        tripId: 't-3',
        routeId: 'r-1',
        lat: 12.95,
        lon: 77.6,
        speed: 99,
      },
    ])

    const decoded = decodeGtfsRtVehiclePositions(bytes)
    assert.equal(decoded.timestamp, nowSec)
    assert.equal(decoded.vehicles.length, 3)

    const requestedUrls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      requestedUrls.push(String(input))
      return new Response(Buffer.from(bytes), { status: 200 })
    }

    const result = await fetchGtfsRealtimeFeed({
      city: BENGALURU_CITY,
      provider: bmtcRtProvider,
      bounds: getCityBounds(BENGALURU_CITY),
      fetchImpl: mockFetch,
      nowMs: (nowSec + 30) * 1000,
    })

    assert.deepEqual(requestedUrls, [bmtcRtProvider.endpoint])
    assert.equal(result.normalized.isLiveSource, true)
    assert.equal(result.normalized.trackingSource, 'LIVE')
    assert.equal(result.normalized.droppedOutOfBounds, 1)
    assert.equal(result.normalized.vehicles.length, 2)
    assert.equal(result.normalized.health.status, 'ok')
    assert.equal(result.normalized.metadata.providerId, 'reclaim-bmtc-rt')
    assert.equal(result.normalized.vehicles[0]!.vehicleKey, 'bengaluru:bmtc:KA01-1')
    assert.equal(result.normalized.vehicles[0]!.freshness, 'live')
    assert.equal(result.normalized.vehicles[1]!.speedMps, undefined)
  })

  it('prevents estimated or scheduled positions from being labeled as live GPS', () => {
    const normalized = normalizeVehiclePositions(
      [
        {
          id: 'metro-1',
          routeId: 'purple',
          lat: 12.9756,
          lon: 77.6067,
          observedAtMs: 1_766_500_000_000,
          trackingSource: 'LIVE', // Attempted spoof against non-live provider
        },
      ],
      {
        cityId: 'bengaluru',
        provider: scheduleProvider,
        trackingSource: 'SCHEDULED',
        feedTimestampMs: 1_766_500_000_000,
        receivedAtMs: 1_766_500_010_000,
      },
    )

    assert.equal(normalized.isLiveSource, false)
    assert.equal(normalized.vehicles[0]!.isLiveSource, false)
    assert.equal(normalized.vehicles[0]!.trackingSource, 'ESTIMATED')
    assert.equal(normalized.vehicles[0]!.freshness, 'unknown')
  })

  it('classifies live, delayed, and stale positions and filters expired GPS reports', () => {
    const nowMs = 1_766_500_300_000
    const normalized = normalizeVehiclePositions(
      [
        { id: 'v-live', routeId: 'r1', lat: 12.97, lon: 77.59, observedAtMs: nowMs - 20_000 },
        { id: 'v-delayed', routeId: 'r1', lat: 12.97, lon: 77.59, observedAtMs: nowMs - 120_000 },
        { id: 'v-stale', routeId: 'r1', lat: 12.97, lon: 77.59, observedAtMs: nowMs - 300_000 },
        { id: 'v-invalid', routeId: 'r1', lat: 999, lon: 77.59, observedAtMs: nowMs },
      ],
      {
        cityId: 'bengaluru',
        provider: bmtcRtProvider,
        feedTimestampMs: nowMs - 120_000,
        receivedAtMs: nowMs,
      },
    )

    assert.equal(normalized.droppedInvalid, 1)
    assert.equal(normalized.vehicles.find((v) => v.vehicleKey.endsWith(':v-live'))?.freshness, 'live')
    assert.equal(
      normalized.vehicles.find((v) => v.vehicleKey.endsWith(':v-delayed'))?.freshness,
      'delayed',
    )
    assert.equal(
      normalized.vehicles.find((v) => v.vehicleKey.endsWith(':v-stale'))?.freshness,
      'stale',
    )
    assert.equal(normalized.health.status, 'delayed')
    const freshOnly = filterFreshVehicles(normalized.vehicles, { nowMs, staleAfterMs: 240_000 })
    assert.equal(freshOnly.length, 2)
  })

  it('returns honest unavailable state and never polls live GPS for Mangaluru', async () => {
    let fetchCount = 0
    const mockFetch: typeof fetch = async () => {
      fetchCount++
      throw new Error('Should not poll live GPS for Mangaluru')
    }

    const res = await fetchNormalizedVehicles({ city: MANGALURU_CITY, fetchImpl: mockFetch })
    assert.equal(res.normalized.isLiveSource, false)
    assert.equal(res.normalized.trackingSource, 'UNAVAILABLE')
    assert.equal(res.normalized.health.status, 'unavailable')
    assert.equal(res.normalized.vehicles.length, 0)
    assert.equal(fetchCount, 0)

    await assert.rejects(
      fetchVehicles(undefined, { city: MANGALURU_CITY, fetchImpl: mockFetch }),
      /unavailable for Mangaluru/i,
    )
    assert.equal(fetchCount, 0)

    const disabledMangaluru = await fetchGtfsRealtimeFeed({
      city: MANGALURU_CITY,
      provider: MANGALURU_PROVIDERS[0]!,
      fetchImpl: mockFetch,
    })
    assert.equal(disabledMangaluru.normalized.health.status, 'unavailable')
    assert.equal(fetchCount, 0)
  })
})

describe('Phase 3: Config-driven operator classification & stop-name normalization', () => {
  const baseVehicle: Vehicle = {
    id: 'bus-x',
    routeId: 'r1',
    tripId: 't1',
    lat: 12.97,
    lon: 77.59,
    timestamp: 1_766_500_000,
  }
  const makeRoute = (number: string, name = ''): Route => ({
    id: 'r1',
    number,
    name,
    color: '168567',
    patternCount: 1,
    patternBucket: 0,
  })

  it('preserves BMTC, Vajra, Vayu Vajra, Electric, and KSRTC classification from config', () => {
    assert.equal(serviceTypeFor(baseVehicle, makeRoute('335E'), BENGALURU_OPERATORS), 'ordinary')
    assert.equal(vehicleMarker(baseVehicle, makeRoute('335E'), BENGALURU_OPERATORS), 'bus-blue')

    assert.equal(
      serviceTypeFor(baseVehicle, makeRoute('V-500D', 'Vajra'), BENGALURU_OPERATORS),
      'vajra',
    )
    assert.equal(
      vehicleMarker(baseVehicle, makeRoute('V-500D', 'Vajra'), BENGALURU_OPERATORS),
      'bus-vajra',
    )

    assert.equal(
      serviceTypeFor(baseVehicle, makeRoute('KIA-7A', 'Airport'), BENGALURU_OPERATORS),
      'airport',
    )
    assert.equal(
      vehicleMarker(baseVehicle, makeRoute('KIA-7A', 'Airport'), BENGALURU_OPERATORS),
      'bus-purple',
    )

    assert.equal(
      serviceTypeFor(baseVehicle, makeRoute('E-1', 'Electric'), BENGALURU_OPERATORS),
      'electric',
    )
    assert.equal(
      serviceTypeFor(baseVehicle, makeRoute('KSRTC-2', 'KSRTC'), BENGALURU_OPERATORS),
      'ksrtc',
    )
    assert.equal(
      vehicleMarker(baseVehicle, makeRoute('KSRTC-2', 'KSRTC'), BENGALURU_OPERATORS),
      'bus-ksrtc',
    )

    const bmtcLegend = getServiceTypesForOperators(BENGALURU_OPERATORS)
    assert.deepEqual(
      bmtcLegend.map((item) => item.id),
      ['ordinary', 'airport', 'vajra', 'electric', 'ksrtc'],
    )
    assert.equal(bmtcLegend[0]?.label, 'BMTC')
  })

  it('uses Mangaluru operator rules without reusing BMTC service classes or stop regexes', () => {
    const mlrLegend = getServiceTypesForOperators(MANGALURU_OPERATORS)
    assert.equal(
      mlrLegend.some((item) => item.id === 'airport' || item.id === 'vajra'),
      false,
    )
    assert.equal(
      serviceTypeFor(baseVehicle, makeRoute('KIA-1', 'City Bus'), MANGALURU_OPERATORS),
      'city-private',
    )
    assert.equal(
      serviceTypeFor(baseVehicle, makeRoute('44E', 'Express'), MANGALURU_OPERATORS),
      'express',
    )

    const mlrService = createTransitOperatorService('mangaluru', MANGALURU_OPERATORS)
    const bmtcStopName = 'CS - State Bank - Platform 3'
    assert.equal(mlrService.normalizeStopName(bmtcStopName), bmtcStopName)
    assert.equal(
      normalizeStopName(bmtcStopName, BENGALURU_OPERATORS[0]!.stopNameRules),
      'State Bank',
    )

    const rawStops: Stop[] = [
      { id: 's1', name: 'CS - State Bank - Platform 3', lat: 12.866, lon: 74.843, routes: ['r1'] },
    ]
    const mlrPlaces = buildStopPlaces(rawStops, { stopNameRules: [] })
    assert.equal(mlrPlaces.places[0]!.name, 'CS - State Bank - Platform 3')

    const blrPlaces = buildStopPlaces(rawStops, {
      stopNameRules: BENGALURU_OPERATORS[0]!.stopNameRules,
    })
    assert.equal(blrPlaces.places[0]!.name, 'State Bank')
  })

  it('resolves Metro line colors via city configuration instead of Metro 3D hardcoding', () => {
    assert.equal(getCityMetroLineColors('bengaluru').purple, '#92278E')
    assert.deepEqual(getCityMetroLineColors('mangaluru'), {})
  })
})

describe('Phase 3: Architecture boundary invariants', () => {
  it('keeps shared core and data providers free of BMTC and Bengaluru coupling', () => {
    const sharedFiles = [
      ...listTsFiles(join(process.cwd(), 'src/core/transit')),
      ...listTsFiles(join(process.cwd(), 'src/data/providers')),
    ]
    for (const file of sharedFiles) {
      const content = readFileSync(file, 'utf8')
      assert.doesNotMatch(content, /features\/bmtc/, `${file} must not import features/bmtc`)
      assert.doesNotMatch(content, /cities\/bengaluru/, `${file} must not import cities/bengaluru`)
      assert.doesNotMatch(content, /12\.9716|77\.5946/, `${file} must not hardcode Bengaluru coords`)
      assert.doesNotMatch(content, /reclaim\.city/, `${file} must not hardcode reclaim.city URL`)
    }
  })

  it('keeps Metro decoupled from BMTC helpers, 3D fleet modules, and hardcoded paths', () => {
    const metroFiles = listTsFiles(join(process.cwd(), 'src/features/metro'))
    for (const file of metroFiles) {
      const content = readFileSync(file, 'utf8')
      assert.doesNotMatch(content, /from ['"].*bmtc/, `${file} must not import from bmtc`)
      assert.doesNotMatch(content, /BMRCL_LINE_COLORS/, `${file} must not hardcode BMRCL_LINE_COLORS`)
      assert.doesNotMatch(content, /['"]\/data\/metro\//, `${file} must not hardcode /data/metro/`)
    }
    const trackGeom = readFileSync(
      join(process.cwd(), 'src/features/metro/metro-track-geometry.ts'),
      'utf8',
    )
    assert.doesNotMatch(trackGeom, /77\.5946|12\.9716/)
  })

  it('removes hardcoded Bengaluru dataset URLs and duplicate distanceMeters from migrated modules', () => {
    const loaders = [
      'src/features/bmtc/bus-network.ts',
      'src/features/bmtc/bus-roads.ts',
      'src/features/metro/metro-network.ts',
      'src/features/metro/metro-fares.ts',
      'src/features/city/city-tiles.ts',
      'src/realtime.ts',
    ]
    for (const rel of loaders) {
      const content = readFileSync(join(process.cwd(), rel), 'utf8')
      assert.doesNotMatch(content, /['"`]\/data\//, `${rel} must not hardcode /data/ URLs`)
      assert.doesNotMatch(content, /reclaim\.city/, `${rel} must not hardcode reclaim.city URLs`)
    }

    const bmtcHelpers = readFileSync(join(process.cwd(), 'src/features/bmtc/bmtc-helpers.ts'), 'utf8')
    assert.doesNotMatch(bmtcHelpers, /export function distanceMeters/)
    const mapCanvas = readFileSync(join(process.cwd(), 'src/MapCanvas.tsx'), 'utf8')
    assert.doesNotMatch(mapCanvas, /function distanceMeters\(/)
  })
})
