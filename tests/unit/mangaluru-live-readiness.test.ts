import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { MANGALURU_CITY } from '../../src/cities/mangaluru/config.ts'
import {
  MANGALURU_FUTURE_PROVIDER_CONTRACTS,
  MANGALURU_PROVIDER_REST_MAPPINGS,
  MANGALURU_PROVIDERS,
} from '../../src/cities/mangaluru/providers.ts'
import {
  MANGALURU_PROXY_ENV_VARS,
  MANGALURU_PROXY_ROUTES,
  MANGALURU_SENSITIVE_FIELD_DENYLIST,
  normalizeMangaluruRouteNumber,
  resolveMangaluruOperatorId,
  resolveMangaluruRouteId,
  sanitizeUpstreamVehicleForProxy,
  type MangaluruNormalizedProxyPayload,
} from '../../src/cities/mangaluru/proxy-contract.ts'
import { createEquirectangularProjection } from '../../src/core/geo.ts'
import type { DataProvider } from '../../src/core/models/index.ts'
import {
  createLiveTrackingAdapter,
  createMultiProviderOrchestrator,
  DEFAULT_REST_JSON_MAPPING,
} from '../../src/data/providers/index.ts'
import { createBusMotionEngine } from '../../src/features/bmtc/bus-motion.ts'
import { unpackBusRoutes, type PackedBusRoutes } from '../../src/features/bmtc/bus-network.ts'
import { nearestBuses } from '../../src/features/bmtc/nearby-buses.ts'
import { getVehicleKey, type Vehicle } from '../../src/types.ts'

const packedMlrRoutes = JSON.parse(
  readFileSync(new URL('../../public/data/cities/mangaluru/bus/routes.json', import.meta.url), 'utf8'),
) as PackedBusRoutes
const mlrRoutes = unpackBusRoutes(packedMlrRoutes).routes

describe('Mangaluru Live Readiness: format-based adapter dispatch', () => {
  const nowMs = Date.parse('2026-12-27T12:00:00Z')

  it('dispatches json providers to REST/JSON adapter and decodes normalized proxy payload', async () => {
    const requested: string[] = []
    const jsonProvider: DataProvider = {
      id: 'mangaluru-mscl-test',
      cityId: 'mangaluru',
      operatorIds: ['dk-private'],
      modes: ['bus'],
      kind: 'authorized_custom_api',
      access: 'partner_restricted',
      name: 'Test MSCL Proxy',
      endpoint: '',
      format: 'json',
      attribution: 'Test MSCL',
      isOfficial: true,
      isLiveSource: true,
      auth: {
        type: 'backend_proxy',
        envKeyHint: MANGALURU_PROXY_ENV_VARS.mscl.apiKey,
        proxyPath: MANGALURU_PROXY_ROUTES.mscl,
      },
      enabled: true,
    }
    const payload: MangaluruNormalizedProxyPayload = {
      providerId: jsonProvider.id,
      feedTimestampMs: nowMs - 5_000,
      rejectedCount: 0,
      unmappedRouteCount: 0,
      vehicles: [
        {
          vehicleId: '101',
          routeId: 'mlr-2c',
          operatorId: 'dk-private',
          licensePlate: 'KA19AA1010',
          lat: 12.9141,
          lon: 74.856,
          bearing: 90,
          speedMps: 7.5,
          observedAtMs: nowMs - 5_000,
          vehicleStatus: 'IN_TRANSIT_TO',
          occupancyStatus: 'FEW_SEATS_AVAILABLE',
        },
      ],
    }

    const adapter = createLiveTrackingAdapter({
      city: MANGALURU_CITY,
      provider: jsonProvider,
      restMapping: MANGALURU_PROVIDER_REST_MAPPINGS['mangaluru-mscl-iccc-rt-pending'],
      fetchImpl: async (input) => {
        requested.push(String(input))
        return new Response(JSON.stringify(payload), { status: 200 })
      },
    })

    assert.equal(adapter.isConfigured(), true)
    const res = await adapter.fetchFeed({ nowMs })
    assert.deepEqual(requested, [MANGALURU_PROXY_ROUTES.mscl])
    assert.equal(res.normalized.vehicles.length, 1)
    assert.equal(res.normalized.vehicles[0]!.vehicleKey, 'mangaluru:dk-private:101')
    assert.equal(res.normalized.vehicles[0]!.licensePlate, 'KA19AA1010')
    assert.equal(res.normalized.vehicles[0]!.trackingState, 'LIVE')
  })

  it('dispatches protobuf providers to GTFS-RT adapter and returns unavailable for unsupported formats', async () => {
    const pbProvider: DataProvider = {
      id: 'mangaluru-ksrtc-test',
      cityId: 'mangaluru',
      operatorIds: ['ksrtc-mangaluru'],
      modes: ['bus'],
      kind: 'gtfs_rt_vehicle_positions',
      access: 'partner_restricted',
      name: 'Test KSRTC RT',
      endpoint: '',
      format: 'protobuf',
      attribution: 'Test KSRTC',
      isOfficial: true,
      isLiveSource: true,
      auth: {
        type: 'backend_proxy',
        envKeyHint: MANGALURU_PROXY_ENV_VARS.ksrtc.token,
        proxyPath: MANGALURU_PROXY_ROUTES.ksrtc,
      },
      enabled: true,
    }
    const pbAdapter = createLiveTrackingAdapter({ city: MANGALURU_CITY, provider: pbProvider })
    assert.equal(pbAdapter.isConfigured(), true)
    assert.equal(pbAdapter.provider.format, 'protobuf')

    const unsupported: DataProvider = {
      ...pbProvider,
      id: 'bad-format',
      kind: 'gtfs_static',
      format: 'binary_tiles',
    }
    const badAdapter = createLiveTrackingAdapter({ city: MANGALURU_CITY, provider: unsupported })
    assert.equal(badAdapter.isConfigured(), false)
    const res = await badAdapter.fetchFeed({ nowMs })
    assert.equal(res.normalized.trackingState, 'UNAVAILABLE')
    assert.equal(res.normalized.vehicles.length, 0)
  })
})

describe('Mangaluru Live Readiness: multi-operator composite vehicleKey collision safety', () => {
  it('keeps colliding bare IDs separate across orchestrator, motion engine, and nearby search', async () => {
    const nowMs = Date.parse('2026-12-27T12:00:00Z')
    const makeRestProvider = (id: string, operatorId: string, proxyPath: string): DataProvider => ({
      id,
      cityId: 'mangaluru',
      operatorIds: [operatorId],
      modes: ['bus'],
      kind: 'authorized_custom_api',
      access: 'partner_restricted',
      name: id,
      endpoint: '',
      format: 'json',
      attribution: id,
      isOfficial: true,
      isLiveSource: true,
      auth: { type: 'backend_proxy', proxyPath },
      enabled: true,
    })

    const msclAdapter = createLiveTrackingAdapter({
      city: MANGALURU_CITY,
      provider: makeRestProvider('mscl-op', 'dk-private', MANGALURU_PROXY_ROUTES.mscl),
      restMapping: DEFAULT_REST_JSON_MAPPING,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            feedTimestampMs: nowMs - 5_000,
            vehicles: [
              {
                vehicleId: '101',
                routeId: 'mlr-1a',
                operatorId: 'dk-private',
                lat: 12.9141,
                lon: 74.856,
                bearing: 90,
                speedMps: 6,
                observedAtMs: nowMs - 5_000,
              },
            ],
          }),
          { status: 200 },
        ),
    })

    const ksrtcAdapter = createLiveTrackingAdapter({
      city: MANGALURU_CITY,
      provider: makeRestProvider('ksrtc-op', 'ksrtc-mangaluru', MANGALURU_PROXY_ROUTES.ksrtc),
      restMapping: DEFAULT_REST_JSON_MAPPING,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            feedTimestampMs: nowMs - 5_000,
            vehicles: [
              {
                vehicleId: '101', // same bare ID as dk-private
                routeId: 'mlr-2c',
                operatorId: 'ksrtc-mangaluru',
                lat: 12.918,
                lon: 74.86,
                bearing: 180,
                speedMps: 8,
                observedAtMs: nowMs - 5_000,
              },
            ],
          }),
          { status: 200 },
        ),
    })

    const orch = createMultiProviderOrchestrator({
      cityId: 'mangaluru',
      adapters: [msclAdapter, ksrtcAdapter],
      nowMs: () => nowMs,
    })
    const snap = await orch.refreshAll()
    assert.equal(snap.vehicles.length, 2)
    assert.equal(snap.droppedDuplicates, 0)
    assert.deepEqual(
      snap.legacyVehicles.map((v) => v.vehicleKey).sort(),
      ['mangaluru:dk-private:101', 'mangaluru:ksrtc-mangaluru:101'],
    )

    // Motion engine isolates both vehicles by composite vehicleKey.
    const motion = createBusMotionEngine({
      projection: createEquirectangularProjection(12.9141, 74.856),
      staleAfterMs: 60_000,
    })
    motion.update(snap.legacyVehicles, 1_000)
    const posePrivate = motion.poseAt('mangaluru:dk-private:101', 1_000)!
    const poseKsrtc = motion.poseAt('mangaluru:ksrtc-mangaluru:101', 1_000)!
    assert.ok(Math.abs(posePrivate.lat - 12.9141) < 0.0005)
    assert.ok(Math.abs(poseKsrtc.lat - 12.918) < 0.0005)

    // Nearby search excludes only the exact composite vehicleKey.
    const nearby = nearestBuses(
      snap.legacyVehicles,
      motion,
      { lat: 12.9141, lon: 74.856 },
      { radius: 2_000, most: 10, nowMs: 1_000, except: 'mangaluru:dk-private:101' },
    )
    assert.equal(nearby.length, 1)
    assert.equal(getVehicleKey(nearby[0]!), 'mangaluru:ksrtc-mangaluru:101')

    // Legacy vehicle without vehicleKey still falls back cleanly to bare id.
    const legacy: Vehicle = { id: 'KA01F1234', routeId: 'r1', tripId: '', lat: 12.97, lon: 77.59, timestamp: 1 }
    assert.equal(getVehicleKey(legacy), 'KA01F1234')

    // Stale GPS flags isStale=true and zeros speed without indefinite extrapolation.
    const stalePose = motion.poseAt('mangaluru:dk-private:101', 300_000)!
    assert.equal(stalePose.isStale, true)
    assert.equal(stalePose.speedMps, 0)

    orch.dispose()
  })
})

describe('Mangaluru Live Readiness: proxy sanitizer, route matching & security', () => {
  const nowMs = Date.parse('2026-12-27T12:00:00Z')

  it('strips all sensitive AIS-140/PII/credential fields via allow-list sanitization', () => {
    const dirty: Record<string, unknown> = {
      vehicleId: 'KA19-BUS-7',
      routeNumber: '2-C',
      agency: 'DKBOA',
      label: 'Express 7',
      licensePlate: 'KA19AB1234',
      lat: 12.9141,
      lon: 74.856,
      bearing: 375,
      speedKmh: 36,
      observedAtMs: nowMs - 10_000,
      vehicleStatus: 'STOPPED_AT',
      occupancyStatus: 'MANY_SEATS_AVAILABLE',
    }
    for (const field of MANGALURU_SENSITIVE_FIELD_DENYLIST) {
      dirty[field] = 'SENSITIVE-VALUE'
    }

    const res = sanitizeUpstreamVehicleForProxy(dirty, {
      fallbackOperatorId: 'dk-private',
      routes: mlrRoutes,
      nowMs,
    })

    assert.equal(res.rejectReason, undefined)
    assert.equal(res.routeMatchStatus, 'normalized_number')
    assert.ok(res.vehicle)
    assert.equal(res.vehicle.routeId, 'mlr-2c')
    assert.equal(res.vehicle.operatorId, 'dk-private')
    assert.equal(res.vehicle.bearing, 15)
    assert.equal(res.vehicle.speedMps, 10)
    const keys = Object.keys(res.vehicle)
    for (const field of MANGALURU_SENSITIVE_FIELD_DENYLIST) {
      assert.equal(keys.includes(field), false, `Sensitive field "${field}" leaked through proxy sanitizer`)
    }
  })

  it('validates coordinates, bounds, timestamps, outlier speeds, and route matching without guessing', () => {
    assert.equal(
      sanitizeUpstreamVehicleForProxy({ lat: 12.91, lon: 74.85, observedAtMs: nowMs }, {
        fallbackOperatorId: 'dk-private',
        routes: mlrRoutes,
        nowMs,
      }).rejectReason,
      'missing_vehicle_id',
    )
    assert.equal(
      sanitizeUpstreamVehicleForProxy({ vehicleId: 'v1', lat: 99, lon: 74.85, observedAtMs: nowMs }, {
        fallbackOperatorId: 'dk-private',
        routes: mlrRoutes,
        nowMs,
      }).rejectReason,
      'invalid_coordinates',
    )
    assert.equal(
      sanitizeUpstreamVehicleForProxy({ vehicleId: 'v1', lat: 12.9716, lon: 77.5946, observedAtMs: nowMs }, {
        fallbackOperatorId: 'dk-private',
        routes: mlrRoutes,
        nowMs,
      }).rejectReason,
      'out_of_bounds',
    )
    assert.equal(
      sanitizeUpstreamVehicleForProxy({ vehicleId: 'v1', lat: 12.91, lon: 74.85, observedAtMs: nowMs - 600_000 }, {
        fallbackOperatorId: 'dk-private',
        routes: mlrRoutes,
        nowMs,
      }).rejectReason,
      'stale_timestamp',
    )
    assert.equal(
      sanitizeUpstreamVehicleForProxy({ vehicleId: 'v1', lat: 12.91, lon: 74.85, observedAtMs: nowMs + 120_000 }, {
        fallbackOperatorId: 'dk-private',
        routes: mlrRoutes,
        nowMs,
      }).rejectReason,
      'future_timestamp',
    )

    const outlierSpeed = sanitizeUpstreamVehicleForProxy(
      { vehicleId: 'v1', routeNumber: 'UNKNOWN-999', lat: 12.91, lon: 74.85, speedMps: 80, observedAtMs: nowMs },
      { fallbackOperatorId: 'ksrtc-mangaluru', routes: mlrRoutes, nowMs },
    )
    assert.equal(outlierSpeed.vehicle?.speedMps, undefined)
    assert.equal(outlierSpeed.routeMatchStatus, 'unmapped')
    assert.equal(outlierSpeed.vehicle?.routeId, '')
    assert.equal(outlierSpeed.vehicle?.operatorId, 'ksrtc-mangaluru')

    assert.equal(normalizeMangaluruRouteNumber(' 02-c '), '2C')
    assert.deepEqual(resolveMangaluruRouteId('mlr-1a', mlrRoutes), { routeId: 'mlr-1a', status: 'exact' })
    assert.deepEqual(resolveMangaluruRouteId('01 A', mlrRoutes), { routeId: 'mlr-1a', status: 'normalized_number' })
    assert.deepEqual(resolveMangaluruRouteId('999Z', mlrRoutes), { routeId: '', status: 'unmapped' })
    assert.equal(resolveMangaluruOperatorId('KSRTC Mangaluru'), 'ksrtc-mangaluru')
    assert.equal(resolveMangaluruOperatorId('MSCL / DKBOA'), 'dk-private')
  })

  it('keeps proxy env var names server-only, Mangaluru flags disabled, and UI gaps fixed', () => {
    for (const group of Object.values(MANGALURU_PROXY_ENV_VARS)) {
      for (const envName of Object.values(group)) {
        assert.equal(envName.startsWith('VITE_'), false, `Env var ${envName} must never be exposed via VITE_`)
      }
    }
    assert.equal(MANGALURU_CITY.availability.busRealtime, 'unavailable')
    assert.equal(MANGALURU_CITY.features.hasLiveBusTracking, false)
    assert.equal(MANGALURU_CITY.features.hasBus3DRide, false)
    assert.equal(MANGALURU_PROVIDERS.some((p) => p.isLiveSource), false)
    for (const contract of MANGALURU_FUTURE_PROVIDER_CONTRACTS) {
      assert.equal(contract.enabled, false)
      assert.equal(contract.endpoint, '')
      assert.equal(contract.auth?.proxyPath, '')
    }

    const panelSrc = readFileSync('src/features/bmtc/components/BusDetailsPanel.tsx', 'utf8')
    assert.ok(panelSrc.includes('canRide3D'))
    assert.ok(panelSrc.includes('vehicle.licensePlate'))
    assert.ok(panelSrc.includes('Stop status'))
    assert.ok(panelSrc.includes('Occupancy'))
    assert.ok(!panelSrc.includes('occupancyLabel ?? stopStatusLabel'))
  })
})
