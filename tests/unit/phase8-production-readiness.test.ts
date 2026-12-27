import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { describe, it } from 'node:test'
import { buildCityJourneyNetworkInput } from '../../src/app/journey-adapter.ts'
import { BENGALURU_CITY } from '../../src/cities/bengaluru/config.ts'
import { MANGALURU_CITY } from '../../src/cities/mangaluru/config.ts'
import { MANGALURU_FUTURE_PROVIDER_CONTRACTS } from '../../src/cities/mangaluru/providers.ts'
import { listCities } from '../../src/cities/index.ts'
import { getCityProviders } from '../../src/cities/config-service.ts'
import { makeCompositeKey, createEmptyTrackingStateCounts } from '../../src/core/models/index.ts'
import {
  JourneyGraphCache,
  buildJourneyGraph,
  computeProviderHealth,
} from '../../src/core/transit/index.ts'
import {
  createMultiProviderOrchestrator,
  validateProviderSecurity,
  type LiveTrackingProviderAdapter,
} from '../../src/data/providers/index.ts'
import {
  unpackBusRoutes,
  unpackBusStops,
  type PackedBusRoutes,
  type PackedBusStops,
} from '../../src/features/bmtc/bus-network.ts'
import type { Pattern, Vehicle } from '../../src/types.ts'

describe('Phase 8: Performance & cache correctness', () => {
  it('skips walking transfer edge construction when skipWalkEdges is true', async () => {
    const packedRoutes = JSON.parse(
      readFileSync('public/data/bus/routes.json', 'utf8'),
    ) as PackedBusRoutes
    const packedStops = JSON.parse(
      readFileSync('public/data/bus/stops.json', 'utf8'),
    ) as PackedBusStops
    const routes = unpackBusRoutes(packedRoutes)
    const stops = await unpackBusStops(packedStops, routes)

    const lightInput = buildCityJourneyNetworkInput({
      city: BENGALURU_CITY,
      busRoutes: routes,
      busStops: stops,
      skipWalkEdges: true,
    })
    const t0 = performance.now()
    const lightGraph = buildJourneyGraph(lightInput)
    const lightMs = performance.now() - t0

    assert.equal(lightGraph.stats.walkEdgeCount, 0)
    assert.ok(lightGraph.stats.nodeCount > 9000)
    assert.ok(lightInput.datasetVersion.includes('|nowalk|'))
    // Lightweight autocomplete graph should avoid spatial grid build overhead.
    assert.ok(lightMs < 1500, `Expected lightweight graph build < 1500ms, got ${lightMs}ms`)
  })

  it('partitions datasetVersion by exact shard IDs and nowalk flag', () => {
    const pA: Record<number, Pattern[]> = { 0: [] }
    const pB: Record<number, Pattern[]> = { 1: [] }
    const inA = buildCityJourneyNetworkInput({ city: MANGALURU_CITY, busPatternShards: pA })
    const inB = buildCityJourneyNetworkInput({ city: MANGALURU_CITY, busPatternShards: pB })
    const inNoWalk = buildCityJourneyNetworkInput({
      city: MANGALURU_CITY,
      busPatternShards: pA,
      skipWalkEdges: true,
    })
    assert.notEqual(inA.datasetVersion, inB.datasetVersion)
    assert.notEqual(inA.datasetVersion, inNoWalk.datasetVersion)
    assert.ok(inA.datasetVersion.includes('p[0]'))
    assert.ok(inB.datasetVersion.includes('p[1]'))
  })

  it('clears outgoing city from JourneyGraphCache without disturbing other cities', () => {
    const cache = new JourneyGraphCache()
    const gBlr = buildJourneyGraph(buildCityJourneyNetworkInput({ city: BENGALURU_CITY }))
    const gMgl = buildJourneyGraph(buildCityJourneyNetworkInput({ city: MANGALURU_CITY }))
    cache.set(gBlr)
    cache.set(gMgl)
    assert.equal(cache.size(), 2)
    cache.clearCity(BENGALURU_CITY.id)
    assert.equal(cache.get(BENGALURU_CITY.id, gBlr.datasetVersion), undefined)
    assert.equal(cache.get(MANGALURU_CITY.id, gMgl.datasetVersion), gMgl)
  })
})

describe('Phase 8: Provider orchestrator single-emit & freshness transitions', () => {
  it('emits once per successful poll, suppresses no-op freshness ticks, and transitions LIVE to STALE', async () => {
    let now = 1_766_000_000_000
    const provider = {
      id: 'test-live-rt',
      cityId: 'bengaluru',
      operatorIds: ['bmtc'],
      modes: ['bus' as const],
      kind: 'gtfs_rt_vehicle_positions' as const,
      access: 'community_hosted' as const,
      name: 'Test Live Feed',
      endpoint: 'https://example.invalid/rt.pb',
      format: 'protobuf' as const,
      attribution: 'Test',
      isOfficial: false,
      isLiveSource: true,
      enabled: true,
      freshThresholdMs: 60_000,
      delayedThresholdMs: 120_000,
      staleAfterMs: 240_000,
    }
    const sampleVehicle = {
      vehicleKey: makeCompositeKey('bengaluru', 'bmtc', 'v1'),
      vehicleId: 'v1',
      cityId: 'bengaluru',
      operatorId: 'bmtc',
      providerId: provider.id,
      mode: 'bus' as const,
      routeId: 'r1',
      lat: 12.97,
      lon: 77.59,
      observedAtMs: now - 5_000,
      receivedAtMs: now,
      ageSeconds: 5,
      freshness: 'live' as const,
      trackingState: 'LIVE' as const,
      trackingSource: 'live_gps' as const,
      isLiveSource: true,
    }
    const adapter: LiveTrackingProviderAdapter = {
      provider,
      metadata: { providerId: provider.id, sourceName: 'Test', isOfficial: false },
      isConfigured: () => true,
      fetchFeed: async () => {
        const counts = createEmptyTrackingStateCounts()
        counts.LIVE = 1
        return {
          latencyMs: 18,
          normalized: {
            vehicles: [sampleVehicle],
            feedTimestampMs: now,
            receivedAtMs: now,
            droppedInvalidCount: 0,
            droppedOutOfBoundsCount: 0,
            countsByState: counts,
            health: computeProviderHealth({
              provider,
              feedTimestampMs: now,
              lastVehicleGpsAtMs: sampleVehicle.observedAtMs,
              receivedAtMs: now,
              recordCount: 1,
              countsByState: counts,
            }),
          },
        }
      },
    }

    let emitCount = 0
    const orchestrator = createMultiProviderOrchestrator({
      cityId: 'bengaluru',
      adapters: [adapter],
      nowMs: () => now,
      onUpdate: () => {
        emitCount++
      },
    })

    await orchestrator.refreshAll()
    // 1 emit for initial loading transition + 1 atomic emit on completion (no duplicate post-apply emit).
    assert.equal(emitCount, 2, `Expected 2 emits (loading + done), got ${emitCount}`)
    assert.equal(orchestrator.getSnapshot().trackingState, 'LIVE')

    // Advancing 10s with no state change must NOT trigger an extra emission.
    now += 10_000
    orchestrator.tickFreshness()
    assert.equal(emitCount, 2)

    // Advancing past delayedThresholdMs (120s) transitions vehicle from LIVE to STALE and emits once.
    now += 130_000
    const staleSnap = orchestrator.tickFreshness()
    assert.equal(emitCount, 3)
    assert.equal(staleSnap.trackingState, 'STALE')
    assert.equal(staleSnap.countsByState.LIVE, 0)
    assert.equal(staleSnap.countsByState.STALE, 1)

    orchestrator.dispose()
  })

  it('excludes stale vehicles from live route speeds in journey adapter', () => {
    const nowMs = 1_766_000_000_000
    const staleVehicle: Vehicle = {
      id: 'v-stale',
      routeId: 'r1',
      tripId: 't1',
      lat: 12.97,
      lon: 77.59,
      speed: 9.0,
      timestamp: Math.round((nowMs - 300_000) / 1000),
      isLiveSource: true,
      trackingState: 'STALE',
    }
    const input = buildCityJourneyNetworkInput({
      city: BENGALURU_CITY,
      liveBusVehicles: [staleVehicle],
      nowMs,
    })
    assert.equal(input.liveRoutes?.size ?? 0, 0)
    assert.ok(input.datasetVersion.includes('|nolive'))
  })
})

describe('Phase 8: Security, provider contracts, and error boundary', () => {
  it('keeps all active city providers free of embedded credentials and keeps pending Mangaluru feeds disabled', () => {
    for (const city of listCities()) {
      for (const provider of getCityProviders(city.id)) {
        assert.equal(
          validateProviderSecurity(provider),
          undefined,
          `Security check failed for provider ${provider.id}`,
        )
      }
    }
    for (const pending of MANGALURU_FUTURE_PROVIDER_CONTRACTS) {
      assert.equal(pending.enabled, false, `${pending.id} must stay disabled without authorization`)
      assert.equal(pending.endpoint, '', `${pending.id} must not configure an unauthorized endpoint`)
    }
  })

  it('keeps AppErrorBoundary mounted at app root and around MapCanvas without leaking stack traces', () => {
    const boundarySrc = readFileSync('src/components/AppErrorBoundary.tsx', 'utf8')
    const mainSrc = readFileSync('src/main.tsx', 'utf8')
    const appSrc = readFileSync('src/App.tsx', 'utf8')
    assert.ok(mainSrc.includes('<AppErrorBoundary'))
    assert.ok(appSrc.includes('<AppErrorBoundary variant="map">'))
    assert.ok(boundarySrc.includes('role="alert"'))
    assert.ok(boundarySrc.includes('.slice(0, 180)'))
    assert.ok(!boundarySrc.includes('error.stack'))
  })
})
