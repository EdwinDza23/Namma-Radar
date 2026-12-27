import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BENGALURU_CITY } from '../../src/cities/bengaluru/config.ts'
import { BENGALURU_PROVIDERS } from '../../src/cities/bengaluru/providers.ts'
import { MANGALURU_CITY } from '../../src/cities/mangaluru/config.ts'
import {
  MANGALURU_FUTURE_PROVIDER_CONTRACTS,
  MANGALURU_PROVIDERS,
} from '../../src/cities/mangaluru/providers.ts'
import { createEquirectangularProjection } from '../../src/core/geo.ts'
import {
  formatOccupancyStatus,
  formatVehicleStopStatus,
  makeCompositeKey,
  parseCompositeKey,
  resolveTrackingFreshnessState,
  type City,
  type DataProvider,
} from '../../src/core/models/index.ts'
import {
  calculateEta,
  formatEtaLabel,
  normalizeVehiclePositions,
  reclassifyVehicleFreshness,
} from '../../src/core/transit/index.ts'
import { CityCacheManager } from '../../src/data/cache.ts'
import {
  computeBackoffDelayMs,
  createGtfsRealtimeAdapter,
  createMultiProviderOrchestrator,
  createProviderPolicyState,
  createRestJsonProviderAdapter,
  decodeGtfsRtVehiclePositions,
  decodeRestJsonVehiclePayload,
  executeWithProviderPolicy,
  RateLimitError,
  validateProviderSecurity,
  type AdapterFeedResult,
  type LiveTrackingProviderAdapter,
} from '../../src/data/providers/index.ts'
import { createBusMotionEngine } from '../../src/features/bmtc/bus-motion.ts'
import { closestPattern, computeBusTripProgress } from '../../src/routeProgress.ts'
import { fetchNormalizedVehicles } from '../../src/realtime.ts'
import type { Pattern, Stop, Vehicle } from '../../src/types.ts'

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

function buildRichGtfsRtFeed(timestampSec: number): Uint8Array {
  const header = [...fieldString(1, '2.0'), ...fieldVarint(3, timestampSec)]
  const trip = [...fieldString(1, 'trip-500d-1'), ...fieldString(5, 'route-500d')]
  const position = [
    ...fieldFixed32(1, 12.9716),
    ...fieldFixed32(2, 77.5946),
    ...fieldFixed32(3, 182),
    ...fieldFixed32(5, 9.2),
  ]
  const descriptor = [
    ...fieldString(1, 'v-id-99'),
    ...fieldString(2, 'KA-01-F-9999'),
    ...fieldString(3, 'KA01F9999'),
  ]
  const vehicle = [
    ...fieldBytes(1, trip),
    ...fieldBytes(2, position),
    ...fieldVarint(3, 14), // current_stop_sequence
    ...fieldVarint(4, 2), // IN_TRANSIT_TO
    ...fieldVarint(6, timestampSec),
    ...fieldString(7, 'stop-14'), // stop_id
    ...fieldBytes(8, descriptor),
    ...fieldVarint(9, 2), // FEW_SEATS_AVAILABLE
  ]
  const entity = [...fieldString(1, 'KA01F9999'), ...fieldBytes(4, vehicle)]
  return new Uint8Array([...fieldBytes(1, header), ...fieldBytes(2, entity)])
}

const TEST_LIVE_CITY: City = {
  ...BENGALURU_CITY,
  id: 'test-city',
  name: 'Test City',
  map: {
    ...BENGALURU_CITY.map,
    center: { lat: 12.9141, lon: 74.856 },
    projectionAnchor: { lat: 12.9141, lon: 74.856 },
    maxBounds: [
      [74.65, 12.68],
      [75.1, 13.15],
    ],
  },
}

const REST_PROVIDER: DataProvider = {
  id: 'test-rest-operator-a',
  cityId: 'test-city',
  operatorIds: ['op-a'],
  modes: ['bus'],
  kind: 'authorized_custom_api',
  access: 'api_key_required',
  name: 'Authorized REST GPS Feed (Proxied)',
  endpoint: 'https://vendor.example.com/blocked-direct',
  format: 'json',
  attribution: 'Test Authorized Partner Feed',
  isOfficial: true,
  isLiveSource: true,
  transport: 'polling',
  auth: {
    type: 'backend_proxy',
    envKeyHint: 'TEST_PARTNER_KEY',
    proxyPath: '/api/proxy/test-city/vehicles',
  },
  pollIntervalMs: 15_000,
  freshThresholdMs: 60_000,
  delayedThresholdMs: 120_000,
  staleAfterMs: 240_000,
  timeoutMs: 5_000,
  maxRetries: 2,
  retryBaseDelayMs: 5,
  retryMaxDelayMs: 20,
  rateLimitMinIntervalMs: 0,
  enabled: true,
}

describe('Phase 6: GTFS-RT rich telemetry & REST JSON provider adapters', () => {
  it('decodes extended GTFS-RT fields (label, license plate, stop sequence, status, occupancy)', () => {
    const ts = 1_766_800_000
    const decoded = decodeGtfsRtVehiclePositions(buildRichGtfsRtFeed(ts))
    assert.equal(decoded.timestamp, ts)
    assert.equal(decoded.vehicles.length, 1)
    const v = decoded.vehicles[0]!
    assert.equal(v.id, 'KA01F9999')
    assert.equal(v.label, 'KA-01-F-9999')
    assert.equal(v.licensePlate, 'KA01F9999')
    assert.equal(v.currentStopSequence, 14)
    assert.equal(v.currentStopId, 'stop-14')
    assert.equal(v.vehicleStatus, 'IN_TRANSIT_TO')
    assert.equal(v.occupancyStatus, 'FEW_SEATS_AVAILABLE')
    assert.equal(formatOccupancyStatus(v.occupancyStatus), 'Few seats available')
    assert.equal(formatVehicleStopStatus(v.vehicleStatus), 'In transit')
  })

  it('decodes authorized REST JSON payloads through backend proxy and converts km/h to m/s', async () => {
    const requestedUrls: string[] = []
    const nowIso = '2026-12-27T10:00:00Z'
    const nowMs = Date.parse(nowIso) + 20_000
    const payload = {
      meta: { generatedAt: nowIso },
      data: {
        buses: [
          {
            vehicleId: 'BUS-101',
            route: '14A',
            trip: 'T-101',
            operator: 'op-a',
            label: 'City 101',
            pos: { lat: 12.9141, lon: 74.856, heading: 400, speedKmh: 36 },
            ts: nowIso,
            status: 'STOPPED_AT',
            occupancy: 'STANDING_ROOM_ONLY',
          },
          {
            vehicleId: 'BAD-COORD',
            route: '14A',
            pos: { lat: Number.NaN, lon: 74.856 },
            ts: nowIso,
          },
          {
            vehicleId: 'INVALID-LAT',
            route: '14A',
            pos: { lat: 95, lon: 74.856 },
            ts: nowIso,
          },
          {
            vehicleId: 'OUT-OF-CITY',
            route: '99',
            pos: { lat: 28.6139, lon: 77.209 }, // Delhi
            ts: nowIso,
          },
        ],
      },
    }

    const mapping = {
      vehiclesPath: 'data.buses',
      feedTimestampPath: 'meta.generatedAt',
      idField: 'vehicleId',
      routeIdField: 'route',
      tripIdField: 'trip',
      operatorIdField: 'operator',
      labelField: 'label',
      latField: 'pos.lat',
      lonField: 'pos.lon',
      bearingField: 'pos.heading',
      speedField: 'pos.speedKmh',
      speedUnit: 'kmh' as const,
      timestampField: 'ts',
      timestampFormat: 'iso' as const,
      vehicleStatusField: 'status',
      occupancyStatusField: 'occupancy',
    }

    const decoded = decodeRestJsonVehiclePayload(payload, mapping, 'op-a')
    // NaN coordinates are filtered during REST decoding; out-of-range lat=95 is caught by normalizer.
    assert.equal(decoded.records.length, 3)
    assert.equal(decoded.records[0]!.speedMps, 10)

    const adapter = createRestJsonProviderAdapter({
      city: TEST_LIVE_CITY,
      provider: REST_PROVIDER,
      mapping,
      bounds: { south: 12.68, west: 74.65, north: 13.15, east: 75.1 },
      fetchImpl: async (input) => {
        requestedUrls.push(String(input))
        return new Response(JSON.stringify(payload), { status: 200 })
      },
    })

    assert.equal(adapter.isConfigured(), true)
    const result = await adapter.fetchFeed({ nowMs })
    assert.deepEqual(requestedUrls, ['/api/proxy/test-city/vehicles'])
    assert.equal(result.normalized.droppedInvalid, 1)
    assert.equal(result.normalized.droppedOutOfBounds, 1)
    assert.equal(result.normalized.vehicles.length, 1)

    const bus = result.normalized.vehicles[0]!
    assert.equal(bus.vehicleKey, 'test-city:op-a:BUS-101')
    assert.equal(bus.bearing, 40) // wrapped 400 -> 40
    assert.equal(bus.speedMps, 10)
    assert.equal(bus.trackingState, 'LIVE')
    assert.equal(bus.isLiveSource, true)
    assert.equal(bus.sourceAttribution, 'Test Authorized Partner Feed')
    assert.equal(bus.vehicleStatus, 'STOPPED_AT')
    assert.equal(bus.occupancyStatus, 'STANDING_ROOM_ONLY')
  })

  it('blocks unsafe provider configs that leak credentials into frontend URLs', () => {
    const leakyUrlProvider: DataProvider = {
      ...REST_PROVIDER,
      auth: { type: 'none' },
      endpoint: 'https://vendor.example.com/buses?api_key=SECRET123',
    }
    assert.match(validateProviderSecurity(leakyUrlProvider) ?? '', /embeds credentials/i)

    const unproxiedKeyProvider: DataProvider = {
      ...REST_PROVIDER,
      auth: { type: 'api_key_header', envKeyHint: 'VENDOR_KEY' },
    }
    assert.match(validateProviderSecurity(unproxiedKeyProvider) ?? '', /backend proxy/i)
  })

  it('enforces composite vehicle keys across cities and operators', () => {
    const blrKey = makeCompositeKey('bengaluru', 'bmtc', '1234')
    const mlrKey = makeCompositeKey('mangaluru', 'dk-private', '1234')
    const ksrtcKey = makeCompositeKey('mangaluru', 'ksrtc-mangaluru', '1234')
    assert.notEqual(blrKey, mlrKey)
    assert.notEqual(mlrKey, ksrtcKey)
    assert.deepEqual(parseCompositeKey(blrKey), {
      cityId: 'bengaluru',
      operatorId: 'bmtc',
      entityId: '1234',
    })
  })
})

describe('Phase 6: Freshness states, retry/backoff, and rate limits', () => {
  it('maps provenance and age onto LIVE, STALE, ESTIMATED, SCHEDULED, UNAVAILABLE', () => {
    assert.equal(
      resolveTrackingFreshnessState({ isLiveSource: true, trackingSource: 'LIVE', freshness: 'live' }),
      'LIVE',
    )
    assert.equal(
      resolveTrackingFreshnessState({ isLiveSource: true, trackingSource: 'LIVE', freshness: 'delayed' }),
      'LIVE',
    )
    assert.equal(
      resolveTrackingFreshnessState({ isLiveSource: true, trackingSource: 'LIVE', freshness: 'stale' }),
      'STALE',
    )
    assert.equal(
      resolveTrackingFreshnessState({ isLiveSource: false, trackingSource: 'LIVE', freshness: 'live' }),
      'ESTIMATED',
    )
    assert.equal(
      resolveTrackingFreshnessState({ isLiveSource: false, trackingSource: 'SCHEDULED', freshness: 'unknown' }),
      'SCHEDULED',
    )
    assert.equal(
      resolveTrackingFreshnessState({ isLiveSource: false, trackingSource: 'UNAVAILABLE', freshness: 'unknown' }),
      'UNAVAILABLE',
    )
  })

  it('reclassifies vehicles from LIVE to STALE as wall clock advances', () => {
    const baseMs = 1_766_800_000_000
    const bmtcRt = BENGALURU_PROVIDERS.find((p) => p.id === 'reclaim-bmtc-rt')!
    const feed = normalizeVehiclePositions(
      [{ id: 'b1', routeId: 'r1', lat: 12.97, lon: 77.59, observedAtMs: baseMs }],
      { cityId: 'bengaluru', provider: bmtcRt, feedTimestampMs: baseMs, receivedAtMs: baseMs + 10_000 },
    )
    assert.equal(feed.vehicles[0]!.trackingState, 'LIVE')

    const later = reclassifyVehicleFreshness(feed.vehicles, baseMs + 220_000, {
      freshThresholdMs: 90_000,
      delayedThresholdMs: 180_000,
    })
    assert.equal(later[0]!.trackingState, 'STALE')
    assert.equal(later[0]!.freshness, 'stale')
  })

  it('retries transient errors with exponential backoff and enforces rate-limit spacing', async () => {
    const state = createProviderPolicyState()
    let calls = 0
    const res = await executeWithProviderPolicy(
      async () => {
        calls++
        if (calls < 3) throw new Error('temporary network blip')
        return 'ok'
      },
      { provider: REST_PROVIDER, policyState: state, jitterRatio: 0 },
    )
    assert.equal(res.result, 'ok')
    assert.equal(res.attempts, 3)
    assert.equal(state.successCount, 1)
    assert.equal(state.failedRequestCount, 2)
    assert.equal(state.consecutiveFailures, 0)

    assert.equal(computeBackoffDelayMs(0, { baseDelayMs: 1000, maxDelayMs: 10_000, jitterRatio: 0 }), 1000)
    assert.equal(computeBackoffDelayMs(2, { baseDelayMs: 1000, maxDelayMs: 10_000, jitterRatio: 0 }), 4000)
    assert.equal(computeBackoffDelayMs(5, { baseDelayMs: 1000, maxDelayMs: 10_000, jitterRatio: 0 }), 10_000)

    // Rate-limit minimum interval check
    const limitedState = createProviderPolicyState()
    const limitedProvider: DataProvider = { ...REST_PROVIDER, rateLimitMinIntervalMs: 10_000 }
    let t = 100_000
    await executeWithProviderPolicy(async () => 'first', {
      provider: limitedProvider,
      policyState: limitedState,
      nowMs: () => t,
    })
    t += 2_000
    await assert.rejects(
      executeWithProviderPolicy(async () => 'too-soon', {
        provider: limitedProvider,
        policyState: limitedState,
        nowMs: () => t,
      }),
      RateLimitError,
    )
  })
})

describe('Phase 6: Shared ETA engine', () => {
  const nowMs = 1_766_800_000_000

  it('computes high-confidence along-route LIVE ETA when GPS and speed are fresh', () => {
    const eta = calculateEta({
      routeDistanceMeters: 1_200,
      geometrySource: 'route_shape',
      trackingState: 'LIVE',
      observedAtMs: nowMs - 10_000,
      nowMs,
      speedMps: 10,
      stopsRemaining: 1,
    })
    assert.equal(eta.available, true)
    assert.equal(eta.trackingState, 'LIVE')
    assert.equal(eta.evidenceSource, 'live_gps_speed')
    assert.equal(eta.geometrySource, 'route_shape')
    assert.equal(eta.confidence, 'high')
    assert.equal(eta.minutes, 2)
    assert.equal(formatEtaLabel(eta), '~2 min')
  })

  it('labels missing route geometry fallback as ESTIMATED with range and low confidence', () => {
    const eta = calculateEta({
      vehiclePosition: { lat: 12.97, lon: 77.59 },
      targetStopPosition: { lat: 12.98, lon: 77.59 },
      trackingState: 'LIVE',
      observedAtMs: nowMs - 15_000,
      nowMs,
      speedMps: 8,
      allowStraightLineFallback: true,
    })
    assert.equal(eta.available, true)
    assert.equal(eta.trackingState, 'ESTIMATED')
    assert.equal(eta.geometrySource, 'straight_line_fallback')
    assert.equal(eta.confidence, 'low')
    assert.equal(eta.showRange, true)
    assert.match(formatEtaLabel(eta), /^~\d+–\d+ min$/)
  })

  it('never labels schedule or historical speed estimates as LIVE and withholds stale ETA', () => {
    const stale = calculateEta({
      routeDistanceMeters: 800,
      trackingState: 'LIVE',
      observedAtMs: nowMs - 300_000,
      nowMs,
      speedMps: 9,
    })
    assert.equal(stale.available, false)
    assert.equal(stale.trackingState, 'STALE')
    assert.equal(formatEtaLabel(stale), 'ETA unavailable')

    const sched = calculateEta({
      trackingState: 'SCHEDULED',
      scheduledArrivalAtMs: nowMs + 300_000,
      nowMs,
    })
    assert.equal(sched.available, true)
    assert.equal(sched.trackingState, 'SCHEDULED')
    assert.equal(sched.evidenceSource, 'schedule_timetable')
    assert.equal(formatEtaLabel(sched), 'Sched. 5 min')

    const hist = calculateEta({
      routeDistanceMeters: 1_500,
      trackingState: 'LIVE',
      observedAtMs: nowMs - 10_000,
      nowMs,
      speedMps: 0.2,
      historicalSpeedMps: 5,
      historicalSourceLabel: 'verified-corridor-stats',
    })
    assert.equal(hist.available, true)
    assert.equal(hist.trackingState, 'ESTIMATED')
    assert.equal(hist.evidenceSource, 'historical_speed')
    assert.equal(hist.showRange, true)

    const wrongWay = calculateEta({
      routeDistanceMeters: 600,
      trackingState: 'LIVE',
      observedAtMs: nowMs - 5_000,
      nowMs,
      speedMps: 8,
      headingDeg: 180,
      routeHeadingDeg: 5,
    })
    assert.equal(wrongWay.available, false)
    assert.match(wrongWay.basis, /opposes/i)
  })

  it('integrates shared ETA engine cleanly into routeProgress.ts', () => {
    const stops = new Map<string, Stop>([
      ['s1', { id: 's1', name: 'Origin', lat: 12.97, lon: 77.58, routes: ['r1'] }],
      ['s2', { id: 's2', name: 'Mid', lat: 12.97, lon: 77.59, routes: ['r1'] }],
      ['s3', { id: 's3', name: 'End', lat: 12.97, lon: 77.6, routes: ['r1'] }],
    ])
    const pattern: Pattern = {
      id: 'p1',
      routeId: 'r1',
      direction: '0',
      headsign: 'End',
      shapeId: 'sh1',
      stopIds: ['s1', 's2', 's3'],
    }
    const vehicle: Vehicle = {
      id: 'v1',
      routeId: 'r1',
      tripId: 't1',
      lat: 12.97,
      lon: 77.584,
      bearing: 90,
      speed: 8,
      timestamp: 1_766_800_000,
    }
    const matched = closestPattern([pattern], stops, vehicle)
    assert.equal(matched?.id, 'p1')
    const progress = computeBusTripProgress(
      pattern,
      [
        [77.58, 12.97],
        [77.59, 12.97],
        [77.6, 12.97],
      ],
      stops,
      vehicle,
      { nowSec: 1_766_800_020 },
    )
    assert.equal(progress?.trackingState, 'LIVE')
    assert.equal(progress?.nextStopEta?.available, true)
    assert.equal(progress?.nextStopEta?.geometrySource, 'route_shape')
  })
})

describe('Phase 6: Multi-provider orchestrator, city isolation, and Mangaluru safety', () => {
  it('deduplicates vehicles across providers, tracks health metrics, and isolates cityEpoch', async () => {
    const cache = new CityCacheManager()
    let now = 1_766_800_100_000
    let activeEpoch = 1
    let failSecond = false

    const makeAdapter = (id: string, vehicles: AdapterFeedResult['normalized']['vehicles']): LiveTrackingProviderAdapter => {
      const provider: DataProvider = {
        ...REST_PROVIDER,
        id,
        name: id,
      }
      return {
        provider,
        metadata: { providerId: id, sourceName: id, isOfficial: true },
        isConfigured: () => true,
        fetchFeed: async () => {
          if (id === 'prov-b' && failSecond) throw new Error('upstream 503')
          return {
            latencyMs: id === 'prov-a' ? 42 : 85,
            normalized: {
              cityId: 'test-city',
              providerId: id,
              mode: 'bus',
              trackingSource: 'LIVE',
              trackingState: 'LIVE',
              isLiveSource: true,
              feedTimestampMs: now - 10_000,
              receivedAtMs: now,
              vehicles,
              countsByState: { LIVE: vehicles.length, STALE: 0, ESTIMATED: 0, SCHEDULED: 0, UNAVAILABLE: 0 },
              droppedOutOfBounds: 0,
              droppedInvalid: 0,
              metadata: { providerId: id, sourceName: id, isOfficial: true },
              health: {
                providerId: id,
                cityId: 'test-city',
                status: 'ok',
                connectivity: 'connected',
                trackingState: 'LIVE',
                lastAttemptAtMs: now,
                lastSuccessAtMs: now,
                feedTimestampMs: now - 10_000,
                recordCount: vehicles.length,
              },
            },
          }
        },
      }
    }

    const basePos = {
      vehicleKey: 'test-city:op-a:BUS-1',
      vehicleId: 'BUS-1',
      cityId: 'test-city',
      operatorId: 'op-a',
      providerId: 'prov-a',
      mode: 'bus' as const,
      routeId: '14A',
      lat: 12.914,
      lon: 74.856,
      observedAtMs: now - 30_000,
      receivedAtMs: now,
      ageSeconds: 30,
      freshness: 'live' as const,
      trackingState: 'LIVE' as const,
      trackingSource: 'LIVE' as const,
      isLiveSource: true,
    }
    const fresherPos = {
      ...basePos,
      providerId: 'prov-b',
      lat: 12.915,
      observedAtMs: now - 5_000,
      ageSeconds: 5,
    }

    const orch = createMultiProviderOrchestrator({
      cityId: 'test-city',
      adapters: [makeAdapter('prov-a', [basePos]), makeAdapter('prov-b', [fresherPos])],
      cache,
      cityEpoch: 1,
      getCurrentEpoch: () => activeEpoch,
      nowMs: () => now,
    })

    const snap = await orch.refreshAll()
    assert.equal(snap.vehicles.length, 1)
    assert.equal(snap.droppedDuplicates, 1)
    assert.equal(snap.vehicles[0]!.lat, 12.915) // fresher position wins
    assert.equal(snap.healthByProvider['prov-a']!.latencyMs, 42)
    assert.equal(snap.healthByProvider['prov-b']!.latencyMs, 85)
    assert.equal(snap.countsByState.LIVE, 1)

    // Fail second provider and confirm independent health reporting
    failSecond = true
    const afterFail = await orch.refreshAll({ force: true })
    assert.equal(afterFail.healthByProvider['prov-a']!.status, 'ok')
    assert.equal(afterFail.healthByProvider['prov-b']!.status, 'error')
    assert.equal(afterFail.healthByProvider['prov-b']!.connectivity, 'disconnected')

    // Advance wall clock past delayed threshold -> locally reclassified to STALE
    now += 200_000
    const staleTick = orch.tickFreshness()
    assert.equal(staleTick.countsByState.STALE, 1)
    assert.equal(staleTick.trackingState, 'STALE')

    // Advance past hard expiry window (staleAfterMs = 240_000) -> both provider entries expire
    now += 60_000
    const ticked = orch.tickFreshness()
    assert.equal(ticked.staleRemovedCount, 2)
    assert.equal(ticked.vehicles.length, 0)

    // City switch invalidates epoch so updates are ignored cleanly
    activeEpoch = 2
    orch.dispose()
    assert.equal(cache.has('bengaluru', 'live-tracking:prov-a'), false)
  })

  it('uses city-specific projection and stops extrapolating stale vehicles in bus-motion', () => {
    const mlrProjection = createEquirectangularProjection(12.9141, 74.856)
    const engine = createBusMotionEngine({ projection: mlrProjection, staleAfterMs: 60_000 })
    engine.update(
      [{ id: 'm1', routeId: 'r1', tripId: '', lat: 12.9141, lon: 74.856, bearing: 90, timestamp: 0 }],
      0,
    )
    engine.update(
      [{ id: 'm1', routeId: 'r1', tripId: '', lat: 12.9141, lon: 74.859, bearing: 90, timestamp: 20 }],
      20_000,
    )
    const moving = engine.poseAt('m1', 35_000)!
    assert.equal(moving.isStale, false)
    assert.ok(moving.lon > 74.856 && moving.lon < 74.859)

    // Way past stale window: vehicle stops extrapolating and flags isStale = true
    const stalePose = engine.poseAt('m1', 200_000)!
    const wayLaterPose = engine.poseAt('m1', 600_000)!
    assert.equal(stalePose.isStale, true)
    assert.equal(stalePose.speedMps, 0)
    assert.equal(stalePose.lon, wayLaterPose.lon)
    assert.equal(stalePose.lat, wayLaterPose.lat)
  })

  it('makes zero unauthorized requests for Mangaluru and keeps all future contracts disabled', async () => {
    let calls = 0
    const mockFetch: typeof fetch = async () => {
      calls++
      throw new Error('Unauthorized fetch attempted for Mangaluru')
    }

    assert.equal(MANGALURU_CITY.availability.busRealtime, 'unavailable')
    assert.equal(MANGALURU_CITY.features.hasLiveBusTracking, false)
    assert.equal(MANGALURU_PROVIDERS.some((p) => p.isLiveSource), false)
    for (const contract of MANGALURU_FUTURE_PROVIDER_CONTRACTS) {
      assert.equal(contract.enabled, false)
      assert.equal(contract.endpoint, '')
      const adapter = createGtfsRealtimeAdapter({
        city: MANGALURU_CITY,
        provider: contract,
        fetchImpl: mockFetch,
      })
      assert.equal(adapter.isConfigured(), false)
      const res = await adapter.fetchFeed()
      assert.equal(res.normalized.trackingState, 'UNAVAILABLE')
      assert.equal(res.normalized.vehicles.length, 0)
    }

    const res = await fetchNormalizedVehicles({ city: MANGALURU_CITY, fetchImpl: mockFetch })
    assert.equal(res.normalized.trackingState, 'UNAVAILABLE')
    assert.equal(calls, 0)
  })
})
