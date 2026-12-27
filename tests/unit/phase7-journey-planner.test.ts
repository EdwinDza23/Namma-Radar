import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { buildCityJourneyNetworkInput } from '../../src/app/journey-adapter.ts'
import { BENGALURU_CITY } from '../../src/cities/bengaluru/config.ts'
import { MANGALURU_CITY } from '../../src/cities/mangaluru/config.ts'
import { makeCompositeKey, type City, type TransitOperator } from '../../src/core/models/index.ts'
import {
  JourneyGraphCache,
  buildJourneyGeoJson,
  buildJourneyGraph,
  defaultProvenance,
  filterAndSortJourneys,
  planMultiCityJourney,
  reorderWaypoints,
  searchJourneyNodes,
  type JourneyGraphPattern,
  type JourneyGraphRoute,
  type JourneyLiveRouteInfo,
  type JourneyStopNode,
  type JourneyTransferRule,
} from '../../src/core/transit/index.ts'
import {
  unpackBusRoutes,
  unpackBusStops,
  type BusNetworkManifest,
  type PackedBusRoutes,
  type PackedBusStops,
} from '../../src/features/bmtc/bus-network.ts'
import type { GtfsFaresSnapshot, MetroFareCatalog } from '../../src/features/metro/metro-fare.types.ts'
import type {
  MetroNetworkSnapshot,
  MetroScheduleSnapshot,
  MetroShapesMap,
} from '../../src/features/metro/metro.types.ts'
import type { Pattern } from '../../src/types.ts'

function makeNode(
  cityId: string,
  operatorId: string,
  id: string,
  name: string,
  lat: number,
  lon: number,
  modes: ('bus' | 'metro' | 'brts' | 'tram' | 'ferry' | 'suburban_rail')[],
  routeIds: string[],
  kind: 'stop' | 'station' = 'stop',
  isInterchange = false,
): JourneyStopNode {
  return {
    key: makeCompositeKey(cityId, operatorId, `${kind}:${id}`),
    id,
    cityId,
    operatorIds: [operatorId],
    modes,
    name,
    lat,
    lon,
    routeIds,
    isInterchange,
    kind,
    isConnected: true,
    provenance: defaultProvenance(`${cityId}-${operatorId}`, `${operatorId} network`, true),
  }
}

function makeRoute(
  cityId: string,
  operatorId: string,
  id: string,
  number: string,
  mode: 'bus' | 'metro' | 'brts' = 'bus',
  color = '#168567',
): JourneyGraphRoute {
  return {
    key: makeCompositeKey(cityId, operatorId, `route:${id}`),
    id,
    cityId,
    operatorId,
    operatorName: operatorId.toUpperCase(),
    operatorShortName: operatorId.toUpperCase(),
    mode,
    number,
    name: `${number} Line`,
    color,
    isJourneyEnabled: true,
    provenance: defaultProvenance(`${cityId}-${operatorId}`, `${operatorId} static`, true),
  }
}

function makeSyntheticCity(id: string, modes: ('bus' | 'metro' | 'brts')[] = ['bus', 'metro']): City {
  return {
    id,
    name: `Test ${id}`,
    state: 'Karnataka',
    country: 'IN',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    languages: ['en'],
    defaultMode: modes[0] ?? 'bus',
    enabledModes: modes,
    status: 'active',
    branding: {
      appName: 'Namma Radar',
      cityTag: id.toUpperCase(),
      tagline: 'Test',
      description: 'Test city',
    },
    map: {
      center: { lat: 12.97, lon: 77.59 },
      defaultZoom: 12,
      minZoom: 9,
      maxZoom: 18,
      projectionAnchor: { lat: 12.97, lon: 77.59 },
      stopsLoadZoom: 12,
      unclusteredZoom: 12,
    },
    dataBasePath: `/data/cities/${id}`,
    datasets: {},
    availability: {
      busStatic: 'ready',
      busRealtime: 'unavailable',
      metroStatic: modes.includes('metro') ? 'ready' : 'unavailable',
      city3DTiles: 'unavailable',
    },
    operatorIds: ['op-bus', 'op-metro'],
    providerIds: [],
    features: {
      hasLiveBusTracking: false,
      hasMetro: modes.includes('metro'),
      hasMetroFares: false,
      hasPlannedCorridors: false,
      has3DCityTiles: false,
      hasBus3DRide: false,
      hasMetro3DRide: false,
      hasWeatherAtmosphere: false,
      hasSessionReplay: false,
    },
    attribution: [],
  }
}

function buildMultimodalFixture() {
  const city = makeSyntheticCity('hubli-test', ['bus', 'metro'])
  const operators: TransitOperator[] = [
    {
      id: 'op-bus',
      cityId: city.id,
      name: 'City Bus Corp',
      shortName: 'CityBus',
      type: 'government',
      modes: ['bus'],
      timezone: 'Asia/Kolkata',
      brandColor: '#0f766e',
      serviceClasses: [{ id: 'ord', label: 'Bus', markerIcon: 'bus-blue', color: '#0f766e' }],
      isVerifiedAgency: true,
      dataVerified: true,
    },
    {
      id: 'op-metro',
      cityId: city.id,
      name: 'City Metro Corp',
      shortName: 'Metro',
      type: 'government',
      modes: ['metro'],
      timezone: 'Asia/Kolkata',
      brandColor: '#7c3aed',
      serviceClasses: [{ id: 'met', label: 'Metro', markerIcon: 'metro-train', color: '#7c3aed' }],
      isVerifiedAgency: true,
      dataVerified: true,
    },
  ]

  // Geometry along a rough east-west corridor:
  // A -> B -> C (Bus R1, one-way eastward)
  // C -> D -> E (Bus R2, continues east)
  // B_M (120m walk from B) -> D_M (100m walk from D) -> E_M (Metro M1, scheduled!)
  // C -> E (Bus R3, express direct from C to E)
  const nodes: JourneyStopNode[] = [
    makeNode(city.id, 'op-bus', 'A', 'Alpha Gate', 12.9700, 77.5700, ['bus'], ['R1']),
    makeNode(city.id, 'op-bus', 'B', 'Beta Circle', 12.9700, 77.5800, ['bus'], ['R1'], 'stop', true),
    makeNode(city.id, 'op-bus', 'C', 'Central Hub', 12.9700, 77.5900, ['bus'], ['R1', 'R2', 'R3'], 'stop', true),
    makeNode(city.id, 'op-bus', 'D', 'Delta Square', 12.9700, 77.6000, ['bus'], ['R2'], 'stop', true),
    makeNode(city.id, 'op-bus', 'E', 'Echo Park', 12.9700, 77.6100, ['bus'], ['R2', 'R3']),
    makeNode(city.id, 'op-metro', 'BM', 'Beta Metro', 12.9710, 77.5802, ['metro'], ['M1', 'M2'], 'station', true),
    makeNode(city.id, 'op-metro', 'DM', 'Delta Metro', 12.9709, 77.6001, ['metro'], ['M1'], 'station', true),
    makeNode(city.id, 'op-metro', 'EM', 'Echo Metro', 12.9702, 77.6102, ['metro'], ['M1'], 'station'),
    makeNode(city.id, 'op-metro', 'FM', 'Foxtrot Metro', 12.9820, 77.5802, ['metro'], ['M2'], 'station'),
    makeNode(city.id, 'op-bus', 'ISOLATED', 'Isolated Stop', 13.1000, 77.9000, ['bus'], ['R99']),
  ]

  const routes: JourneyGraphRoute[] = [
    makeRoute(city.id, 'op-bus', 'R1', '101', 'bus', '#0f766e'),
    makeRoute(city.id, 'op-bus', 'R2', '202', 'bus', '#0284c7'),
    makeRoute(city.id, 'op-bus', 'R3', '303E', 'bus', '#1d4ed8'),
    makeRoute(city.id, 'op-metro', 'M1', 'Purple', 'metro', '#7c3aed'),
    makeRoute(city.id, 'op-metro', 'M2', 'Green', 'metro', '#16a34a'),
    makeRoute(city.id, 'op-bus', 'R99', '999', 'bus', '#64748b'),
  ]

  const keyOf = (op: string, id: string, kind: 'stop' | 'station' = 'stop') =>
    makeCompositeKey(city.id, op, `${kind}:${id}`)

  const patterns: JourneyGraphPattern[] = [
    {
      key: makeCompositeKey(city.id, 'op-bus', 'pat:pR1'),
      id: 'pR1',
      cityId: city.id,
      operatorId: 'op-bus',
      mode: 'bus',
      routeId: 'R1',
      direction: '0',
      headsign: 'Central Hub',
      shapeId: '',
      stopIds: ['A', 'B', 'C'],
      stopKeys: [keyOf('op-bus', 'A'), keyOf('op-bus', 'B'), keyOf('op-bus', 'C')],
    },
    {
      key: makeCompositeKey(city.id, 'op-bus', 'pat:pR2'),
      id: 'pR2',
      cityId: city.id,
      operatorId: 'op-bus',
      mode: 'bus',
      routeId: 'R2',
      direction: '0',
      headsign: 'Echo Park',
      shapeId: '',
      stopIds: ['C', 'D', 'E'],
      stopKeys: [keyOf('op-bus', 'C'), keyOf('op-bus', 'D'), keyOf('op-bus', 'E')],
    },
    {
      key: makeCompositeKey(city.id, 'op-bus', 'pat:pR3'),
      id: 'pR3',
      cityId: city.id,
      operatorId: 'op-bus',
      mode: 'bus',
      routeId: 'R3',
      direction: '0',
      headsign: 'Echo Park Express',
      shapeId: '',
      stopIds: ['C', 'E'],
      stopKeys: [keyOf('op-bus', 'C'), keyOf('op-bus', 'E')],
    },
    {
      key: makeCompositeKey(city.id, 'op-metro', 'pat:pM1'),
      id: 'pM1',
      cityId: city.id,
      operatorId: 'op-metro',
      mode: 'metro',
      routeId: 'M1',
      direction: '0',
      headsign: 'Echo Metro',
      shapeId: '',
      stopIds: ['BM', 'DM', 'EM'],
      stopKeys: [
        keyOf('op-metro', 'BM', 'station'),
        keyOf('op-metro', 'DM', 'station'),
        keyOf('op-metro', 'EM', 'station'),
      ],
      trips: [
        {
          tripId: 't-m1-0900',
          serviceId: 'WD',
          times: [
            [32400, 32400], // 09:00
            [32700, 32700], // 09:05
            [33000, 33000], // 09:10
          ],
          frequencies: [{ startSec: 21600, endSec: 79200, headwaySecs: 360, exactTimes: 0 }],
        },
      ],
      activeServiceIds: new Set(['WD']),
    },
    {
      key: makeCompositeKey(city.id, 'op-metro', 'pat:pM2'),
      id: 'pM2',
      cityId: city.id,
      operatorId: 'op-metro',
      mode: 'metro',
      routeId: 'M2',
      direction: '0',
      headsign: 'Foxtrot Metro',
      shapeId: '',
      stopIds: ['BM', 'FM'],
      stopKeys: [keyOf('op-metro', 'BM', 'station'), keyOf('op-metro', 'FM', 'station')],
      trips: [
        {
          tripId: 't-m2-0900',
          serviceId: 'WD',
          times: [
            [32400, 32400],
            [32640, 32640],
          ],
        },
      ],
      activeServiceIds: new Set(['WD']),
    },
    {
      key: makeCompositeKey(city.id, 'op-bus', 'pat:pR99'),
      id: 'pR99',
      cityId: city.id,
      operatorId: 'op-bus',
      mode: 'bus',
      routeId: 'R99',
      direction: '0',
      headsign: 'Nowhere',
      shapeId: '',
      stopIds: ['ISOLATED', 'ISOLATED'],
      stopKeys: [keyOf('op-bus', 'ISOLATED'), keyOf('op-bus', 'ISOLATED')],
    },
  ]

  const transferRules: JourneyTransferRule[] = [
    {
      fromNodeKey: keyOf('op-metro', 'BM', 'station'),
      toNodeKey: keyOf('op-metro', 'BM', 'station'),
      minTransferTimeSec: 180,
      transferType: 2,
      isOfficial: true,
      sourceLabel: 'Official Metro interchange rule',
    },
  ]

  return { city, operators, nodes, routes, patterns, transferRules, keyOf }
}

describe('Phase 7: Unified multi-city journey planner engine', () => {
  it('plans valid direct journeys and strictly respects directed stop sequence', () => {
    const fx = buildMultimodalFixture()
    const graph = buildJourneyGraph({
      city: fx.city,
      datasetVersion: 'v1',
      operators: fx.operators,
      nodes: fx.nodes,
      routes: fx.routes,
      patterns: fx.patterns,
      transferRules: fx.transferRules,
      scheduleModes: ['metro'],
    })

    // Valid eastward direct trip A -> C on R1.
    const fwd = planMultiCityJourney(graph, {
      origin: { id: 'o', nodeKey: fx.keyOf('op-bus', 'A'), label: 'Alpha Gate' },
      destination: { id: 'd', nodeKey: fx.keyOf('op-bus', 'C'), label: 'Central Hub' },
      allowedModes: ['bus'],
    })
    assert.equal(fwd.status, 'ok')
    assert.ok(fwd.options.length >= 1)
    const direct = fwd.options[0]!
    assert.equal(direct.transferCount, 0)
    assert.equal(direct.legs[0]!.routeId, 'R1')
    assert.deepEqual(direct.legs[0]!.stopIds, ['A', 'B', 'C'])
    assert.equal(direct.legs[0]!.dataSource, 'network_estimate')
    assert.equal(direct.fare.available, false)

    // Reverse trip C -> A must NOT traverse one-way R1 backwards.
    const rev = planMultiCityJourney(graph, {
      origin: { id: 'o', nodeKey: fx.keyOf('op-bus', 'C'), label: 'Central Hub' },
      destination: { id: 'd', nodeKey: fx.keyOf('op-bus', 'A'), label: 'Alpha Gate' },
      allowedModes: ['bus'],
    })
    assert.equal(rev.status, 'no_route')
  })

  it('supports bus-to-bus, bus-to-metro, and multi-operator transfers with honest wait times', () => {
    const fx = buildMultimodalFixture()
    const graph = buildJourneyGraph({
      city: fx.city,
      datasetVersion: 'v1',
      operators: fx.operators,
      nodes: fx.nodes,
      routes: fx.routes,
      patterns: fx.patterns,
      transferRules: fx.transferRules,
      scheduleModes: ['metro'],
      resolveLegFare: (leg) =>
        leg.mode === 'metro'
          ? { available: true, fareInr: 20, productName: 'Smart Card', source: 'Official Metro' }
          : { available: false, reason: 'Bus fare rules unavailable' },
    })

    const res = planMultiCityJourney(graph, {
      origin: { id: 'o', nodeKey: fx.keyOf('op-bus', 'A'), label: 'Alpha Gate' },
      destination: { id: 'd', nodeKey: fx.keyOf('op-bus', 'E'), label: 'Echo Park' },
      departureTimeSec: 32000,
    })

    assert.equal(res.status, 'ok')
    assert.ok(res.options.length >= 2)

    const busOnly = res.options.find((o) => o.modesUsed.length === 1 && o.modesUsed[0] === 'bus')
    assert.ok(busOnly, 'Expected a bus-to-bus transfer option')
    assert.equal(busOnly.transferCount, 1)
    assert.equal(busOnly.transfers[0]!.isWaitTimeKnown, false)
    assert.equal(busOnly.transfers[0]!.waitDurationSec, undefined)
    assert.equal(busOnly.fare.available, false)

    const multimodal = res.options.find((o) => o.modesUsed.includes('bus') && o.modesUsed.includes('metro'))
    assert.ok(multimodal, 'Expected a bus-to-metro multimodal transfer option')
    assert.equal(multimodal.fare.available, false, 'Mixed bus+metro must not invent a total fare')
    assert.equal(multimodal.fare.hasPartialFare, true)
    assert.equal(multimodal.fare.verifiedLegsTotalInr, 20)
    const metroLeg = multimodal.legs.find((l) => l.mode === 'metro')
    assert.ok(metroLeg)
    assert.ok(
      metroLeg.dataSource === 'schedule_timetable' || metroLeg.dataSource === 'frequency_estimate',
    )
    assert.equal(metroLeg.isWaitTimeKnown, true)
  })

  it('supports intermediate waypoints, reorders cleanly, and rejects unmapped/disconnected waypoints', () => {
    const fx = buildMultimodalFixture()
    const graph = buildJourneyGraph({
      city: fx.city,
      datasetVersion: 'v1',
      operators: fx.operators,
      nodes: fx.nodes,
      routes: fx.routes,
      patterns: fx.patterns,
      scheduleModes: ['metro'],
    })

    // Add waypoint C (Central Hub) between A and E.
    const withWp = planMultiCityJourney(graph, {
      origin: { id: 'o', nodeKey: fx.keyOf('op-bus', 'A'), label: 'Alpha Gate' },
      waypoints: [{ id: 'wp1', nodeKey: fx.keyOf('op-bus', 'C'), label: 'Central Hub' }],
      destination: { id: 'd', nodeKey: fx.keyOf('op-bus', 'E'), label: 'Echo Park' },
      allowedModes: ['bus'],
    })
    assert.equal(withWp.status, 'ok')
    assert.ok(withWp.options[0]!.legs.some((l) => l.alightStop.id === 'C'))
    assert.ok(withWp.options[0]!.legs.some((l) => l.boardStop.id === 'C'))

    // Reorder helper.
    const reordered = reorderWaypoints(['wp1', 'wp2', 'wp3'], 0, 2)
    assert.deepEqual(reordered, ['wp2', 'wp3', 'wp1'])

    // Unmapped waypoint must never be silently dropped or fabricated.
    const unmapped = planMultiCityJourney(graph, {
      origin: { id: 'o', nodeKey: fx.keyOf('op-bus', 'A'), label: 'Alpha Gate' },
      waypoints: [{ id: 'wp-bad', label: 'Imaginary Stop', isUnmapped: true }],
      destination: { id: 'd', nodeKey: fx.keyOf('op-bus', 'E'), label: 'Echo Park' },
    })
    assert.equal(unmapped.status, 'disconnected_waypoint')
    assert.equal(unmapped.options.length, 0)

    // Arbitrary coordinates near Beta Circle connect honestly via walking.
    const walkPin = planMultiCityJourney(graph, {
      origin: { id: 'o', label: 'Near Alpha', coordinates: { lat: 12.9708, lon: 77.5702 } },
      destination: { id: 'd', nodeKey: fx.keyOf('op-bus', 'C'), label: 'Central Hub' },
      allowedModes: ['bus'],
    })
    assert.equal(walkPin.status, 'ok')
    assert.equal(walkPin.waypointResolutions[0]!.status, 'walk_connected')

    // Arbitrary coordinates far from any stop return disconnected_waypoint.
    const farPin = planMultiCityJourney(graph, {
      origin: { id: 'o', label: 'Middle of Lake', coordinates: { lat: 12.8000, lon: 77.4000 } },
      destination: { id: 'd', nodeKey: fx.keyOf('op-bus', 'C'), label: 'Central Hub' },
    })
    assert.equal(farPin.status, 'disconnected_waypoint')
  })

  it('prioritizes live GPS speed over historical/fallback and never labels stale GPS as LIVE', () => {
    const fx = buildMultimodalFixture()
    const nowMs = 1_766_500_000_000
    const liveRoutes = new Map<string, JourneyLiveRouteInfo>([
      [
        'R1',
        {
          routeId: 'R1',
          vehicleCount: 2,
          freshVehicleCount: 2,
          medianSpeedMps: 8.0,
          latestObservedAtMs: nowMs - 15_000,
          trackingState: 'LIVE',
          sourceAttribution: 'Authorized GPS',
        },
      ],
    ])

    const liveGraph = buildJourneyGraph({
      city: fx.city,
      datasetVersion: 'v-live',
      operators: fx.operators,
      nodes: fx.nodes,
      routes: fx.routes,
      patterns: fx.patterns,
      liveRoutes,
      historicalSpeeds: { bus: { speedMps: 5.0, sourceLabel: 'Verified 2025 study' } },
    })

    const liveRes = planMultiCityJourney(liveGraph, {
      origin: { id: 'o', nodeKey: fx.keyOf('op-bus', 'A'), label: 'Alpha Gate' },
      destination: { id: 'd', nodeKey: fx.keyOf('op-bus', 'C'), label: 'Central Hub' },
      departureTimeMs: nowMs,
      allowedModes: ['bus'],
    })
    assert.equal(liveRes.status, 'ok')
    assert.equal(liveRes.options[0]!.legs[0]!.dataSource, 'live_gps')
    assert.equal(liveRes.options[0]!.hasLiveData, true)
    assert.equal(liveRes.options[0]!.freshnessState, 'LIVE')

    // Stale GPS must NOT produce LIVE status; should fall back to historical speed.
    const staleRoutes = new Map<string, JourneyLiveRouteInfo>([
      [
        'R1',
        {
          routeId: 'R1',
          vehicleCount: 1,
          freshVehicleCount: 0,
          medianSpeedMps: 8.0,
          latestObservedAtMs: nowMs - 600_000,
          trackingState: 'STALE',
        },
      ],
    ])
    const histGraph = buildJourneyGraph({
      city: fx.city,
      datasetVersion: 'v-hist',
      operators: fx.operators,
      nodes: fx.nodes,
      routes: fx.routes,
      patterns: fx.patterns,
      liveRoutes: staleRoutes,
      historicalSpeeds: { bus: { speedMps: 5.0, sourceLabel: 'Verified 2025 study' } },
    })
    const histRes = planMultiCityJourney(histGraph, {
      origin: { id: 'o', nodeKey: fx.keyOf('op-bus', 'A'), label: 'Alpha Gate' },
      destination: { id: 'd', nodeKey: fx.keyOf('op-bus', 'C'), label: 'Central Hub' },
      departureTimeMs: nowMs,
      allowedModes: ['bus'],
    })
    assert.equal(histRes.status, 'ok')
    assert.equal(histRes.options[0]!.legs[0]!.dataSource, 'historical_speed')
    assert.equal(histRes.options[0]!.hasLiveData, false)
  })

  it('sorts and filters route alternatives and builds valid MapLibre GeoJSON', () => {
    const fx = buildMultimodalFixture()
    const graph = buildJourneyGraph({
      city: fx.city,
      datasetVersion: 'v-sort',
      operators: fx.operators,
      nodes: fx.nodes,
      routes: fx.routes,
      patterns: fx.patterns,
      scheduleModes: ['metro'],
    })

    const res = planMultiCityJourney(graph, {
      origin: { id: 'o', nodeKey: fx.keyOf('op-bus', 'A'), label: 'Alpha Gate' },
      destination: { id: 'd', nodeKey: fx.keyOf('op-bus', 'E'), label: 'Echo Park' },
      departureTimeSec: 32000,
    })
    assert.equal(res.status, 'ok')

    const byWalk = filterAndSortJourneys(res.options, {}, 'walking')
    for (let i = 1; i < byWalk.length; i++) {
      assert.ok(byWalk[i]!.walkDistanceMeters >= byWalk[i - 1]!.walkDistanceMeters)
    }

    const busOnlyFiltered = filterAndSortJourneys(res.options, { allowedModes: ['bus'] }, 'duration')
    assert.ok(busOnlyFiltered.every((o) => o.modesUsed.every((m) => m === 'bus')))

    const geo = buildJourneyGeoJson(res.options[0]!)
    assert.ok(geo.legs.features.length >= 1)
    assert.ok(geo.markers.features.length >= 2)
    assert.ok(geo.markers.features.some((f) => f.properties.role === 'origin'))
    assert.ok(geo.markers.features.some((f) => f.properties.role === 'destination'))
    assert.ok(geo.bounds)
  })

  it('isolates graph caches by (cityId, datasetVersion) and rejects stale epochs / aborts', () => {
    const fx = buildMultimodalFixture()
    const cache = new JourneyGraphCache()
    const g1 = cache.getOrBuild({
      city: fx.city,
      datasetVersion: 'v1',
      operators: fx.operators,
      nodes: fx.nodes,
      routes: fx.routes,
      patterns: fx.patterns,
    })
    assert.equal(cache.get(fx.city.id, 'v1'), g1)
    assert.equal(cache.get(fx.city.id, 'v2'), undefined)

    // Version bump invalidates older graph automatically.
    const g2 = cache.getOrBuild({
      city: fx.city,
      datasetVersion: 'v2',
      operators: fx.operators,
      nodes: fx.nodes,
      routes: fx.routes,
      patterns: fx.patterns,
    })
    assert.notEqual(g1, g2)
    assert.equal(cache.get(fx.city.id, 'v1'), undefined)

    // Stale epoch aborts planning cleanly.
    let activeEpoch = 1
    const aborted = planMultiCityJourney(g2, {
      origin: { id: 'o', nodeKey: fx.keyOf('op-bus', 'A'), label: 'Alpha Gate' },
      destination: { id: 'd', nodeKey: fx.keyOf('op-bus', 'C'), label: 'Central Hub' },
      requestEpoch: 1,
      getCurrentEpoch: () => activeEpoch,
    })
    assert.equal(aborted.status, 'ok')
    activeEpoch = 2
    const stale = planMultiCityJourney(g2, {
      origin: { id: 'o', nodeKey: fx.keyOf('op-bus', 'A'), label: 'Alpha Gate' },
      destination: { id: 'd', nodeKey: fx.keyOf('op-bus', 'C'), label: 'Central Hub' },
      requestEpoch: 1,
      getCurrentEpoch: () => activeEpoch,
    })
    assert.equal(stale.status, 'aborted')

    const controller = new AbortController()
    controller.abort()
    const cancelled = planMultiCityJourney(g2, {
      origin: { id: 'o', nodeKey: fx.keyOf('op-bus', 'A'), label: 'Alpha Gate' },
      destination: { id: 'd', nodeKey: fx.keyOf('op-bus', 'C'), label: 'Central Hub' },
      signal: controller.signal,
    })
    assert.equal(cancelled.status, 'aborted')
  })
})

describe('Phase 7: Real Mangaluru & Bengaluru dataset integration', () => {
  it('plans valid static-only bus journeys across the real Mangaluru 177-route / 148-stop network', async () => {
    const mlrDir = new URL('../../public/data/cities/mangaluru/bus/', import.meta.url)
    const routesPacked = JSON.parse(readFileSync(new URL('routes.json', mlrDir), 'utf8')) as PackedBusRoutes
    const stopsPacked = JSON.parse(readFileSync(new URL('stops.json', mlrDir), 'utf8')) as PackedBusStops
    const manifest = JSON.parse(readFileSync(new URL('manifest.json', mlrDir), 'utf8')) as BusNetworkManifest

    const busRoutes = unpackBusRoutes(routesPacked)
    const busStops = await unpackBusStops(stopsPacked, busRoutes)
    const shards: Record<number, Pattern[]> = {}
    for (let b = 0; b < 32; b++) {
      shards[b] = JSON.parse(
        readFileSync(new URL(`patterns/${String(b).padStart(2, '0')}.json`, mlrDir), 'utf8'),
      ) as Pattern[]
    }

    const input = buildCityJourneyNetworkInput({
      city: MANGALURU_CITY,
      busRoutes,
      busStops,
      busPatternShards: shards,
      busManifest: manifest,
    })
    const graph = buildJourneyGraph(input)

    assert.equal(graph.stats.cityId, 'mangaluru')
    assert.equal(graph.stats.routeCount, 177)
    assert.equal(graph.stats.nodeCount, 148)
    assert.equal(graph.hasRoadShapes, false)
    assert.equal(graph.scheduleModes.size, 0)
    assert.equal(graph.unmappedStopNames.length, 98)
    assert.equal(graph.liveRoutes.size, 0)

    // Pick a real pattern and verify planner returns a valid route referencing real stops.
    const samplePat = shards[0]![0]!
    const originStopId = samplePat.stopIds[0]!
    const destStopId = samplePat.stopIds[samplePat.stopIds.length - 1]!
    const res = planMultiCityJourney(graph, {
      origin: { id: 'o', nodeId: originStopId, label: originStopId },
      destination: { id: 'd', nodeId: destStopId, label: destStopId },
    })

    assert.equal(res.status, 'ok')
    const option = res.options[0]!
    assert.equal(option.hasLiveData, false)
    assert.equal(option.hasScheduleData, false)
    assert.equal(option.isApproximate, true)
    assert.equal(option.fare.available, false)
    assert.ok(option.limitations.some((l) => /GPS|live/i.test(l)))
    assert.ok(option.limitations.some((l) => /98/.test(l)))

    // Unmapped stop name is flagged by search and refused for routing.
    const unmappedSearch = searchJourneyNodes(graph, manifest.unmatchedStops![0]!, {
      includeUnmapped: true,
    })
    assert.ok(unmappedSearch.some((n) => !n.isConnected))
  })

  it('plans Bengaluru Namma Metro journeys preserving official fares and schedule provenance', () => {
    const metroDir = new URL('../../public/data/metro/', import.meta.url)
    const metroNetwork = JSON.parse(readFileSync(new URL('network.json', metroDir), 'utf8')) as MetroNetworkSnapshot
    const metroSchedules = JSON.parse(readFileSync(new URL('schedules.json', metroDir), 'utf8')) as MetroScheduleSnapshot
    const metroShapes = JSON.parse(readFileSync(new URL('shapes.json', metroDir), 'utf8')) as MetroShapesMap
    const metroFareCatalog = JSON.parse(readFileSync(new URL('fares.json', metroDir), 'utf8')) as MetroFareCatalog
    const metroGtfsFares = JSON.parse(readFileSync(new URL('fares-gtfs.json', metroDir), 'utf8')) as GtfsFaresSnapshot

    const input = buildCityJourneyNetworkInput({
      city: BENGALURU_CITY,
      metroNetwork,
      metroSchedules,
      metroShapes,
      metroFareCatalog,
      metroGtfsFares,
      serviceDateStr: '20261228', // Monday
    })
    const graph = buildJourneyGraph(input)

    // Majestic (interchange) to Indiranagar or another station on a different line.
    const purpleStations = metroNetwork.stations.filter(
      (s) => s.lineIds.includes('purple') && s.status === 'OPERATIONAL',
    )
    assert.ok(purpleStations.length >= 3)
    const origin = purpleStations[0]!
    const dest = purpleStations[Math.min(5, purpleStations.length - 1)]!

    const res = planMultiCityJourney(graph, {
      origin: { id: 'o', nodeId: origin.id, label: origin.name },
      destination: { id: 'd', nodeId: dest.id, label: dest.name },
      allowedModes: ['metro'],
      departureTimeSec: 32400, // 09:00 IST
    })

    assert.equal(res.status, 'ok')
    const opt = res.options[0]!
    assert.equal(opt.hasLiveData, false, 'Metro must stay distinct from live GPS')
    assert.equal(opt.hasScheduleData, true)
    assert.equal(opt.fare.available, true, 'Verified BMRCL Metro fare should be preserved')
    assert.ok((opt.fare.totalFareInr ?? 0) > 0)
    assert.ok(opt.legs[0]!.stopIds.length >= 2)
  })

  it('keeps src/core/transit/journey free of city-specific coupling', () => {
    const dir = join(process.cwd(), 'src/core/transit/journey')
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.ts')) continue
      const content = readFileSync(join(dir, file), 'utf8')
      assert.doesNotMatch(content, /features\/bmtc/, `${file} must not import features/bmtc`)
      assert.doesNotMatch(content, /cities\/bengaluru/, `${file} must not import cities/bengaluru`)
      assert.doesNotMatch(content, /12\.9716|77\.5946/, `${file} must not hardcode Bengaluru coords`)
      assert.doesNotMatch(content, /mangaluru|bengaluru/i, `${file} must stay city-independent`)
    }
  })
})
