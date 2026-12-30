import { calculateEta, type EtaResult } from './core/transit/eta-engine.ts'
import type { TrackingFreshnessState } from './core/models/index.ts'
import type { Pattern, Stop, Vehicle } from './types'

const EARTH_RADIUS = 6_371_000
const radians = (degrees: number) => (degrees * Math.PI) / 180
const wrap = (degrees: number) => ((degrees % 360) + 360) % 360

function headingDifference(a: number, b: number) {
  const delta = Math.abs(wrap(a) - wrap(b))
  return Math.min(delta, 360 - delta)
}

function pathMetrics(path: [number, number][]) {
  const latitude = path.reduce((sum, point) => sum + point[1], 0) / Math.max(1, path.length)
  const cosine = Math.cos(radians(latitude))
  const points = path.map(([lon, lat]) => ({
    x: EARTH_RADIUS * cosine * radians(lon),
    y: EARTH_RADIUS * radians(lat),
  }))
  const lengths = [0]
  for (let index = 1; index < points.length; index++) {
    const previous = points[index - 1]!
    const current = points[index]!
    lengths.push(lengths[index - 1]! + Math.hypot(current.x - previous.x, current.y - previous.y))
  }
  return { latitude, cosine, points, lengths }
}

function project(path: [number, number][], point: Pick<Vehicle, 'lat' | 'lon'>) {
  if (path.length < 2) return undefined
  const metrics = pathMetrics(path)
  const x = EARTH_RADIUS * metrics.cosine * radians(point.lon)
  const y = EARTH_RADIUS * radians(point.lat)
  let bestDistance = Infinity
  let bestChainage = 0
  let bestHeading = 0
  let bestSegment = 0
  let bestFraction = 0

  for (let index = 0; index < metrics.points.length - 1; index++) {
    const start = metrics.points[index]!
    const end = metrics.points[index + 1]!
    const dx = end.x - start.x
    const dy = end.y - start.y
    const squaredLength = dx * dx + dy * dy
    const fraction = squaredLength
      ? Math.max(0, Math.min(1, ((x - start.x) * dx + (y - start.y) * dy) / squaredLength))
      : 0
    const distance = Math.hypot(x - start.x - fraction * dx, y - start.y - fraction * dy)
    if (distance < bestDistance) {
      bestDistance = distance
      bestChainage = metrics.lengths[index]! + fraction * Math.sqrt(squaredLength)
      bestHeading = wrap((Math.atan2(dx, dy) * 180) / Math.PI)
      bestSegment = index
      bestFraction = fraction
    }
  }

  return {
    distance: bestDistance,
    chainage: bestChainage,
    heading: bestHeading,
    segment: bestSegment,
    fraction: bestFraction,
    metrics,
  }
}

function patternPath(pattern: Pattern, stops: Map<string, Stop>) {
  return pattern.stopIds
    .map((stopId) => stops.get(stopId))
    .filter((stop): stop is Stop => Boolean(stop))
    .map((stop) => [stop.lon, stop.lat] as [number, number])
}

export function closestPattern(patterns: Pattern[], stops: Map<string, Stop>, vehicle: Vehicle) {
  let best: Pattern | undefined
  let bestScore = Infinity
  for (const pattern of patterns) {
    const path = patternPath(pattern, stops)
    const position = project(path, vehicle)
    if (!position) continue
    const headingCost =
      vehicle.bearing === undefined ? 0 : headingDifference(position.heading, vehicle.bearing) * 5
    const score = position.distance + headingCost
    if (score < bestScore) {
      best = pattern
      bestScore = score
    }
  }
  return best
}

export type BusFreshness = 'live' | 'delayed' | 'stale'

export type BusTripStatus =
  | 'on_route'
  | 'approaching'
  | 'at_stop'
  | 'off_route'
  | 'completed'

export type BusStopProgressState = 'completed' | 'next' | 'upcoming'

export type BusStopProgress = {
  stop: Stop
  index: number
  state: BusStopProgressState
  distanceFromBusMeters?: number
  /** Only populated when the bus is actively moving with fresh live telemetry. */
  etaMinutes?: number
  /** Evidence-based ETA result (range, confidence, geometry source, basis). */
  eta?: EtaResult
}

export type BusTripProgress = {
  status: BusTripStatus
  freshness: BusFreshness
  /** Canonical cross-city tracking freshness state. */
  trackingState: TrackingFreshnessState
  ageSeconds: number
  progressPercent: number
  distanceTraveledMeters: number
  remainingDistanceMeters: number
  totalDistanceMeters: number
  originStop?: Stop
  destinationStop?: Stop
  nearestStop?: Stop
  nearestStopDistanceMeters?: number
  nextStop?: Stop
  nextStopDistanceMeters?: number
  /** Only populated when freshness is not stale and speed is reliable (> 1.5 m/s). */
  nextStopEtaMinutes?: number
  /** Structured ETA result from the shared ETA engine. */
  nextStopEta?: EtaResult
  /** Measured/interpolated speed in km/h when reliable (> 0.5 km/h). */
  speedKmh?: number
  heading?: number
  /** True when vehicle timestamp is fresh (<= 60s). */
  isFreshLive: boolean
  /** Whether route progress and distances use road-snapped shapes or stop-sequence chords. */
  geometrySource: 'route_shape' | 'stop_sequence'
  stopStates: BusStopProgress[]
  completedCount: number
}

const FRESH_LIVE_MAX_SEC = 60
const DELAYED_MAX_SEC = 150
const OFF_ROUTE_THRESHOLD_METERS = 350
const AT_STOP_THRESHOLD_METERS = 55
const APPROACHING_STOP_METERS = 250
/** Minimum speed (m/s) required to compute a truthful short-horizon ETA (~5.4 km/h). */
const MIN_ETA_SPEED_MPS = 1.5
/** Typical Bengaluru BMTC urban effective speed bounds for ETA smoothing (m/s). */
const MAX_ETA_SPEED_MPS = 11.5

export function classifyBusFreshness(ageSeconds: number): BusFreshness {
  if (ageSeconds <= FRESH_LIVE_MAX_SEC) return 'live'
  if (ageSeconds <= DELAYED_MAX_SEC) return 'delayed'
  return 'stale'
}

/**
 * Computes truthful, real-time journey progress along a GTFS pattern and road shape.
 * Never fabricates ETAs when data is stale, the bus is off-route, or speed is unavailable.
 */
export function computeBusTripProgress(
  pattern: Pattern | undefined,
  route: [number, number][] | undefined,
  stops: Map<string, Stop>,
  vehicle: Vehicle | undefined,
  options: {
    nowSec?: number
    liveSpeedMps?: number
    liveHeading?: number
  } = {},
): BusTripProgress | undefined {
  if (!pattern || !vehicle) return undefined
  const orderedStops = pattern.stopIds
    .map((stopId) => stops.get(stopId))
    .filter((stop): stop is Stop => Boolean(stop))
  if (orderedStops.length === 0) return undefined

  const nowSec = options.nowSec ?? Date.now() / 1000
  const ageSeconds = Math.max(0, nowSec - vehicle.timestamp)
  const freshness = classifyBusFreshness(ageSeconds)
  const isFreshLive = freshness === 'live'

  const stopCoords = orderedStops.map((stop) => [stop.lon, stop.lat] as [number, number])
  const path = route && route.length >= 2 ? route : stopCoords
  if (path.length < 2) return undefined

  const metrics = pathMetrics(path)
  const totalDistanceMeters = metrics.lengths.at(-1) ?? 0
  const busPos = project(path, vehicle)
  if (!busPos) return undefined

  // Compute each stop's chainage monotonically along the route path so loops stay ordered
  const stopChainages: number[] = []
  let prevChainage = 0
  for (let i = 0; i < orderedStops.length; i++) {
    const stop = orderedStops[i]!
    const stopX = EARTH_RADIUS * metrics.cosine * radians(stop.lon)
    const stopY = EARTH_RADIUS * radians(stop.lat)
    let bestDist = Infinity
    let bestCh = prevChainage
    for (let s = 0; s < metrics.points.length - 1; s++) {
      const start = metrics.points[s]!
      const end = metrics.points[s + 1]!
      const segStartCh = metrics.lengths[s]!
      const dx = end.x - start.x
      const dy = end.y - start.y
      const sq = dx * dx + dy * dy
      const segLen = Math.sqrt(sq)
      if (segStartCh + segLen < prevChainage - 40) continue
      const free = sq ? (stopX - start.x) * dx + (stopY - start.y) * dy : 0
      const t = sq ? Math.max(0, Math.min(1, free / sq)) : 0
      const ch = segStartCh + t * segLen
      if (ch < prevChainage - 15) continue
      const d = Math.hypot(stopX - start.x - dx * t, stopY - start.y - dy * t)
      if (d < bestDist) {
        bestDist = d
        bestCh = ch
      }
    }
    const monotonic = Math.max(prevChainage, bestCh)
    stopChainages.push(monotonic)
    prevChainage = monotonic
  }

  // Nearest stop by direct distance for "Current location" readout
  let nearestStop: Stop | undefined
  let nearestStopDistanceMeters = Infinity
  for (const stop of orderedStops) {
    const d = Math.hypot(
      EARTH_RADIUS * metrics.cosine * radians(stop.lon - vehicle.lon),
      EARTH_RADIUS * radians(stop.lat - vehicle.lat),
    )
    if (d < nearestStopDistanceMeters) {
      nearestStopDistanceMeters = d
      nearestStop = stop
    }
  }

  // Reliable speed: prefer live interpolated speed only when positive & realistic, else GTFS-RT speed
  const rawSpeed =
    options.liveSpeedMps !== undefined && Number.isFinite(options.liveSpeedMps) && options.liveSpeedMps >= 0.4
      ? options.liveSpeedMps
      : vehicle.speed !== undefined && Number.isFinite(vehicle.speed) && vehicle.speed >= 0
        ? vehicle.speed
        : undefined
  const speedKmh = rawSpeed !== undefined && rawSpeed >= 0.2 ? rawSpeed * 3.6 : undefined
  const etaSpeedMps =
    freshness !== 'stale' && rawSpeed !== undefined && rawSpeed >= MIN_ETA_SPEED_MPS
      ? Math.min(MAX_ETA_SPEED_MPS, rawSpeed)
      : undefined

  const offRoute = busPos.distance > OFF_ROUTE_THRESHOLD_METERS
  const distanceTraveledMeters = Math.max(0, Math.min(totalDistanceMeters, busPos.chainage))
  const remainingDistanceMeters = Math.max(0, totalDistanceMeters - distanceTraveledMeters)
  const progressPercent =
    totalDistanceMeters > 0
      ? Math.max(0, Math.min(100, (distanceTraveledMeters / totalDistanceMeters) * 100))
      : 0

  // Determine completed, next, and upcoming stops
  let nextStopIndex = -1
  if (!offRoute) {
    for (let i = 0; i < orderedStops.length; i++) {
      const ch = stopChainages[i]!
      if (ch > distanceTraveledMeters + 25) {
        nextStopIndex = i
        break
      }
    }
  }

  let status: BusTripStatus = 'on_route'
  if (offRoute) {
    status = 'off_route'
  } else if (nextStopIndex === -1) {
    status = 'completed'
  } else {
    const nextDist = stopChainages[nextStopIndex]! - distanceTraveledMeters
    if (nearestStopDistanceMeters <= AT_STOP_THRESHOLD_METERS) {
      status = 'at_stop'
    } else if (nextDist <= APPROACHING_STOP_METERS) {
      status = 'approaching'
    }
  }

  const hasRoadShape = Boolean(route && route.length >= 2)
  const trackingState: TrackingFreshnessState =
    vehicle.trackingState === 'SCHEDULED' || vehicle.trackingState === 'ESTIMATED'
      ? vehicle.trackingState
      : vehicle.trackingState === 'UNAVAILABLE'
        ? 'UNAVAILABLE'
        : freshness === 'stale'
          ? 'STALE'
          : 'LIVE'

  const stopStates: BusStopProgress[] = orderedStops.map((stop, index) => {
    const ch = stopChainages[index]!
    const state: BusStopProgressState = offRoute
      ? 'upcoming'
      : nextStopIndex === -1 || index < nextStopIndex
        ? 'completed'
        : index === nextStopIndex
          ? 'next'
          : 'upcoming'
    const distAhead =
      state === 'completed' || offRoute ? undefined : Math.max(0, ch - distanceTraveledMeters)
    const stopsBetween =
      nextStopIndex >= 0 && index >= nextStopIndex ? index - nextStopIndex : 0
    const eta =
      distAhead !== undefined
        ? calculateEta({
            vehiclePosition: { lat: vehicle.lat, lon: vehicle.lon },
            targetStopPosition: { lat: stop.lat, lon: stop.lon },
            routeDistanceMeters: distAhead,
            geometrySource: hasRoadShape ? 'route_shape' : 'stop_sequence',
            trackingState,
            observedAtMs: vehicle.timestamp * 1000,
            nowMs: nowSec * 1000,
            freshThresholdSec: FRESH_LIVE_MAX_SEC,
            staleThresholdSec: DELAYED_MAX_SEC,
            speedMps: etaSpeedMps,
            headingDeg: options.liveHeading ?? vehicle.bearing,
            routeHeadingDeg: busPos.heading,
            isOffRoute: offRoute,
            stopsRemaining: stopsBetween,
            allowStraightLineFallback: false,
            minSpeedMps: MIN_ETA_SPEED_MPS,
            maxSpeedMps: MAX_ETA_SPEED_MPS,
          })
        : undefined
    const etaMinutes = eta?.available ? eta.minutes : undefined
    return {
      stop,
      index,
      state,
      ...(distAhead !== undefined ? { distanceFromBusMeters: distAhead } : {}),
      ...(etaMinutes !== undefined ? { etaMinutes } : {}),
      ...(eta ? { eta } : {}),
    }
  })

  const nextEntry = nextStopIndex >= 0 ? stopStates[nextStopIndex] : undefined
  const completedCount = stopStates.filter((entry) => entry.state === 'completed').length

  return {
    status,
    freshness,
    trackingState,
    ageSeconds,
    progressPercent,
    distanceTraveledMeters,
    remainingDistanceMeters,
    totalDistanceMeters,
    originStop: orderedStops[0],
    destinationStop: orderedStops.at(-1),
    nearestStop,
    nearestStopDistanceMeters: Number.isFinite(nearestStopDistanceMeters)
      ? nearestStopDistanceMeters
      : undefined,
    nextStop: nextEntry?.stop,
    nextStopDistanceMeters: nextEntry?.distanceFromBusMeters,
    nextStopEtaMinutes: nextEntry?.etaMinutes,
    nextStopEta: nextEntry?.eta,
    speedKmh,
    heading: options.liveHeading ?? vehicle.bearing ?? busPos.heading,
    isFreshLive,
    geometrySource: hasRoadShape ? 'route_shape' : 'stop_sequence',
    stopStates,
    completedCount,
  }
}

export function nextStopAlongRoute(
  pattern: Pattern | undefined,
  route: [number, number][] | undefined,
  stops: Map<string, Stop>,
  vehicle: Vehicle | undefined,
) {
  if (!pattern || !vehicle) return undefined
  const path = route && route.length >= 2 ? route : patternPath(pattern, stops)
  const position = project(path, vehicle)
  if (!position || position.distance > 2_500) return undefined

  const stopPath = patternPath(pattern, stops)
  const stopProgress = project(stopPath, vehicle)
  if (!stopProgress) return undefined
  const firstCandidate = stopProgress.segment + (stopProgress.fraction > 0.97 ? 2 : 1)
  for (let index = firstCandidate; index < pattern.stopIds.length; index++) {
    const stop = stops.get(pattern.stopIds[index]!)
    if (!stop) continue
    const stopPosition = project(path, stop)
    if (!stopPosition || stopPosition.chainage <= position.chainage + 8) continue
    return { stop, distance: stopPosition.chainage - position.chainage }
  }
  return undefined
}
