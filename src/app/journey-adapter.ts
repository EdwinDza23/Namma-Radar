import { getCityOperators, getCityProviders } from '../cities/config-service.ts'
import {
  makeCompositeKey,
  type City,
  type ProviderMetadata,
  type TransitMode,
  type TransitOperator,
} from '../core/models/index.ts'
import {
  buildProviderMetadata,
  resolveRouteOperator,
  type JourneyFareLegInput,
  type JourneyFareLegResult,
  type JourneyGraphPattern,
  type JourneyGraphRoute,
  type JourneyLiveRouteInfo,
  type JourneyNetworkInput,
  type JourneyStopNode,
  type JourneyTransferRule,
} from '../core/transit/index.ts'
import type { BusNetworkManifest, BusRoutes, BusStops } from '../features/bmtc/bus-network.ts'
import { calculateMetroFare, METRO_FARE_DISCLAIMER } from '../features/metro/metro-fares.ts'
import type { GtfsFaresSnapshot, MetroFareCatalog } from '../features/metro/metro-fare.types.ts'
import {
  isLineJourneyEnabled,
  isSegmentJourneyEnabled,
  isStationJourneyEnabled,
} from '../features/metro/metro-network.ts'
import { getActiveMetroServiceIds, getIstDateAndTimeSec } from '../features/metro/metro-routing.ts'
import type {
  MetroLine,
  MetroNetworkSnapshot,
  MetroScheduleSnapshot,
  MetroShapesMap,
} from '../features/metro/metro.types.ts'
import type { Pattern, Vehicle } from '../types.ts'

export interface CityJourneyAdapterInput {
  city: City
  busRoutes?: BusRoutes
  busStops?: BusStops
  /** Loaded bus pattern shards (keyed by bucket number). */
  busPatternShards?: Readonly<Record<number, readonly Pattern[]>>
  busShapes?: Readonly<Record<string, string>>
  busManifest?: BusNetworkManifest
  /** Live bus vehicles currently observed (only supplied when authorized live tracking is active). */
  liveBusVehicles?: readonly Vehicle[]
  /** Current wall-clock time (epoch ms) for freshness filtering. */
  nowMs?: number
  metroNetwork?: MetroNetworkSnapshot
  metroSchedules?: MetroScheduleSnapshot
  metroShapes?: MetroShapesMap
  metroFareCatalog?: MetroFareCatalog
  metroGtfsFares?: GtfsFaresSnapshot
  /** Optional explicit GTFS service date `YYYYMMDD` for schedule evaluation. */
  serviceDateStr?: string
  /** Optional fare product code (defaults to `SMART_CARD` or `TOKEN`). */
  metroFareProductCode?: string
  /** Skip building spatial walk edges for autocomplete-only search graphs. */
  skipWalkEdges?: boolean
}

function fallbackProvider(city: City, mode: TransitMode): ProviderMetadata {
  const found = getCityProviders(city.id, { mode, enabledOnly: true })[0]
  if (found) return buildProviderMetadata(found)
  return {
    providerId: `${city.id}-${mode}-static`,
    sourceName: `${city.name} static ${mode} data`,
    isOfficial: false,
  }
}

function hexWithHash(color: string | undefined, fallback: string): string {
  const raw = (color ?? '').trim()
  if (!raw) return fallback
  return raw.startsWith('#') ? raw : `#${raw}`
}

function buildLiveRouteMap(
  vehicles: readonly Vehicle[] | undefined,
  nowMs: number,
  freshThresholdSec = 150,
): Map<string, JourneyLiveRouteInfo> {
  const grouped = new Map<
    string,
    { total: number; freshSpeeds: number[]; freshCount: number; latestMs: number; attr?: string }
  >()
  if (!vehicles?.length) return new Map()

  for (const vehicle of vehicles) {
    if (!vehicle.isLiveSource) continue
    if (vehicle.trackingState === 'STALE' || vehicle.trackingState === 'UNAVAILABLE') continue
    const observedMs = vehicle.timestamp * 1000
    const ageSec = (nowMs - observedMs) / 1000
    const isFresh = Number.isFinite(ageSec) && ageSec >= -60 && ageSec <= freshThresholdSec
    let entry = grouped.get(vehicle.routeId)
    if (!entry) {
      entry = { total: 0, freshSpeeds: [], freshCount: 0, latestMs: 0, attr: vehicle.sourceAttribution }
      grouped.set(vehicle.routeId, entry)
    }
    entry.total++
    if (isFresh) {
      entry.freshCount++
      if (observedMs > entry.latestMs) entry.latestMs = observedMs
      if (vehicle.speed !== undefined && Number.isFinite(vehicle.speed) && vehicle.speed >= 1.5 && vehicle.speed <= 16) {
        entry.freshSpeeds.push(vehicle.speed)
      }
    }
  }

  const out = new Map<string, JourneyLiveRouteInfo>()
  for (const [routeId, entry] of grouped) {
    let medianSpeedMps: number | undefined
    if (entry.freshSpeeds.length > 0) {
      entry.freshSpeeds.sort((a, b) => a - b)
      const mid = Math.floor(entry.freshSpeeds.length / 2)
      medianSpeedMps =
        entry.freshSpeeds.length % 2 === 1
          ? entry.freshSpeeds[mid]
          : (entry.freshSpeeds[mid - 1]! + entry.freshSpeeds[mid]!) / 2
    }
    out.set(routeId, {
      routeId,
      vehicleCount: entry.total,
      freshVehicleCount: entry.freshCount,
      medianSpeedMps,
      latestObservedAtMs: entry.latestMs || undefined,
      trackingState: entry.freshCount > 0 ? 'LIVE' : 'STALE',
      sourceAttribution: entry.attr,
    })
  }
  return out
}

/**
 * Adapts the active city's loaded bus and/or Metro snapshots into the shared,
 * city-independent `JourneyNetworkInput` consumed by `buildJourneyGraph()`.
 *
 * Strictly preserves:
 * - City-scoped composite identifiers (`cityId:operatorId:id`)
 * - Existing Metro fare calculation (`calculateMetroFare`)
 * - Honest limitations for static-only cities (e.g. Mangaluru) and schedule-estimated Metro
 */
export function buildCityJourneyNetworkInput(
  input: CityJourneyAdapterInput,
): JourneyNetworkInput {
  const { city } = input
  const nowMs = input.nowMs ?? Date.now()
  const operators: readonly TransitOperator[] = getCityOperators(city.id)
  const busProviders = getCityProviders(city.id, { mode: 'bus', enabledOnly: true })
  const busStaticProvider = busProviders.find((p) => p.kind === 'gtfs_static')
  const busProvenance = busStaticProvider
    ? buildProviderMetadata(busStaticProvider)
    : fallbackProvider(city, 'bus')
  const metroProvenance = fallbackProvider(city, 'metro')

  const nodes: JourneyStopNode[] = []
  const routes: JourneyGraphRoute[] = []
  const patterns: JourneyGraphPattern[] = []
  const transferRules: JourneyTransferRule[] = []
  const shapes: Record<string, string | readonly [number, number][]> = {}
  const limitations: string[] = []
  const scheduleModes: TransitMode[] = []

  // --- 1. Bus network (stops, places, routes, patterns, shapes) ---
  const busNodeKeyByStopId = new Map<string, string>()
  const busRouteOperatorById = new Map<string, TransitOperator>()

  if (input.busRoutes && input.busStops) {
    const defaultBusOp =
      resolveRouteOperator(operators, {}, { mode: 'bus', providerOperatorIds: busStaticProvider?.operatorIds }) ??
      operators.find((op) => op.modes.includes('bus'))

    for (const route of input.busRoutes.routes) {
      const op =
        resolveRouteOperator(
          operators,
          { number: route.number, name: route.name },
          { mode: 'bus', providerOperatorIds: busStaticProvider?.operatorIds },
        ) ?? defaultBusOp
      const operatorId = op?.id ?? 'bus'
      if (op) busRouteOperatorById.set(route.id, op)
      routes.push({
        key: makeCompositeKey(city.id, operatorId, route.id),
        id: route.id,
        cityId: city.id,
        operatorId,
        operatorName: op?.name ?? `${city.name} Bus`,
        operatorShortName: op?.shortName ?? 'Bus',
        mode: 'bus',
        number: route.number,
        name: route.name,
        color: hexWithHash(route.color, op?.brandColor ?? '#0f766e'),
        textColor: op?.textColor ?? '#ffffff',
        isJourneyEnabled: true,
        provenance: busProvenance,
      })
    }

    // Use raw stops so pattern stop IDs align directly with node keys, while attaching place metadata.
    const defaultBusOpId = defaultBusOp?.id ?? 'bus'
    for (const stop of input.busStops.stops) {
      if (!stop.routes.length) continue
      const place = input.busStops.placeByStopId.get(stop.id)
      const routeOps = new Set<string>()
      for (const routeId of stop.routes) {
        routeOps.add(busRouteOperatorById.get(routeId)?.id ?? defaultBusOpId)
      }
      const key = makeCompositeKey(city.id, defaultBusOpId, `stop:${stop.id}`)
      busNodeKeyByStopId.set(stop.id, key)
      nodes.push({
        key,
        id: stop.id,
        cityId: city.id,
        operatorIds: [...routeOps],
        modes: ['bus'],
        name: place?.name ?? stop.name,
        lat: stop.lat,
        lon: stop.lon,
        routeIds: stop.routes,
        memberStopIds: place?.members.map((m) => m.id),
        nearLabel: place?.near,
        isInterchange: stop.routes.length >= 6,
        kind: 'stop',
        isConnected: true,
        provenance: busProvenance,
      })
    }

    if (input.busPatternShards) {
      const seenPatternIds = new Set<string>()
      for (const bucketPatterns of Object.values(input.busPatternShards)) {
        for (const pattern of bucketPatterns) {
          if (seenPatternIds.has(pattern.id)) continue
          seenPatternIds.add(pattern.id)
          const op = busRouteOperatorById.get(pattern.routeId) ?? defaultBusOp
          const stopIds: string[] = []
          const stopKeys: string[] = []
          for (const sid of pattern.stopIds) {
            const nodeKey = busNodeKeyByStopId.get(sid)
            if (!nodeKey) continue
            stopIds.push(sid)
            stopKeys.push(nodeKey)
          }
          if (stopKeys.length < 2) continue
          patterns.push({
            key: makeCompositeKey(city.id, op?.id ?? defaultBusOpId, `pat:${pattern.id}`),
            id: pattern.id,
            cityId: city.id,
            operatorId: op?.id ?? defaultBusOpId,
            mode: 'bus',
            routeId: pattern.routeId,
            direction: pattern.direction,
            headsign: pattern.headsign,
            shapeId: pattern.shapeId,
            stopIds,
            stopKeys,
          })
        }
      }
    }

    if (input.busShapes) {
      for (const [shapeId, encoded] of Object.entries(input.busShapes)) {
        if (encoded) shapes[shapeId] = encoded
      }
    }
  }

  // --- 2. Metro network (stations, lines, schedules, GTFS transfer rules) ---
  const metroNodeKeyByStationId = new Map<string, string>()
  const metroOp = operators.find((op) => op.modes.includes('metro'))
  const metroOpId = metroOp?.id ?? 'metro'

  if (city.features.hasMetro && input.metroNetwork) {
    const net = input.metroNetwork
    const linesById = new Map<string, MetroLine>(net.lines.map((l) => [l.id, l]))

    for (const line of net.lines) {
      if (!isLineJourneyEnabled(line)) continue
      routes.push({
        key: makeCompositeKey(city.id, metroOpId, `line:${line.id}`),
        id: `metro:${line.id}`,
        cityId: city.id,
        operatorId: metroOpId,
        operatorName: metroOp?.name ?? 'Metro',
        operatorShortName: metroOp?.shortName ?? 'Metro',
        mode: 'metro',
        number: line.shortName || line.name,
        name: line.name,
        color: hexWithHash(line.color, metroOp?.brandColor ?? '#7c3aed'),
        textColor: line.textColor ?? '#ffffff',
        isJourneyEnabled: true,
        provenance: metroProvenance,
      })
    }

    for (const station of net.stations) {
      if (!isStationJourneyEnabled(station, linesById, net.segments)) continue
      const key = makeCompositeKey(city.id, metroOpId, `station:${station.id}`)
      metroNodeKeyByStationId.set(station.id, key)
      nodes.push({
        key,
        id: station.id,
        cityId: city.id,
        operatorIds: [metroOpId],
        modes: ['metro'],
        name: station.name,
        lat: station.lat,
        lon: station.lon,
        zoneId: station.zoneId,
        routeIds: station.lineIds.map((lid) => `metro:${lid}`),
        isInterchange: station.isInterchange || station.lineIds.length > 1,
        kind: 'station',
        isConnected: true,
        provenance: metroProvenance,
      })
    }

    if (input.metroShapes) {
      for (const [shapeId, encoded] of Object.entries(input.metroShapes)) {
        if (encoded) shapes[`metro:${shapeId}`] = encoded
      }
    }

    if (input.metroSchedules) {
      scheduleModes.push('metro')
      const serviceDateStr = input.serviceDateStr ?? getIstDateAndTimeSec(nowMs).dateStr
      const activeServiceIds = getActiveMetroServiceIds(net, serviceDateStr)
      const tripsByPattern = new Map<string, NonNullable<JourneyGraphPattern['trips']>>()
      for (const trip of input.metroSchedules.trips) {
        const list = tripsByPattern.get(trip.patternId) ?? []
        list.push({
          tripId: trip.id,
          serviceId: trip.serviceId,
          times: trip.times,
          frequencies: trip.frequencies?.map((f) => ({
            startSec: f.startSec,
            endSec: f.endSec,
            headwaySecs: f.headwaySecs,
            exactTimes: f.exactTimes === 1 ? 1 : 0,
          })),
        })
        tripsByPattern.set(trip.patternId, list)
      }

      // Build enabled edge pairs per line to exclude unbuilt/suspended segments.
      const enabledEdgePairsByLine = new Map<string, Set<string>>()
      for (const seg of net.segments) {
        if (!isSegmentJourneyEnabled(seg)) continue
        const set = enabledEdgePairsByLine.get(seg.lineId) ?? new Set<string>()
        for (let i = 0; i < seg.stationIds.length - 1; i++) {
          set.add(`${seg.stationIds[i]}->${seg.stationIds[i + 1]}`)
          set.add(`${seg.stationIds[i + 1]}->${seg.stationIds[i]}`)
        }
        enabledEdgePairsByLine.set(seg.lineId, set)
      }

      for (const pat of input.metroSchedules.patterns) {
        const line = linesById.get(pat.lineId)
        if (!line || !isLineJourneyEnabled(line)) continue
        const allowedEdges = enabledEdgePairsByLine.get(pat.lineId)
        const stopIds: string[] = []
        const stopKeys: string[] = []
        for (let i = 0; i < pat.stationIds.length; i++) {
          const sid = pat.stationIds[i]!
          const nodeKey = metroNodeKeyByStationId.get(sid)
          if (!nodeKey) continue
          if (stopIds.length > 0 && allowedEdges && allowedEdges.size > 0) {
            const prevSid = stopIds[stopIds.length - 1]!
            if (!allowedEdges.has(`${prevSid}->${sid}`)) break
          }
          stopIds.push(sid)
          stopKeys.push(nodeKey)
        }
        if (stopKeys.length < 2) continue
        patterns.push({
          key: makeCompositeKey(city.id, metroOpId, `mpat:${pat.id}`),
          id: `metro:${pat.id}`,
          cityId: city.id,
          operatorId: metroOpId,
          mode: 'metro',
          routeId: `metro:${pat.lineId}`,
          direction: pat.direction,
          headsign: pat.headsign,
          shapeId: pat.shapeId ? `metro:${pat.shapeId}` : '',
          stopIds,
          stopKeys,
          trips: tripsByPattern.get(pat.id),
          activeServiceIds,
        })
      }
    }

    for (const transfer of net.transfers) {
      const fromKey = metroNodeKeyByStationId.get(transfer.fromStationId)
      const toKey = metroNodeKeyByStationId.get(transfer.toStationId)
      if (!fromKey || !toKey) continue
      const rawTransferType = transfer.transferType
      const transferType: 0 | 1 | 2 | 3 =
        rawTransferType === 1 || rawTransferType === 2 || rawTransferType === 3
          ? rawTransferType
          : 0
      transferRules.push({
        fromNodeKey: fromKey,
        toNodeKey: toKey,
        minTransferTimeSec: transfer.minTransferTimeSec || undefined,
        transferType,
        isOfficial: true,
        sourceLabel: `${metroOp?.shortName ?? 'Metro'} GTFS transfer rule`,
      })
    }
  }

  // --- 3. Verified fare resolver (reuses existing Metro fare engine verbatim) ---
  const resolveLegFare = (legInput: JourneyFareLegInput): JourneyFareLegResult => {
    if (legInput.mode === 'metro' && input.metroNetwork && input.metroFareCatalog) {
      const res = calculateMetroFare({
        network: input.metroNetwork,
        catalog: input.metroFareCatalog,
        gtfsFares: input.metroGtfsFares,
        originStationId: legInput.boardStopId,
        destinationStationId: legInput.alightStopId,
        productCode: input.metroFareProductCode ?? 'SMART_CARD',
        travelTimestampMs: legInput.departureTimestampMs ?? nowMs,
      })
      if (res.status === 'ok') {
        return {
          available: true,
          fareInr: res.finalFare,
          productCode: res.productCode,
          productName: res.productName,
          source: res.source,
          sourceUrl: res.sourceUrl,
          lastVerifiedAt: res.lastVerifiedAt,
          isStale: res.isStale,
          disclaimer: METRO_FARE_DISCLAIMER,
        }
      }
      return {
        available: false,
        reason: res.unavailableReason ?? 'Metro fare unavailable for this station pair.',
        disclaimer: METRO_FARE_DISCLAIMER,
      }
    }
    return {
      available: false,
      reason: `Verified fare rules are unavailable for ${legInput.operatorId.toUpperCase()} ${legInput.mode} services.`,
    }
  }

  // --- 4. Live route speed lookup (authorized feeds only) ---
  const liveRoutes = city.features.hasLiveBusTracking
    ? buildLiveRouteMap(input.liveBusVehicles, nowMs)
    : new Map<string, JourneyLiveRouteInfo>()

  // --- 5. Honest city & dataset limitations ---
  if (!city.features.hasLiveBusTracking) {
    limitations.push(`Live bus GPS tracking is unavailable for ${city.name}.`)
  }
  if (input.busManifest?.limitations?.length) {
    for (const item of input.busManifest.limitations) limitations.push(item)
  }
  if (city.features.hasMetro && input.metroSchedules) {
    limitations.push('Metro positions and timings are schedule-estimated, not live GPS.')
  }
  if (input.busRoutes && !scheduleModes.includes('bus')) {
    limitations.push(
      `Bus timetables are unavailable for ${city.name}; bus leg durations are approximate estimates.`,
    )
  }
  const hasRoadShapes = Object.keys(shapes).length > 0
  if (!hasRoadShapes) {
    limitations.push('Verified road shape geometry is unavailable; paths connect mapped stops in sequence.')
  }
  if (input.busManifest?.unmatchedStops?.length) {
    limitations.push(
      `${input.busManifest.unmatchedStops.length} community-listed stop names have no verified coordinates and cannot be routed.`,
    )
  }

  const shardKeys = Object.keys(input.busPatternShards ?? {})
    .map(Number)
    .filter(Number.isFinite)
    .sort((a, b) => a - b)
    .join(',')
  const liveFreshCount = [...liveRoutes.values()].filter((r) => r.freshVehicleCount > 0).length
  const liveBucket = liveFreshCount > 0 ? `live:${Math.floor(liveFreshCount / 25)}:${Math.floor(nowMs / 60_000)}` : 'nolive'
  const versionParts = [
    city.id,
    input.busRoutes?.builtAt ?? 'nobus',
    shardKeys ? `p[${shardKeys}]` : 'p[]',
    input.metroNetwork?.builtAt ?? 'nometro',
    input.metroSchedules?.builtAt ?? 'nosched',
    hasRoadShapes ? 'shapes' : 'noshapes',
    input.skipWalkEdges ? 'nowalk' : 'walk',
    liveBucket,
  ]

  return {
    city,
    datasetVersion: versionParts.join('|'),
    operators,
    nodes,
    routes,
    patterns,
    shapes,
    transferRules,
    liveRoutes,
    resolveLegFare: input.metroFareCatalog ? resolveLegFare : undefined,
    unmappedStopNames: input.busManifest?.unmatchedStops ?? [],
    limitations,
    scheduleModes,
    hasRoadShapes,
    skipWalkEdges: input.skipWalkEdges,
  }
}
