import { distanceMeters } from '../../geo.ts'
import type { TrackingFreshnessState, TransitMode } from '../../models/index.ts'
import { calculateEta, type EtaConfidence, type EtaGeometrySource, type EtaResult } from '../eta-engine.ts'
import { isCityEpochCurrent } from '../transit-data-service.ts'
import {
  findNearbyJourneyNodes,
  resolvePatternShapeCoordinates,
  type JourneyGraph,
} from './graph.ts'
import {
  DEFAULT_MAX_WALK_METERS,
  STOP_SEQUENCE_ROAD_FACTOR,
  WALK_SPEED_MPS,
  type JourneyCandidate,
  type JourneyCategory,
  type JourneyFareSummary,
  type JourneyFilterOptions,
  type JourneyGraphPattern,
  type JourneyGraphRoute,
  type JourneyLeg,
  type JourneyLegDataSource,
  type JourneySearchRequest,
  type JourneySearchResult,
  type JourneySortBy,
  type JourneyStopNode,
  type JourneyTransfer,
  type JourneyWaypointInput,
  type JourneyWaypointResolution,
} from './types.ts'

/** Fallback urban cruising speed assumptions ONLY used when live, schedule, and historical speeds are unavailable. */
const FALLBACK_MODE_SPEED_MPS: Record<TransitMode, number> = {
  bus: 4.5, // ~16.2 km/h urban average (conservative, explicitly labeled approximate)
  brts: 6.5, // ~23.4 km/h
  metro: 8.8, // ~31.7 km/h
  suburban_rail: 9.5, // ~34.2 km/h
  tram: 5.0,
  ferry: 4.2,
}

const DEFAULT_FALLBACK_TRANSFER_WAIT_PENALTY_SEC = 180 // Ranking heuristic only; never displayed as guaranteed timetable wait.
const DEFAULT_MAX_TRANSFERS = 2
const DEFAULT_MAX_ALTERNATIVES = 6
const DEFAULT_TIMEZONE_OFFSET_MIN = 330 // IST fallback (UTC+05:30)

function getLocalDateAndTimeSec(
  timestampMs: number,
  timezone: string,
): { dateStr: string; timeSec: number } {
  try {
    const formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    })
    const parts = formatter.formatToParts(new Date(timestampMs))
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
    const hour = Number(get('hour')) % 24
    const minute = Number(get('minute'))
    const second = Number(get('second'))
    return {
      dateStr: `${get('year')}${get('month')}${get('day')}`,
      timeSec: hour * 3600 + minute * 60 + second,
    }
  } catch {
    const shifted = new Date(timestampMs + DEFAULT_TIMEZONE_OFFSET_MIN * 60_000)
    const y = shifted.getUTCFullYear()
    const m = String(shifted.getUTCMonth() + 1).padStart(2, '0')
    const d = String(shifted.getUTCDate()).padStart(2, '0')
    return {
      dateStr: `${y}${m}${d}`,
      timeSec:
        shifted.getUTCHours() * 3600 + shifted.getUTCMinutes() * 60 + shifted.getUTCSeconds(),
    }
  }
}

export function formatJourneyDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '< 1 min'
  const mins = Math.max(1, Math.round(seconds / 60))
  if (mins < 60) return `${mins} min`
  const hrs = Math.floor(mins / 60)
  const rem = mins % 60
  return rem ? `${hrs}h ${rem}m` : `${hrs}h`
}

export function formatJourneyClockTime(secondsOfDay: number): string {
  const wrapped = ((Math.round(secondsOfDay) % 86400) + 86400) % 86400
  const hrs = Math.floor(wrapped / 3600)
  const mins = Math.floor((wrapped % 3600) / 60)
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}`
}

export function formatJourneyDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '—'
  if (meters < 1000) return `${Math.max(10, Math.round(meters / 10) * 10)} m`
  return `${(meters / 1000).toFixed(meters >= 10_000 ? 0 : 1)} km`
}

/** Reorders a waypoint list immutably by moving `fromIndex` to `toIndex`. */
export function reorderWaypoints<T>(
  waypoints: readonly T[],
  fromIndex: number,
  toIndex: number,
): T[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= waypoints.length ||
    toIndex >= waypoints.length ||
    fromIndex === toIndex
  ) {
    return [...waypoints]
  }
  const next = [...waypoints]
  const [moved] = next.splice(fromIndex, 1)
  if (moved !== undefined) next.splice(toIndex, 0, moved)
  return next
}

/** Slices a route shape polyline between board and alight coordinates when available. */
function sliceGeometryForLeg(
  graph: JourneyGraph,
  pattern: JourneyGraphPattern,
  stops: readonly JourneyStopNode[],
): { geometry: [number, number][]; geometrySource: EtaGeometrySource; distanceMeters: number } {
  const stopCoords: [number, number][] = stops.map((s) => [s.lon, s.lat])
  const fullShape = resolvePatternShapeCoordinates(graph, pattern.shapeId)

  let geometry: [number, number][] = stopCoords
  let geometrySource: EtaGeometrySource = 'stop_sequence'

  if (fullShape && fullShape.length >= 2 && stops.length >= 2) {
    const board = stops[0]!
    const alight = stops[stops.length - 1]!
    const findNearestIdx = (target: JourneyStopNode, startAt = 0) => {
      let bestIdx = startAt
      let bestDist = Infinity
      for (let i = startAt; i < fullShape.length; i++) {
        const [lon, lat] = fullShape[i]!
        const d = distanceMeters(lat, lon, target.lat, target.lon)
        if (d < bestDist) {
          bestDist = d
          bestIdx = i
        }
      }
      return { index: bestIdx, distance: bestDist }
    }
    const lo = findNearestIdx(board, 0)
    const hi = findNearestIdx(alight, lo.index)
    if (lo.distance <= 350 && hi.distance <= 350 && hi.index > lo.index) {
      geometry = fullShape.slice(lo.index, hi.index + 1)
      geometrySource = 'route_shape'
    } else {
      // Try reverse scan in case shape orientation opposes stop sequence.
      const hiAny = findNearestIdx(alight, 0)
      if (lo.distance <= 350 && hiAny.distance <= 350 && hiAny.index !== lo.index) {
        geometry =
          lo.index <= hiAny.index
            ? fullShape.slice(lo.index, hiAny.index + 1)
            : fullShape.slice(hiAny.index, lo.index + 1).reverse()
        geometrySource = 'route_shape'
      }
    }
  }

  let rawDist = 0
  for (let i = 1; i < geometry.length; i++) {
    const [aLon, aLat] = geometry[i - 1]!
    const [bLon, bLat] = geometry[i]!
    rawDist += distanceMeters(aLat, aLon, bLat, bLon)
  }

  // Only apply the road-curve factor when using stop-to-stop straight chords.
  const usedDist =
    geometrySource === 'route_shape'
      ? rawDist
      : pattern.mode === 'metro' || pattern.mode === 'suburban_rail'
        ? rawDist * 1.05
        : rawDist * STOP_SEQUENCE_ROAD_FACTOR

  return {
    geometry,
    geometrySource,
    distanceMeters: Math.max(0, usedDist),
  }
}

interface PatternTimingMatch {
  tripId: string
  departureSec: number
  arrivalSec: number
  rideDurationSec: number
  waitDurationSec: number
  isScheduleExact: boolean
  frequencyHeadwaySec?: number
}

function findBestScheduledTiming(
  pattern: JourneyGraphPattern,
  boardIdx: number,
  alightIdx: number,
  earliestDepSec: number,
): PatternTimingMatch | undefined {
  if (!pattern.trips || pattern.trips.length === 0) return undefined
  let best: PatternTimingMatch | undefined

  for (const trip of pattern.trips) {
    if (pattern.activeServiceIds && !pattern.activeServiceIds.has(trip.serviceId)) continue
    const boardPair = trip.times[boardIdx]
    const alightPair = trip.times[alightIdx]
    if (!boardPair || !alightPair) continue
    const templateDep = boardPair[1] ?? boardPair[0]
    const templateArr = alightPair[0] ?? alightPair[1]
    if (templateDep === null || templateArr === null || templateArr < templateDep) continue

    if (trip.frequencies && trip.frequencies.length > 0) {
      const originDep = trip.times[0]?.[1] ?? trip.times[0]?.[0]
      if (originDep === null || originDep === undefined) continue
      const offsetSec = templateDep - originDep
      const rideDurationSec = Math.max(30, templateArr - templateDep)

      for (const freq of trip.frequencies) {
        if (freq.headwaySecs <= 0) continue
        const windowStart = freq.startSec + offsetSec
        const windowEnd = freq.endSec + offsetSec
        if (earliestDepSec > windowEnd) continue

        let depSec: number
        let waitDurationSec: number
        if (earliestDepSec <= windowStart) {
          depSec = windowStart
          waitDurationSec = windowStart - earliestDepSec
        } else {
          const remaining = windowEnd - earliestDepSec
          const avgWait = freq.exactTimes === 1 ? 0 : Math.round(freq.headwaySecs / 2)
          waitDurationSec = Math.min(avgWait, remaining)
          depSec = earliestDepSec + waitDurationSec
        }
        const arrivalSec = depSec + rideDurationSec
        if (!best || arrivalSec < best.arrivalSec) {
          best = {
            tripId: trip.tripId,
            departureSec: depSec,
            arrivalSec,
            rideDurationSec,
            waitDurationSec,
            isScheduleExact: false,
            frequencyHeadwaySec: freq.headwaySecs,
          }
        }
      }
      continue
    }

    if (templateDep < earliestDepSec) continue
    const waitDurationSec = templateDep - earliestDepSec
    const rideDurationSec = Math.max(30, templateArr - templateDep)
    if (!best || templateArr < best.arrivalSec) {
      best = {
        tripId: trip.tripId,
        departureSec: templateDep,
        arrivalSec: templateArr,
        rideDurationSec,
        waitDurationSec,
        isScheduleExact: true,
      }
    }
  }

  return best
}

function estimateTransitLeg(
  graph: JourneyGraph,
  route: JourneyGraphRoute,
  pattern: JourneyGraphPattern,
  boardIdx: number,
  alightIdx: number,
  earliestDepSec: number,
  nowMs: number,
  legIndex: number,
  legId: string,
): JourneyLeg {
  const stopKeys = pattern.stopKeys.slice(boardIdx, alightIdx + 1)
  const stopIds = pattern.stopIds.slice(boardIdx, alightIdx + 1)
  const stops = stopKeys
    .map((key) => graph.nodesByKey.get(key))
    .filter((node): node is JourneyStopNode => Boolean(node))
  const boardStop = stops[0]!
  const alightStop = stops[stops.length - 1]!
  const stopCount = Math.max(1, alightIdx - boardIdx)

  const { geometry, geometrySource, distanceMeters: distMeters } = sliceGeometryForLeg(
    graph,
    pattern,
    stops,
  )

  const liveInfo = graph.liveRoutes.get(route.id)
  const hasFreshLiveSpeed =
    Boolean(liveInfo) &&
    liveInfo!.trackingState === 'LIVE' &&
    liveInfo!.freshVehicleCount > 0 &&
    liveInfo!.medianSpeedMps !== undefined &&
    liveInfo!.medianSpeedMps >= 1.5

  const scheduled = findBestScheduledTiming(pattern, boardIdx, alightIdx, earliestDepSec)
  const historical = graph.historicalSpeeds[route.mode]

  let durationSec: number
  let waitDurationSec: number | undefined
  let isWaitTimeKnown = false
  let departureSec: number | undefined
  let arrivalSec: number | undefined
  let isDurationEstimated = true
  let isScheduleExact = false
  let trackingState: TrackingFreshnessState = 'ESTIMATED'
  let dataSource: JourneyLegDataSource = 'network_estimate'
  let confidence: EtaConfidence = 'low'
  let lastUpdatedAtMs: number | undefined
  let eta: EtaResult | undefined

  // Priority 1: Authorized live GPS speed + route geometry via shared Phase 6 ETA engine.
  if (hasFreshLiveSpeed && liveInfo) {
    eta = calculateEta({
      routeDistanceMeters: distMeters,
      geometrySource,
      trackingState: 'LIVE',
      observedAtMs: liveInfo.latestObservedAtMs,
      nowMs,
      speedMps: liveInfo.medianSpeedMps,
      stopsRemaining: stopCount,
      allowStraightLineFallback: false,
    })
    if (eta.available && eta.minutes !== undefined) {
      durationSec = Math.max(60, Math.round(distMeters / Math.min(14, Math.max(1.5, liveInfo.medianSpeedMps!))))
      dataSource = 'live_gps'
      trackingState = eta.trackingState
      confidence = eta.confidence
      isDurationEstimated = true
      lastUpdatedAtMs = liveInfo.latestObservedAtMs
      departureSec = earliestDepSec
      arrivalSec = earliestDepSec + durationSec
    } else {
      durationSec = Math.max(60, Math.round(distMeters / FALLBACK_MODE_SPEED_MPS[route.mode]))
      departureSec = earliestDepSec
      arrivalSec = earliestDepSec + durationSec
    }
  } else if (scheduled) {
    // Priority 2: Verified timetable / schedule (exact or frequency-estimated).
    durationSec = scheduled.rideDurationSec
    waitDurationSec = scheduled.waitDurationSec
    isWaitTimeKnown = true
    departureSec = scheduled.departureSec
    arrivalSec = scheduled.arrivalSec
    isScheduleExact = scheduled.isScheduleExact
    isDurationEstimated = !scheduled.isScheduleExact
    dataSource = scheduled.isScheduleExact ? 'schedule_timetable' : 'frequency_estimate'
    trackingState = scheduled.isScheduleExact ? 'SCHEDULED' : 'ESTIMATED'
    confidence = scheduled.isScheduleExact ? 'high' : 'medium'
    eta = calculateEta({
      routeDistanceMeters: distMeters,
      geometrySource,
      trackingState: 'SCHEDULED',
      nowMs,
      scheduledArrivalAtMs: nowMs + (scheduled.arrivalSec - earliestDepSec) * 1000,
      allowStraightLineFallback: false,
    })
  } else if (historical) {
    // Priority 3: Explicitly supplied historical travel-time speed dataset.
    eta = calculateEta({
      routeDistanceMeters: distMeters,
      geometrySource,
      trackingState: 'ESTIMATED',
      nowMs,
      historicalSpeedMps: historical.speedMps,
      historicalSourceLabel: historical.sourceLabel,
      stopsRemaining: stopCount,
      allowStraightLineFallback: false,
    })
    durationSec = Math.max(60, Math.round(distMeters / historical.speedMps))
    dataSource = 'historical_speed'
    trackingState = 'ESTIMATED'
    confidence = 'low'
    isDurationEstimated = true
    departureSec = earliestDepSec
    arrivalSec = earliestDepSec + durationSec
  } else {
    // Priority 4: Clearly labelled fallback network-based estimate (no live/schedule/historical data).
    const fallbackSpeed = FALLBACK_MODE_SPEED_MPS[route.mode] ?? 4.5
    durationSec = Math.max(60, Math.round(distMeters / fallbackSpeed))
    dataSource = 'network_estimate'
    trackingState = 'ESTIMATED'
    confidence = 'low'
    isDurationEstimated = true
    departureSec = earliestDepSec
    arrivalSec = earliestDepSec + durationSec
  }

  return {
    id: legId,
    index: legIndex,
    cityId: graph.cityId,
    mode: route.mode,
    operatorId: route.operatorId,
    operatorName: route.operatorName,
    operatorShortName: route.operatorShortName,
    operatorColor: route.color,
    routeId: route.id,
    routeNumber: route.number,
    routeName: route.name,
    tripId: scheduled?.tripId,
    patternId: pattern.id,
    shapeId: pattern.shapeId || undefined,
    direction: pattern.direction,
    headsign: pattern.headsign,
    boardStop,
    alightStop,
    stopIds,
    stops,
    stopCount,
    geometry,
    geometrySource,
    distanceMeters: distMeters,
    durationSec,
    waitDurationSec,
    isWaitTimeKnown,
    departureSec,
    arrivalSec,
    isDurationEstimated,
    isScheduleExact,
    frequencyHeadwaySec: scheduled?.frequencyHeadwaySec,
    trackingState,
    dataSource,
    confidence,
    lastUpdatedAtMs,
    eta,
    provenance: route.provenance,
    liveVehicleCount: liveInfo?.vehicleCount,
  }
}

function buildWalkLeg(
  graph: JourneyGraph,
  fromStop: JourneyStopNode,
  toStop: JourneyStopNode,
  distMeters: number,
  durationSec: number,
  legIndex: number,
  legId: string,
  departureSec?: number,
): JourneyLeg {
  const safeDist = Math.max(0, distMeters)
  const safeDur = Math.max(30, Math.round(durationSec))
  return {
    id: legId,
    index: legIndex,
    cityId: graph.cityId,
    mode: 'walk',
    operatorId: 'walk',
    operatorName: 'Walking connection',
    operatorShortName: 'Walk',
    operatorColor: '#64748b',
    boardStop: fromStop,
    alightStop: toStop,
    stopIds: [fromStop.id, toStop.id],
    stops: [fromStop, toStop],
    stopCount: 0,
    geometry: [
      [fromStop.lon, fromStop.lat],
      [toStop.lon, toStop.lat],
    ],
    geometrySource: 'straight_line_fallback',
    distanceMeters: safeDist,
    durationSec: safeDur,
    isWaitTimeKnown: false,
    departureSec,
    arrivalSec: departureSec !== undefined ? departureSec + safeDur : undefined,
    isDurationEstimated: true,
    isScheduleExact: false,
    trackingState: 'ESTIMATED',
    dataSource: 'walking_estimate',
    confidence: 'low',
    provenance: {
      providerId: 'walking-estimate',
      sourceName: 'Straight-line walking estimate',
      isOfficial: false,
    },
  }
}

/** Resolves a user-supplied waypoint input against the verified city graph. */
export function resolveWaypoint(
  graph: JourneyGraph,
  input: JourneyWaypointInput,
  maxWalkMeters = DEFAULT_MAX_WALK_METERS,
  allowedModes?: readonly TransitMode[],
): JourneyWaypointResolution {
  if (input.isUnmapped) {
    return {
      id: input.id,
      label: input.label,
      status: 'unmapped',
      note: `"${input.label}" has no verified coordinates in this city dataset and cannot be used as a transit stop.`,
    }
  }

  // 1. Direct composite key lookup.
  if (input.nodeKey) {
    const node = graph.nodesByKey.get(input.nodeKey)
    if (node) {
      return {
        id: input.id,
        label: node.name,
        status: 'transit_node',
        matchedNode: node,
      }
    }
  }

  // 2. Raw stop/station ID lookup within this city.
  if (input.nodeId) {
    const keys = graph.nodeKeysById.get(input.nodeId)
    if (keys && keys.length > 0) {
      const node = graph.nodesByKey.get(keys[0]!)
      if (node) {
        return {
          id: input.id,
          label: node.name,
          status: 'transit_node',
          matchedNode: node,
        }
      }
    }
  }

  // 3. Coordinate pin (arbitrary place) — connect only via honest walking connection if near a verified stop.
  if (input.coordinates) {
    const nearby = findNearbyJourneyNodes(
      graph,
      input.coordinates.lat,
      input.coordinates.lon,
      maxWalkMeters,
      allowedModes,
      1,
    )
    if (nearby.length > 0) {
      const match = nearby[0]!
      return {
        id: input.id,
        label: input.label || match.node.name,
        status: 'walk_connected',
        matchedNode: match.node,
        walkDistanceMeters: match.distanceMeters,
        note: `Walk ${formatJourneyDistance(match.distanceMeters)} to nearest verified stop (${match.node.name}).`,
      }
    }
    return {
      id: input.id,
      label: input.label,
      status: 'disconnected',
      note: `No verified transit stop is within ${formatJourneyDistance(maxWalkMeters)} of "${input.label}".`,
    }
  }

  return {
    id: input.id,
    label: input.label,
    status: 'unmapped',
    note: `"${input.label}" is not matched to a verified stop or station.`,
  }
}

interface RawSearchStep {
  pattern: JourneyGraphPattern
  boardIdx: number
  alightIdx: number
  boardNodeKey: string
  alightNodeKey: string
  walkBefore?: {
    fromNodeKey: string
    toNodeKey: string
    distanceMeters: number
    durationSec: number
    isOfficialTransfer: boolean
    sourceLabel?: string
  }
}

interface RawPathCandidate {
  steps: RawSearchStep[]
  walkAfter?: {
    fromNodeKey: string
    toNodeKey: string
    distanceMeters: number
    durationSec: number
    isOfficialTransfer: boolean
  }
  estimatedScoreSec: number
  transferCount: number
  walkMeters: number
  stopCount: number
}

function estimateQuickEdgeSec(
  graph: JourneyGraph,
  route: JourneyGraphRoute,
  pattern: JourneyGraphPattern,
  boardIdx: number,
  alightIdx: number,
): { sec: number; stops: number; approxDist: number } {
  const stops = alightIdx - boardIdx
  let chordMeters = 0
  for (let i = boardIdx; i < alightIdx; i++) {
    const a = graph.nodesByKey.get(pattern.stopKeys[i]!)
    const b = graph.nodesByKey.get(pattern.stopKeys[i + 1]!)
    if (a && b) chordMeters += distanceMeters(a.lat, a.lon, b.lat, b.lon)
  }
  const factor = route.mode === 'metro' || route.mode === 'suburban_rail' ? 1.05 : STOP_SEQUENCE_ROAD_FACTOR
  const approxDist = chordMeters * factor
  const live = graph.liveRoutes.get(route.id)
  const speed =
    live?.trackingState === 'LIVE' && live.medianSpeedMps && live.medianSpeedMps >= 1.5
      ? live.medianSpeedMps
      : graph.historicalSpeeds[route.mode]?.speedMps ?? FALLBACK_MODE_SPEED_MPS[route.mode] ?? 4.5
  return {
    sec: Math.max(45, approxDist / speed),
    stops,
    approxDist,
  }
}

/**
 * Finds valid multi-leg paths between two connected transit nodes using a bounded
 * round-based pattern search (Dijkstra-ordered over `(time, transfers, walks)`).
 *
 * Guarantees every transit leg follows an actual directed stop sequence on a verified pattern.
 */
function searchSegmentPaths(
  graph: JourneyGraph,
  originKey: string,
  destinationKey: string,
  allowedModes: ReadonlySet<TransitMode>,
  maxTransfers: number,
  maxWalkMeters: number,
): RawPathCandidate[] {
  if (originKey === destinationKey) return []

  const originNode = graph.nodesByKey.get(originKey)
  const destNode = graph.nodesByKey.get(destinationKey)
  if (!originNode || !destNode) return []

  // Collect start nodes (origin + nearby walkable stops).
  const startEntries: Array<{
    nodeKey: string
    walkBefore?: RawSearchStep['walkBefore']
  }> = [{ nodeKey: originKey }]
  for (const edge of graph.walkEdgesByFromKey.get(originKey) ?? []) {
    if (edge.distanceMeters <= maxWalkMeters) {
      startEntries.push({
        nodeKey: edge.toNodeKey,
        walkBefore: {
          fromNodeKey: originKey,
          toNodeKey: edge.toNodeKey,
          distanceMeters: edge.distanceMeters,
          durationSec: edge.durationSec,
          isOfficialTransfer: edge.isOfficialTransfer,
          sourceLabel: edge.sourceLabel,
        },
      })
    }
  }

  // Collect destination target keys + egress walking distances.
  const destWalkByKey = new Map<string, { dist: number; dur: number; official: boolean }>()
  destWalkByKey.set(destinationKey, { dist: 0, dur: 0, official: false })
  for (const edge of graph.walkEdgesByFromKey.get(destinationKey) ?? []) {
    if (edge.distanceMeters <= maxWalkMeters) {
      destWalkByKey.set(edge.toNodeKey, {
        dist: edge.distanceMeters,
        dur: edge.durationSec,
        official: edge.isOfficialTransfer,
      })
    }
  }

  type QueueState = {
    nodeKey: string
    scoreSec: number
    walkMeters: number
    stopCount: number
    steps: RawSearchStep[]
    usedRouteIds: Set<string>
    visitedNodeKeys: Set<string>
  }

  // Fast direct-pattern check first so direct bus & Metro trips are always included.
  const candidates: RawPathCandidate[] = []
  const seenSignatures = new Set<string>()
  const signatureOf = (steps: readonly RawSearchStep[]) =>
    steps.map((s) => `${s.pattern.routeId}:${s.boardNodeKey}->${s.alightNodeKey}`).join('|')

  const pushCandidate = (cand: RawPathCandidate) => {
    const sig = signatureOf(cand.steps)
    if (seenSignatures.has(sig)) return
    seenSignatures.add(sig)
    candidates.push(cand)
  }

  const queue: QueueState[] = []
  const bestByNodeAndRound = new Map<string, number>()

  for (const start of startEntries) {
    const startWalk = start.walkBefore?.durationSec ?? 0
    const startDist = start.walkBefore?.distanceMeters ?? 0
    queue.push({
      nodeKey: start.nodeKey,
      scoreSec: startWalk,
      walkMeters: startDist,
      stopCount: 0,
      steps: [],
      usedRouteIds: new Set(),
      visitedNodeKeys: new Set(start.walkBefore ? [originKey, start.nodeKey] : [originKey]),
    })
    bestByNodeAndRound.set(`${start.nodeKey}|0`, startWalk)
  }

  // Expand bounded Dijkstra states (up to `maxTransfers + 1` transit legs).
  const maxLegs = Math.max(1, maxTransfers + 1)
  const MAX_EXPANSIONS = 3200
  const MAX_RAW_CANDIDATES = 48
  let expansions = 0

  while (queue.length > 0 && expansions < MAX_EXPANSIONS && candidates.length < MAX_RAW_CANDIDATES) {
    // Pop lowest-score state (simple scan keeps zero dependencies and is fast for small active frontiers).
    let bestIdx = 0
    for (let i = 1; i < queue.length; i++) {
      if (queue[i]!.scoreSec < queue[bestIdx]!.scoreSec) bestIdx = i
    }
    const state = queue.splice(bestIdx, 1)[0]!
    expansions++

    const round = state.steps.length
    if (round >= maxLegs) continue

    const occurrences = graph.patternOccurrencesByNodeKey.get(state.nodeKey)
    if (!occurrences) continue

    // Deduplicate pattern expansions per route from this node for performance.
    const checkedPatterns = new Set<string>()

    for (const occ of occurrences) {
      if (checkedPatterns.has(occ.patternId)) continue
      checkedPatterns.add(occ.patternId)

      const pattern = graph.patternsById.get(occ.patternId)
      if (!pattern) continue
      const route = graph.routesById.get(pattern.routeId)
      if (!route || !allowedModes.has(route.mode)) continue
      if (state.usedRouteIds.has(route.id)) continue

      const boardIdx = occ.stopIndex
      if (boardIdx >= pattern.stopKeys.length - 1) continue

      const initialWalk =
        round === 0 && state.nodeKey !== originKey
          ? startEntries.find((s) => s.nodeKey === state.nodeKey)?.walkBefore
          : undefined

      // Step 1: Check every valid downstream stop on this directed pattern.
      for (let alightIdx = boardIdx + 1; alightIdx < pattern.stopKeys.length; alightIdx++) {
        const alightKey = pattern.stopKeys[alightIdx]!
        if (state.visitedNodeKeys.has(alightKey)) continue

        const egress = destWalkByKey.get(alightKey)
        if (egress) {
          const est = estimateQuickEdgeSec(graph, route, pattern, boardIdx, alightIdx)
          const step: RawSearchStep = {
            pattern,
            boardIdx,
            alightIdx,
            boardNodeKey: state.nodeKey,
            alightNodeKey: alightKey,
            walkBefore: initialWalk,
          }
          const finalSteps = [...state.steps, step]
          const transferCount = Math.max(0, finalSteps.length - 1)
          const walkAfter =
            egress.dist > 0
              ? {
                  fromNodeKey: alightKey,
                  toNodeKey: destinationKey,
                  distanceMeters: egress.dist,
                  durationSec: egress.dur,
                  isOfficialTransfer: egress.official,
                }
              : undefined
          const totalWalk = state.walkMeters + egress.dist
          // Slight penalty for transfers keeps direct/simpler options competitive.
          const totalScore =
            state.scoreSec +
            est.sec +
            egress.dur +
            (round > 0 ? DEFAULT_FALLBACK_TRANSFER_WAIT_PENALTY_SEC : 0)
          pushCandidate({
            steps: finalSteps,
            walkAfter,
            estimatedScoreSec: totalScore,
            transferCount,
            walkMeters: totalWalk,
            stopCount: state.stopCount + est.stops,
          })
          if (egress.dist === 0) continue
        }

        // Only expand further if we still have transfer budget remaining.
        if (round + 1 >= maxLegs) continue
        const alightNode = graph.nodesByKey.get(alightKey)
        if (!alightNode) continue

        // Prefer expanding at hubs/interchanges/nodes that actually connect to other routes or walk links.
        const nextOccs = graph.patternOccurrencesByNodeKey.get(alightKey)
        const nextWalks = graph.walkEdgesByFromKey.get(alightKey)
        const hasOtherRoute =
          (nextOccs?.some((o) => {
            const p = graph.patternsById.get(o.patternId)
            return p && p.routeId !== route.id && allowedModes.has(p.mode)
          }) ?? false)
        const hasWalkLink = Boolean(nextWalks && nextWalks.length > 0)
        if (!hasOtherRoute && !hasWalkLink) continue

        const est = estimateQuickEdgeSec(graph, route, pattern, boardIdx, alightIdx)
        const baseScore =
          state.scoreSec +
          est.sec +
          DEFAULT_FALLBACK_TRANSFER_WAIT_PENALTY_SEC

        const nextRound = round + 1
        const step: RawSearchStep = {
          pattern,
          boardIdx,
          alightIdx,
          boardNodeKey: state.nodeKey,
          alightNodeKey: alightKey,
          walkBefore: initialWalk,
        }

        // Stay-at-stop transfer (0m walk).
        if (hasOtherRoute) {
          const pruneKey = `${alightKey}|${nextRound}`
          const prevBest = bestByNodeAndRound.get(pruneKey)
          if (prevBest === undefined || baseScore < prevBest - 15) {
            bestByNodeAndRound.set(pruneKey, baseScore)
            const nextUsed = new Set(state.usedRouteIds)
            nextUsed.add(route.id)
            const nextVisited = new Set(state.visitedNodeKeys)
            nextVisited.add(alightKey)
            queue.push({
              nodeKey: alightKey,
              scoreSec: baseScore,
              walkMeters: state.walkMeters,
              stopCount: state.stopCount + est.stops,
              steps: [...state.steps, step],
              usedRouteIds: nextUsed,
              visitedNodeKeys: nextVisited,
            })
          }
        }

        // Walk transfer to nearby stop/station (enables bus-to-metro & cross-operator transfers).
        if (nextWalks) {
          for (const walkEdge of nextWalks) {
            if (walkEdge.distanceMeters > maxWalkMeters) continue
            if (state.visitedNodeKeys.has(walkEdge.toNodeKey)) continue
            const toOccs = graph.patternOccurrencesByNodeKey.get(walkEdge.toNodeKey)
            const toHasMode = toOccs?.some((o) => {
              const p = graph.patternsById.get(o.patternId)
              return p && p.routeId !== route.id && allowedModes.has(p.mode)
            })
            if (!toHasMode) continue
            const walkScore = baseScore + walkEdge.durationSec
            const pruneKey = `${walkEdge.toNodeKey}|${nextRound}`
            const prevBest = bestByNodeAndRound.get(pruneKey)
            if (prevBest !== undefined && walkScore >= prevBest - 15) continue
            bestByNodeAndRound.set(pruneKey, walkScore)
            const nextUsed = new Set(state.usedRouteIds)
            nextUsed.add(route.id)
            const nextVisited = new Set(state.visitedNodeKeys)
            nextVisited.add(alightKey)
            nextVisited.add(walkEdge.toNodeKey)
            queue.push({
              nodeKey: walkEdge.toNodeKey,
              scoreSec: walkScore,
              walkMeters: state.walkMeters + walkEdge.distanceMeters,
              stopCount: state.stopCount + est.stops,
              steps: [...state.steps, step],
              usedRouteIds: nextUsed,
              visitedNodeKeys: nextVisited,
            })
          }
        }
      }
    }
  }

  return candidates
}

function materializeCandidate(
  graph: JourneyGraph,
  raw: RawPathCandidate,
  origin: JourneyStopNode,
  destination: JourneyStopNode,
  waypointResolutions: JourneyWaypointResolution[],
  startTimeSec: number,
  nowMs: number,
  departureTimestampMs: number,
  indexId: string,
): JourneyCandidate | undefined {
  const legs: JourneyLeg[] = []
  const transfers: JourneyTransfer[] = []
  let currentTimeSec = startTimeSec

  const pushWalkConnector = (
    fromNode: JourneyStopNode,
    toNode: JourneyStopNode,
    distMeters: number,
    durSec: number,
  ) => {
    if (distMeters <= 0 && fromNode.key === toNode.key) return
    const walkLeg = buildWalkLeg(
      graph,
      fromNode,
      toNode,
      distMeters,
      durSec,
      legs.length,
      `${indexId}-leg-${legs.length}`,
      currentTimeSec,
    )
    legs.push(walkLeg)
    currentTimeSec += walkLeg.durationSec
  }

  for (let i = 0; i < raw.steps.length; i++) {
    const step = raw.steps[i]!
    const route = graph.routesById.get(step.pattern.routeId)
    if (!route) return undefined
    const boardNode = graph.nodesByKey.get(step.boardNodeKey)
    const alightNode = graph.nodesByKey.get(step.alightNodeKey)
    if (!boardNode || !alightNode) return undefined

    // Access walk at start of journey.
    if (i === 0 && step.walkBefore && step.walkBefore.distanceMeters > 0) {
      const fromOrigin = graph.nodesByKey.get(step.walkBefore.fromNodeKey) ?? origin
      pushWalkConnector(
        fromOrigin,
        boardNode,
        step.walkBefore.distanceMeters,
        step.walkBefore.durationSec,
      )
    }

    const prevLeg = legs[legs.length - 1]
    let transferWalkDist: number | undefined
    let transferWalkDur = 0
    let transferOfficial = false
    let transferSourceLabel: string | undefined

    if (prevLeg && prevLeg.mode !== 'walk') {
      const pairKey = `${prevLeg.alightStop.key}->${boardNode.key}`
      const officialRule = graph.officialTransfersByPair.get(pairKey)
      if (officialRule) {
        transferOfficial = true
        transferSourceLabel = officialRule.sourceLabel
        transferWalkDist =
          prevLeg.alightStop.key === boardNode.key
            ? 0
            : distanceMeters(
                prevLeg.alightStop.lat,
                prevLeg.alightStop.lon,
                boardNode.lat,
                boardNode.lon,
              )
        transferWalkDur =
          officialRule.minTransferTimeSec && officialRule.minTransferTimeSec > 0
            ? officialRule.minTransferTimeSec
            : Math.max(60, Math.round(transferWalkDist / WALK_SPEED_MPS))
      } else if (prevLeg.alightStop.key !== boardNode.key) {
        transferWalkDist = distanceMeters(
          prevLeg.alightStop.lat,
          prevLeg.alightStop.lon,
          boardNode.lat,
          boardNode.lon,
        )
        transferWalkDur = Math.max(30, Math.round(transferWalkDist / WALK_SPEED_MPS))
      } else {
        transferWalkDist = 0
        transferWalkDur = 60 // Same-stop boarding buffer (estimated, not platform-guaranteed).
      }

      if (transferWalkDist > 15 && prevLeg.alightStop.key !== boardNode.key) {
        pushWalkConnector(prevLeg.alightStop, boardNode, transferWalkDist, transferWalkDur)
      } else {
        currentTimeSec += transferWalkDur
      }
    }

    const leg = estimateTransitLeg(
      graph,
      route,
      step.pattern,
      step.boardIdx,
      step.alightIdx,
      currentTimeSec,
      nowMs,
      legs.length,
      `${indexId}-leg-${legs.length}`,
    )

    if (prevLeg && prevLeg.mode !== 'walk') {
      const isSameStop = prevLeg.alightStop.key === boardNode.key
      const isCrossMode = prevLeg.mode !== leg.mode
      const modeLabel = isCrossMode
        ? `${formatModeName(prevLeg.mode)} to ${formatModeName(leg.mode)} transfer`
        : `${formatModeName(leg.mode)} transfer`
      const basis = transferOfficial
        ? `${transferSourceLabel ?? 'Official transfer rule'}${leg.isWaitTimeKnown ? ' with timetable wait estimate.' : '.'}`
        : leg.isWaitTimeKnown
          ? `Estimated ${isSameStop ? 'same-stop' : 'walking'} transfer with timetable waiting time.`
          : `Estimated ${isSameStop ? 'same-stop' : 'walking'} transfer. Waiting time unavailable (no timetable for connecting service).`

      transfers.push({
        id: `${indexId}-tr-${transfers.length}`,
        afterLegIndex: prevLeg.index,
        fromMode: prevLeg.mode,
        toMode: leg.mode,
        fromOperatorId: prevLeg.operatorId,
        toOperatorId: leg.operatorId,
        alightStop: prevLeg.alightStop,
        boardStop: boardNode,
        walkDistanceMeters: transferWalkDist,
        walkDurationSec: transferWalkDur,
        waitDurationSec: leg.isWaitTimeKnown ? leg.waitDurationSec : undefined,
        isWaitTimeKnown: leg.isWaitTimeKnown,
        isEstimated: !transferOfficial || !leg.isScheduleExact,
        isOfficialRule: transferOfficial,
        interchangeLabel: isSameStop ? prevLeg.alightStop.name : `${prevLeg.alightStop.name} → ${boardNode.name}`,
        basis: `${modeLabel}: ${basis}`,
      })
    }

    legs.push(leg)
    currentTimeSec = leg.arrivalSec ?? currentTimeSec + leg.durationSec
  }

  // Egress walk at end of journey.
  if (raw.walkAfter && raw.walkAfter.distanceMeters > 0) {
    const fromStop = graph.nodesByKey.get(raw.walkAfter.fromNodeKey)
    if (fromStop) {
      pushWalkConnector(fromStop, destination, raw.walkAfter.distanceMeters, raw.walkAfter.durationSec)
    }
  }

  return buildCandidateSummary(
    graph,
    indexId,
    origin,
    destination,
    waypointResolutions,
    legs,
    transfers,
    departureTimestampMs,
  )
}

function buildCandidateSummary(
  graph: JourneyGraph,
  id: string,
  origin: JourneyStopNode,
  destination: JourneyStopNode,
  waypointResolutions: JourneyWaypointResolution[],
  legs: JourneyLeg[],
  transfers: JourneyTransfer[],
  departureTimestampMs: number,
  category: JourneyCategory = 'alternative',
  label = 'Alternative',
): JourneyCandidate {
  const transitLegs = legs.filter((l) => l.mode !== 'walk')
  const walkLegs = legs.filter((l) => l.mode === 'walk')

  const modesUsed = [...new Set(transitLegs.map((l) => l.mode as TransitMode))]
  const operatorIds = [...new Set(transitLegs.map((l) => l.operatorId))]
  const rideDurationSec = transitLegs.reduce((sum, l) => sum + l.durationSec, 0)
  const walkDurationSec = walkLegs.reduce((sum, l) => sum + l.durationSec, 0)
  const transferDurationSec = transfers.reduce(
    (sum, t) => sum + t.walkDurationSec + (t.waitDurationSec ?? 0),
    0,
  )
  // Avoid double-counting walking legs already added inside legs[].
  const walkLegIdsDuration = walkLegs.reduce((sum, l) => sum + l.durationSec, 0)
  const nonWalkTransferSec = transfers.reduce(
    (sum, t) => sum + (t.waitDurationSec ?? 0) + (t.alightStop.key === t.boardStop.key ? t.walkDurationSec : 0),
    0,
  )
  const totalDurationSec = rideDurationSec + walkLegIdsDuration + nonWalkTransferSec

  const transitDistanceMeters = transitLegs.reduce((sum, l) => sum + l.distanceMeters, 0)
  const walkDistanceMeters = walkLegs.reduce((sum, l) => sum + l.distanceMeters, 0)
  const totalDistanceMeters = transitDistanceMeters + walkDistanceMeters
  const stopCount = transitLegs.reduce((sum, l) => sum + l.stopCount, 0)

  const knownWaits = transfers.filter((t) => t.isWaitTimeKnown && t.waitDurationSec !== undefined)
  const waitDurationSec =
    knownWaits.length > 0
      ? knownWaits.reduce((sum, t) => sum + (t.waitDurationSec ?? 0), 0)
      : undefined
  const hasUnknownWaitTime = transfers.some((t) => !t.isWaitTimeKnown)

  const hasLiveData = transitLegs.some((l) => l.dataSource === 'live_gps')
  const hasScheduleData = transitLegs.some(
    (l) => l.dataSource === 'schedule_timetable' || l.dataSource === 'frequency_estimate',
  )
  const isApproximate = transitLegs.some(
    (l) => l.dataSource === 'network_estimate' || l.isDurationEstimated,
  )

  const firstDep = legs[0]?.departureSec
  const lastArr = legs.at(-1)?.arrivalSec

  // Determine overall reliability conservatively (weakest link wins).
  const confidenceRank: Record<EtaConfidence, number> = { high: 3, medium: 2, low: 1, none: 0 }
  const weakestRank = transitLegs.reduce(
    (min, leg) => Math.min(min, confidenceRank[leg.confidence]),
    3,
  )
  const reliability: EtaConfidence =
    weakestRank === 3 ? 'high' : weakestRank === 2 ? 'medium' : weakestRank === 1 ? 'low' : 'none'

  const freshnessState: TrackingFreshnessState = hasLiveData
    ? 'LIVE'
    : transitLegs.every((l) => l.trackingState === 'SCHEDULED')
      ? 'SCHEDULED'
      : 'ESTIMATED'

  const lastUpdatedAtMs = transitLegs.reduce<number | undefined>((latest, leg) => {
    if (!leg.lastUpdatedAtMs) return latest
    return latest === undefined || leg.lastUpdatedAtMs > latest ? leg.lastUpdatedAtMs : latest
  }, undefined)

  // Fare evaluation (only verified data — never fabricates fares).
  const fareLegs: JourneyFareSummary['legs'] = transitLegs.map((leg) => {
    const mode = leg.mode as TransitMode
    if (!graph.resolveLegFare) {
      return {
        legId: leg.id,
        mode,
        operatorId: leg.operatorId,
        routeNumber: leg.routeNumber,
        available: false,
        reason: `Verified fare data unavailable for ${leg.operatorShortName}.`,
      }
    }
    const res = graph.resolveLegFare({
      cityId: graph.cityId,
      operatorId: leg.operatorId,
      mode,
      routeId: leg.routeId,
      boardStopId: leg.boardStop.id,
      alightStopId: leg.alightStop.id,
      departureTimestampMs,
    })
    return {
      legId: leg.id,
      mode,
      operatorId: leg.operatorId,
      routeNumber: leg.routeNumber,
      available: res.available,
      fareInr: res.fareInr,
      productCode: res.productCode,
      productName: res.productName,
      source: res.source,
      lastVerifiedAt: res.lastVerifiedAt,
      isStale: res.isStale,
      reason: res.reason,
    }
  })

  const availableFareLegs = fareLegs.filter((f) => f.available && f.fareInr !== undefined)
  const allFaresAvailable = transitLegs.length > 0 && availableFareLegs.length === transitLegs.length
  const hasPartialFare = availableFareLegs.length > 0 && !allFaresAvailable
  const verifiedSum = availableFareLegs.reduce((sum, f) => sum + (f.fareInr ?? 0), 0)
  const disclaimer = transitLegs.length
    ? graph.resolveLegFare?.({
        cityId: graph.cityId,
        operatorId: transitLegs[0]!.operatorId,
        mode: transitLegs[0]!.mode as TransitMode,
        routeId: transitLegs[0]!.routeId,
        boardStopId: transitLegs[0]!.boardStop.id,
        alightStopId: transitLegs[0]!.alightStop.id,
        departureTimestampMs,
      }).disclaimer
    : undefined

  const fare: JourneyFareSummary = {
    available: allFaresAvailable,
    totalFareInr: allFaresAvailable ? verifiedSum : undefined,
    verifiedLegsTotalInr: availableFareLegs.length > 0 ? verifiedSum : undefined,
    hasPartialFare,
    currency: 'INR',
    legs: fareLegs,
    note: allFaresAvailable
      ? 'Estimated from verified fare rules.'
      : hasPartialFare
        ? `Partial fare only (INR ${verifiedSum} verified for ${availableFareLegs.length} of ${transitLegs.length} transit legs); remaining leg fares unavailable.`
        : 'Fare unavailable — verified fare rules are not bundled for this service.',
    disclaimer,
  }

  // Honest limitations list.
  const limitations = new Set<string>(graph.limitations)
  if (transitLegs.some((l) => l.geometrySource === 'stop_sequence')) {
    limitations.add('One or more legs connect stops in sequence because road shape geometry is unavailable.')
  }
  if (hasUnknownWaitTime) {
    limitations.add('Waiting time at unscheduled transfer stops is not included in the duration estimate.')
  }
  if (transitLegs.some((l) => l.dataSource === 'network_estimate')) {
    limitations.add('Duration includes approximate network-based estimates (no official timetable or live speed).')
  }

  return {
    id,
    cityId: graph.cityId,
    datasetVersion: graph.datasetVersion,
    category,
    label,
    origin,
    destination,
    waypoints: waypointResolutions,
    legs,
    transfers,
    modesUsed,
    operatorIds,
    totalDurationSec,
    rideDurationSec,
    walkDurationSec,
    transferDurationSec,
    waitDurationSec,
    hasUnknownWaitTime,
    totalDistanceMeters,
    transitDistanceMeters,
    walkDistanceMeters,
    stopCount,
    transferCount: transfers.length,
    departureSec: firstDep,
    arrivalSec: lastArr,
    hasLiveData,
    hasScheduleData,
    isApproximate,
    reliability,
    freshnessState,
    lastUpdatedAtMs,
    fare,
    limitations: [...limitations],
  }
}

function selectDiverseAlternatives(
  candidates: JourneyCandidate[],
  maxAlternatives: number,
): JourneyCandidate[] {
  if (candidates.length === 0) return []
  const byFastest = [...candidates].sort(
    (a, b) =>
      a.totalDurationSec - b.totalDurationSec ||
      a.transferCount - b.transferCount ||
      a.walkDistanceMeters - b.walkDistanceMeters,
  )
  const byFewestTransfers = [...candidates].sort(
    (a, b) => a.transferCount - b.transferCount || a.totalDurationSec - b.totalDurationSec,
  )
  const byLeastWalk = [...candidates].sort(
    (a, b) => a.walkDistanceMeters - b.walkDistanceMeters || a.totalDurationSec - b.totalDurationSec,
  )
  const byFewestStops = [...candidates].sort(
    (a, b) => a.stopCount - b.stopCount || a.totalDurationSec - b.totalDurationSec,
  )

  const picked = new Set<string>()
  const out: JourneyCandidate[] = []

  const add = (cand: JourneyCandidate | undefined, category: JourneyCategory, label: string) => {
    if (!cand || picked.has(cand.id) || out.length >= maxAlternatives) return
    picked.add(cand.id)
    out.push({ ...cand, category, label })
  }

  const fastest = byFastest[0]!
  const minTransfers = byFewestTransfers[0]!.transferCount
  add(
    fastest,
    'fastest',
    fastest.transferCount === minTransfers ? 'Fastest · Fewest transfers' : 'Fastest',
  )
  add(byFewestTransfers[0], 'fewest_transfers', 'Fewest transfers')
  add(byLeastWalk[0], 'least_walking', 'Least walking')
  add(byFewestStops[0], 'fewest_stops', 'Fewest stops')

  // Ensure mode diversity (e.g. include a Metro-only or Bus-only or multimodal option if found).
  const representedModeCombos = new Set(out.map((c) => [...c.modesUsed].sort().join('+')))
  for (const cand of byFastest) {
    if (out.length >= maxAlternatives) break
    const combo = [...cand.modesUsed].sort().join('+')
    if (!representedModeCombos.has(combo)) {
      representedModeCombos.add(combo)
      add(cand, 'alternative', `Via ${cand.modesUsed.map(formatModeName).join(' + ')}`)
    }
  }

  for (const cand of byFastest) {
    if (out.length >= maxAlternatives) break
    add(cand, 'alternative', 'Alternative')
  }

  return out
}

function stitchSegmentCandidates(
  graph: JourneyGraph,
  segA: JourneyCandidate,
  segB: JourneyCandidate,
  origin: JourneyStopNode,
  destination: JourneyStopNode,
  waypoints: JourneyWaypointResolution[],
  departureTimestampMs: number,
  waypointNode: JourneyStopNode,
  waypointId: string,
): JourneyCandidate {
  const combinedLegs: JourneyLeg[] = []
  const combinedTransfers: JourneyTransfer[] = []
  const legIdBase = `${segA.id}__${segB.id}`

  for (const leg of segA.legs) {
    const nextIdx = combinedLegs.length
    combinedLegs.push({ ...leg, id: `${legIdBase}-leg-${nextIdx}`, index: nextIdx })
  }
  const offsetA = 0
  for (const tr of segA.transfers) {
    combinedTransfers.push({
      ...tr,
      id: `${legIdBase}-tr-${combinedTransfers.length}`,
      afterLegIndex: tr.afterLegIndex + offsetA,
    })
  }

  const lastLegA = combinedLegs[combinedLegs.length - 1]
  const firstLegB = segB.legs[0]
  if (lastLegA) lastLegA.endsAtWaypointId = waypointId

  const bOffset = combinedLegs.length
  if (lastLegA && firstLegB && lastLegA.mode !== 'walk' && firstLegB.mode !== 'walk') {
    const sameStop = lastLegA.alightStop.key === firstLegB.boardStop.key
    const dist = sameStop
      ? 0
      : distanceMeters(
          lastLegA.alightStop.lat,
          lastLegA.alightStop.lon,
          firstLegB.boardStop.lat,
          firstLegB.boardStop.lon,
        )
    const walkDur = sameStop ? 60 : Math.max(30, Math.round(dist / WALK_SPEED_MPS))
    combinedTransfers.push({
      id: `${legIdBase}-tr-${combinedTransfers.length}`,
      afterLegIndex: lastLegA.index,
      fromMode: lastLegA.mode,
      toMode: firstLegB.mode,
      fromOperatorId: lastLegA.operatorId,
      toOperatorId: firstLegB.operatorId,
      alightStop: lastLegA.alightStop,
      boardStop: firstLegB.boardStop,
      walkDistanceMeters: dist,
      walkDurationSec: walkDur,
      waitDurationSec: firstLegB.isWaitTimeKnown ? firstLegB.waitDurationSec : undefined,
      isWaitTimeKnown: firstLegB.isWaitTimeKnown,
      isEstimated: true,
      isOfficialRule: false,
      interchangeLabel: `Via ${waypointNode.name}`,
      basis: firstLegB.isWaitTimeKnown
        ? `Continue from waypoint ${waypointNode.name} with timetable waiting time.`
        : `Continue from waypoint ${waypointNode.name}. Waiting time unavailable for connecting service.`,
    })
  }

  for (let i = 0; i < segB.legs.length; i++) {
    const leg = segB.legs[i]!
    const nextIdx = combinedLegs.length
    combinedLegs.push({
      ...leg,
      id: `${legIdBase}-leg-${nextIdx}`,
      index: nextIdx,
      ...(i === 0 ? { startsAtWaypointId: waypointId } : {}),
    })
  }
  for (const tr of segB.transfers) {
    combinedTransfers.push({
      ...tr,
      id: `${legIdBase}-tr-${combinedTransfers.length}`,
      afterLegIndex: tr.afterLegIndex + bOffset,
    })
  }

  return buildCandidateSummary(
    graph,
    legIdBase,
    origin,
    destination,
    waypoints,
    combinedLegs,
    combinedTransfers,
    departureTimestampMs,
  )
}

export function formatModeName(mode: TransitMode | 'walk'): string {
  switch (mode) {
    case 'bus':
      return 'Bus'
    case 'metro':
      return 'Metro'
    case 'suburban_rail':
      return 'Rail'
    case 'brts':
      return 'BRTS'
    case 'tram':
      return 'Tram'
    case 'ferry':
      return 'Ferry'
    case 'walk':
      return 'Walk'
  }
}

/**
 * Unified, city-independent multi-city journey planner.
 * Supports direct, multi-leg, multi-operator, multimodal, walking transfers,
 * and ordered intermediate waypoints across all configured cities.
 */
export function planMultiCityJourney(
  graph: JourneyGraph,
  request: JourneySearchRequest,
): JourneySearchResult {
  const computedAtMs = Date.now()
  if (request.signal?.aborted || !isCityEpochCurrent(request.requestEpoch, request.getCurrentEpoch)) {
    return {
      status: 'aborted',
      cityId: graph.cityId,
      datasetVersion: graph.datasetVersion,
      options: [],
      waypointResolutions: [],
      limitations: [...graph.limitations],
      computedAtMs,
    }
  }

  const maxWalkMeters = request.maxWalkMeters ?? DEFAULT_MAX_WALK_METERS
  const maxTransfers = request.maxTransfers ?? DEFAULT_MAX_TRANSFERS
  const maxAlternatives = request.maxAlternatives ?? DEFAULT_MAX_ALTERNATIVES

  // Respect city enabled modes strictly.
  const requestedModes = request.allowedModes?.length
    ? request.allowedModes.filter((m) => graph.enabledModes.includes(m))
    : [...graph.enabledModes]
  if (requestedModes.length === 0) {
    return {
      status: 'invalid_input',
      cityId: graph.cityId,
      datasetVersion: graph.datasetVersion,
      message: 'No supported transport modes are selected for this city.',
      options: [],
      waypointResolutions: [],
      limitations: [...graph.limitations],
      computedAtMs,
    }
  }
  const allowedModesSet = new Set<TransitMode>(requestedModes)

  const originRes = resolveWaypoint(graph, request.origin, maxWalkMeters, requestedModes)
  const destRes = resolveWaypoint(graph, request.destination, maxWalkMeters, requestedModes)
  const waypointResList = (request.waypoints ?? []).map((wp) =>
    resolveWaypoint(graph, wp, maxWalkMeters, requestedModes),
  )

  const allResolutions = [originRes, ...waypointResList, destRes]

  if (originRes.status === 'unmapped' || originRes.status === 'disconnected') {
    return {
      status: 'disconnected_waypoint',
      cityId: graph.cityId,
      datasetVersion: graph.datasetVersion,
      message: originRes.note ?? 'Origin stop is not connected to the transit network.',
      options: [],
      waypointResolutions: allResolutions,
      limitations: [...graph.limitations],
      computedAtMs,
    }
  }
  if (destRes.status === 'unmapped' || destRes.status === 'disconnected') {
    return {
      status: 'disconnected_waypoint',
      cityId: graph.cityId,
      datasetVersion: graph.datasetVersion,
      message: destRes.note ?? 'Destination stop is not connected to the transit network.',
      options: [],
      waypointResolutions: allResolutions,
      limitations: [...graph.limitations],
      computedAtMs,
    }
  }

  for (const wpRes of waypointResList) {
    if (wpRes.status === 'unmapped' || wpRes.status === 'disconnected') {
      return {
        status: 'disconnected_waypoint',
        cityId: graph.cityId,
        datasetVersion: graph.datasetVersion,
        message: wpRes.note ?? `Intermediate stop "${wpRes.label}" is not connected to the transit network.`,
        options: [],
        waypointResolutions: allResolutions,
        limitations: [...graph.limitations],
        computedAtMs,
      }
    }
  }

  const orderedPoints = allResolutions
    .map((r) => ({ res: r, node: r.matchedNode! }))
    .filter((item, idx, arr) => idx === 0 || item.node.key !== arr[idx - 1]!.node.key)

  if (orderedPoints.length < 2) {
    return {
      status: 'invalid_input',
      cityId: graph.cityId,
      datasetVersion: graph.datasetVersion,
      message: 'Choose two different stops or stations to plan a journey.',
      options: [],
      waypointResolutions: allResolutions,
      limitations: [...graph.limitations],
      computedAtMs,
    }
  }

  const departureTimestampMs = request.departureTimeMs ?? computedAtMs
  const localClock = getLocalDateAndTimeSec(departureTimestampMs, graph.timezone)
  const startTimeSec = request.departureTimeSec ?? localClock.timeSec

  // Solve each sequential segment `(point[i] -> point[i+1])`.
  const segmentOptionsList: JourneyCandidate[][] = []
  let segmentStartSec = startTimeSec

  for (let i = 0; i < orderedPoints.length - 1; i++) {
    if (request.signal?.aborted || !isCityEpochCurrent(request.requestEpoch, request.getCurrentEpoch)) {
      return {
        status: 'aborted',
        cityId: graph.cityId,
        datasetVersion: graph.datasetVersion,
        options: [],
        waypointResolutions: allResolutions,
        limitations: [...graph.limitations],
        computedAtMs,
      }
    }

    const from = orderedPoints[i]!
    const to = orderedPoints[i + 1]!
    const rawPaths = searchSegmentPaths(
      graph,
      from.node.key,
      to.node.key,
      allowedModesSet,
      maxTransfers,
      maxWalkMeters,
    )

    if (rawPaths.length === 0) {
      return {
        status: 'no_route',
        cityId: graph.cityId,
        datasetVersion: graph.datasetVersion,
        message:
          orderedPoints.length > 2
            ? `No valid transit connection found between "${from.node.name}" and "${to.node.name}" with the selected modes.`
            : `No valid transit connection found between "${from.node.name}" and "${to.node.name}" within ${maxTransfers} transfers.`,
        options: [],
        waypointResolutions: allResolutions,
        limitations: [...graph.limitations],
        computedAtMs,
      }
    }

    // Materialize top raw candidates using Phase 6 ETA & schedule evidence.
    rawPaths.sort(
      (a, b) =>
        a.estimatedScoreSec - b.estimatedScoreSec ||
        a.transferCount - b.transferCount ||
        a.walkMeters - b.walkMeters,
    )
    const materialized: JourneyCandidate[] = []
    for (let r = 0; r < Math.min(rawPaths.length, 18); r++) {
      const built = materializeCandidate(
        graph,
        rawPaths[r]!,
        from.node,
        to.node,
        allResolutions,
        segmentStartSec,
        departureTimestampMs,
        departureTimestampMs,
        `${graph.cityId}-s${i}-c${r}`,
      )
      if (built) materialized.push(built)
    }

    if (materialized.length === 0) {
      return {
        status: 'no_route',
        cityId: graph.cityId,
        datasetVersion: graph.datasetVersion,
        message: `Could not construct valid stop sequences between "${from.node.name}" and "${to.node.name}".`,
        options: [],
        waypointResolutions: allResolutions,
        limitations: [...graph.limitations],
        computedAtMs,
      }
    }

    const picked = selectDiverseAlternatives(materialized, orderedPoints.length > 2 ? 3 : maxAlternatives)
    segmentOptionsList.push(picked)
    segmentStartSec = picked[0]!.arrivalSec ?? segmentStartSec + picked[0]!.totalDurationSec
  }

  // Stitch sequential segments together for intermediate waypoint journeys.
  let combined: JourneyCandidate[] = segmentOptionsList[0]!
  for (let i = 1; i < segmentOptionsList.length; i++) {
    const nextSegOptions = segmentOptionsList[i]!
    const waypointPoint = orderedPoints[i]!
    const stitched: JourneyCandidate[] = []
    for (const segA of combined.slice(0, 3)) {
      for (const segB of nextSegOptions.slice(0, 3)) {
        stitched.push(
          stitchSegmentCandidates(
            graph,
            segA,
            segB,
            originRes.matchedNode!,
            destRes.matchedNode!,
            allResolutions,
            departureTimestampMs,
            waypointPoint.node,
            waypointPoint.res.id,
          ),
        )
      }
    }
    combined = selectDiverseAlternatives(stitched, maxAlternatives)
  }

  const finalOptions = selectDiverseAlternatives(combined, maxAlternatives)
  return {
    status: 'ok',
    cityId: graph.cityId,
    datasetVersion: graph.datasetVersion,
    options: finalOptions,
    waypointResolutions: allResolutions,
    limitations: [...graph.limitations],
    computedAtMs,
  }
}

/** Filters and sorts journey alternatives for comparison UI. */
export function filterAndSortJourneys(
  options: readonly JourneyCandidate[],
  filters: JourneyFilterOptions,
  sortBy: JourneySortBy = 'recommended',
): JourneyCandidate[] {
  const allowedSet = filters.allowedModes?.length ? new Set(filters.allowedModes) : undefined

  const filtered = options.filter((opt) => {
    if (allowedSet && opt.modesUsed.some((m) => !allowedSet.has(m))) return false
    if (filters.maxTransfers !== undefined && opt.transferCount > filters.maxTransfers) return false
    if (filters.maxWalkMeters !== undefined && opt.walkDistanceMeters > filters.maxWalkMeters) {
      return false
    }
    return true
  })

  const sorted = [...filtered]
  switch (sortBy) {
    case 'duration':
      sorted.sort((a, b) => a.totalDurationSec - b.totalDurationSec || a.transferCount - b.transferCount)
      break
    case 'transfers':
      sorted.sort((a, b) => a.transferCount - b.transferCount || a.totalDurationSec - b.totalDurationSec)
      break
    case 'walking':
      sorted.sort((a, b) => a.walkDistanceMeters - b.walkDistanceMeters || a.totalDurationSec - b.totalDurationSec)
      break
    case 'stops':
      sorted.sort((a, b) => a.stopCount - b.stopCount || a.totalDurationSec - b.totalDurationSec)
      break
    case 'fare':
      sorted.sort((a, b) => {
        const aFare = a.fare.available ? (a.fare.totalFareInr ?? Infinity) : Infinity
        const bFare = b.fare.available ? (b.fare.totalFareInr ?? Infinity) : Infinity
        return aFare - bFare || a.totalDurationSec - b.totalDurationSec
      })
      break
    case 'recommended':
    default: {
      const rank = (c: JourneyCandidate) =>
        c.category === 'fastest'
          ? 0
          : c.category === 'fewest_transfers'
            ? 1
            : c.category === 'least_walking'
              ? 2
              : c.category === 'fewest_stops'
                ? 3
                : 4
      sorted.sort((a, b) => rank(a) - rank(b) || a.totalDurationSec - b.totalDurationSec)
      break
    }
  }
  return sorted
}
