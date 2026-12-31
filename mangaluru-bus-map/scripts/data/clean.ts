import type { Confidence, Flag } from '../../src/shared/format.ts'
import { distanceM, distanceToLineM, type LatLon } from '../../src/shared/geo.ts'
import { MAX_SPEED_KMH, STOP_FAR_OFF_LINE_M, STOP_OFF_LINE_M } from '../../src/shared/limits.ts'
import type { Feed, Stop, Trip } from './gtfs.ts'

export const LIMITS = {
  removeGapS: 60 * 60,
  flagGapS: 30 * 60,
  maxSpeedKmh: MAX_SPEED_KMH,
  longTripS: 4 * 3600,
  eveningStartS: 21 * 3600,
  stopOffLineM: STOP_OFF_LINE_M,
  stopFarOffLineM: STOP_FAR_OFF_LINE_M,
  /** A line with a longer jump than this between two points is broken. */
  shapeJumpM: 10_000,
  centre: [12.87, 74.85] as LatLon,
  areaM: 30_000,
  /** A departure pattern this long, on this many routes, is unlikely to be real. */
  sharedMinTrips: 10,
  sharedMinRoutes: 5,
}

export const REMOVALS = [
  'GAP_OVER_60',
  'BACKWARD_TIME',
  'TOO_FEW_STOPS',
  'MISSING_STOP',
  'SPEED_OVER_80',
  'UNREADABLE_TIME',
  'UNKNOWN_ROUTE',
] as const
export type Removal = (typeof REMOVALS)[number]
export const REMOVAL_TEXT: Record<Removal, string> = {
  GAP_OVER_60: 'Gap over 60 minutes between consecutive stops',
  BACKWARD_TIME: 'Time goes backwards',
  TOO_FEW_STOPS: 'Fewer than 2 stops',
  MISSING_STOP: 'Stop is missing or has no coordinates',
  SPEED_OVER_80: 'Implied speed over 80 km/h',
  UNREADABLE_TIME: 'Stop time is blank or unreadable',
  UNKNOWN_ROUTE: 'Route is not in routes.txt',
}

export interface RemovalReason {
  code: Removal
  detail: string
}

/** Every reason this trip cannot be used. An empty list means it is kept. */
export function removalReasons(trip: Trip, feed: Pick<Feed, 'stops' | 'routes'>): RemovalReason[] {
  const reasons = new Map<Removal, string>()
  const add = (code: Removal, detail: string) => {
    if (!reasons.has(code)) reasons.set(code, detail)
  }
  const { stopTimes } = trip
  if (!feed.routes.has(trip.routeId)) add('UNKNOWN_ROUTE', trip.routeId)
  if (stopTimes.length < 2) add('TOO_FEW_STOPS', `${stopTimes.length} stops`)

  let longestGap = 0
  let topSpeed = 0
  for (const [i, time] of stopTimes.entries()) {
    const stop = feed.stops.get(time.stopId)
    const name = stop?.name ?? time.stopId
    if (!stop?.at) add('MISSING_STOP', name)
    if (Number.isNaN(time.arrive) || Number.isNaN(time.depart)) add('UNREADABLE_TIME', `at ${name}`)
    if (time.depart < time.arrive) add('BACKWARD_TIME', `departs ${name} before arriving`)

    const previous = stopTimes[i - 1]
    if (!previous) continue
    const from = feed.stops.get(previous.stopId)
    const leg = `${from?.name ?? previous.stopId} → ${name}`
    const seconds = time.arrive - previous.depart
    if (seconds < 0) add('BACKWARD_TIME', leg)
    if (seconds > LIMITS.removeGapS && seconds > longestGap) {
      longestGap = seconds
      reasons.set('GAP_OVER_60', `${Math.round(seconds / 60)} min, ${leg}`)
    }
    if (seconds >= 0 && from?.at && stop?.at) {
      // Straight-line distance, so the real speed is at least this. Times are in
      // whole seconds, so two times that match can still be up to 1 s apart.
      const speed = (distanceM(from.at, stop.at) / Math.max(seconds, 1)) * 3.6
      if (speed > LIMITS.maxSpeedKmh && speed > topSpeed) {
        topSpeed = speed
        reasons.set('SPEED_OVER_80', `${Math.round(speed)} km/h, ${leg}`)
      }
    }
  }
  return [...reasons].map(([code, detail]) => ({ code, detail }))
}

/** Same route, direction, stops and times. Keeps the first; days are combined. */
export function removeDuplicates(trips: Trip[]): { kept: Trip[]; duplicates: { trip: Trip; keptId: string }[] } {
  const kept = new Map<string, Trip>()
  const duplicates: { trip: Trip; keptId: string }[] = []
  for (const trip of trips) {
    const key = JSON.stringify([
      trip.routeId,
      trip.direction,
      trip.stopTimes.map((s) => [s.stopId, s.arrive, s.depart]),
    ])
    const first = kept.get(key)
    if (first) {
      duplicates.push({ trip, keptId: first.id })
      kept.set(key, { ...first, days: first.days | trip.days })
    } else kept.set(key, trip)
  }
  return { kept: [...kept.values()], duplicates }
}

export function isUsableShape(shape: LatLon[] | undefined): shape is LatLon[] {
  if (!shape || shape.length < 2) return false
  let length = 0
  for (let i = 1; i < shape.length; i++) {
    const step = distanceM(shape[i - 1]!, shape[i]!)
    if (step > LIMITS.shapeJumpM) return false
    length += step
  }
  return length > 0
}

/**
 * Routes whose departures follow a pattern shared by several other routes,
 * e.g. 07:00, 09:00, 10:00 … 22:00. The whole list may be moved by some minutes.
 */
export function findSharedTimetables(trips: Trip[]): { pattern: number[]; routeIds: string[] }[] {
  const starts = new Map<string, number[]>()
  for (const trip of trips) {
    const start = trip.stopTimes[0]?.depart
    if (start !== undefined && !Number.isNaN(start)) starts.set(trip.routeId, [...(starts.get(trip.routeId) ?? []), start])
  }
  const groups = new Map<string, string[]>()
  for (const [routeId, times] of starts) {
    if (times.length < LIMITS.sharedMinTrips) continue
    times.sort((a, b) => a - b)
    const key = times.map((time) => time - times[0]!).join()
    groups.set(key, [...(groups.get(key) ?? []), routeId])
  }
  return [...groups]
    .filter(([, routeIds]) => routeIds.length >= LIMITS.sharedMinRoutes)
    .map(([key, routeIds]) => ({ pattern: key.split(',').map(Number), routeIds }))
    .sort((a, b) => b.routeIds.length - a.routeIds.length)
}

const SERIOUS: ReadonlySet<Flag> = new Set<Flag>([
  'GAP_30_60',
  'OVER_4_HOURS',
  'NO_SHAPE',
  'STOP_FAR_OFF_LINE',
  'OUTSIDE_AREA',
  'NO_SERVICE_DAYS',
])

/** No flags: high. One minor flag: medium. A serious flag, or two minor: low. */
export function rateConfidence(flags: readonly Flag[]): Confidence {
  if (flags.length === 0) return 'high'
  return flags.length > 1 || SERIOUS.has(flags[0]!) ? 'low' : 'medium'
}

export interface CleanTrip extends Trip {
  flags: Flag[]
  confidence: Confidence
  /** Largest distance from a stop to the route line; null without a line. */
  maxOffsetM: number | null
}

export interface CleanResult {
  trips: CleanTrip[]
  removed: { trip: Trip; reasons: RemovalReason[] }[]
  duplicates: { trip: Trip; keptId: string }[]
  sharedTimetables: { pattern: number[]; routeIds: string[] }[]
}

/** Runs every rule. `trips` are the feed's trips after overrides. */
export function cleanTrips(feed: Feed, trips: Trip[]): CleanResult {
  const removed: CleanResult['removed'] = []
  const passed: Trip[] = []
  for (const trip of trips) {
    const reasons = removalReasons(trip, feed)
    if (reasons.length > 0) removed.push({ trip, reasons })
    else passed.push(trip)
  }
  const { kept, duplicates } = removeDuplicates(passed)

  // Look at all source trips: neither a removed trip nor an override makes a placeholder real.
  const sharedTimetables = findSharedTimetables(feed.trips)
  const shared = new Set(sharedTimetables.flatMap((group) => group.routeIds))
  const offsets = new Map<string, number>()
  const offsetOf = (stop: Stop, shapeId: string, shape: LatLon[]) => {
    const key = `${stop.id}|${shapeId}`
    const known = offsets.get(key) ?? distanceToLineM(stop.at!, shape)
    offsets.set(key, known)
    return known
  }

  const cleaned = kept.map((trip): CleanTrip => {
    const flags: Flag[] = []
    const { stopTimes } = trip
    const start = stopTimes[0]!.depart
    const stops = stopTimes.map((time) => feed.stops.get(time.stopId)!)
    if (stopTimes.some((time, i) => i > 0 && time.arrive - stopTimes[i - 1]!.depart >= LIMITS.flagGapS))
      flags.push('GAP_30_60')
    if (stopTimes.at(-1)!.arrive - start > LIMITS.longTripS) flags.push('OVER_4_HOURS')
    if (start > LIMITS.eveningStartS) flags.push('STARTS_AFTER_21')

    const shape = feed.shapes.get(trip.shapeId)
    let maxOffsetM: number | null = null
    if (isUsableShape(shape)) {
      maxOffsetM = Math.max(...stops.map((stop) => offsetOf(stop, trip.shapeId, shape)))
      if (maxOffsetM > LIMITS.stopFarOffLineM) flags.push('STOP_FAR_OFF_LINE')
      else if (maxOffsetM > LIMITS.stopOffLineM) flags.push('STOP_OFF_LINE')
    } else flags.push('NO_SHAPE')

    if (shared.has(trip.routeId)) flags.push('SHARED_TIMETABLE')
    if (stops.every((stop) => distanceM(stop.at!, LIMITS.centre) > LIMITS.areaM)) flags.push('OUTSIDE_AREA')
    if (trip.days === 0) flags.push('NO_SERVICE_DAYS')
    return { ...trip, flags, confidence: rateConfidence(flags), maxOffsetM }
  })
  return { trips: cleaned, removed, duplicates, sharedTimetables }
}
