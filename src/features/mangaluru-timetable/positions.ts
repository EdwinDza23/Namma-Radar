import {
  decodeLine,
  type Confidence,
  type Flag,
  type PatternRow,
  type RouteFile,
  type TimetableIndex,
} from './format.ts'
import { bearingDeg, distanceM, type LatLon } from './geo.ts'
import { MAX_SPEED_KMH, STOP_FAR_OFF_LINE_M, STOP_OFF_LINE_M } from './limits.ts'
import { between, measureLine, pointAt, projectInOrder, type MeasuredLine } from './line.ts'
import { DAY_S, dayFromDate, kolkataTime, timestampOf, weekdayBit } from './time.ts'

export interface ScheduledPosition {
  tripId: string
  routeId: string
  lat: number
  lon: number
  bearing: number
  nextStop: { id: string; name: string; lat: number; lon: number }
  nextStopIndex: number
  nextStopTime: number
  /** Scheduled progress along the trip in [0, 1]. */
  progress: number
  /** Approximate instantaneous leg speed in m/s (0 while dwelling at a stop). */
  speedMps: number
  /** Always null — timetables do not know real-time delay. */
  delaySeconds: null
  source: 'timetable'
  confidence: Confidence
  geometrySource: 'route_shape' | 'stop_sequence'
  serviceDay: number
  elapsedSec: number
  updatedAt: number
}

interface Leg {
  from: LatLon
  to: LatLon
  onLine: { line: MeasuredLine; start: number; end: number } | null
  lengthM: number
  bearing: number
}

export interface PreparedStop {
  id: string
  name: string
  lat: number
  lon: number
}

export interface PreparedPath {
  stops: PreparedStop[]
  arrive: number[]
  depart: number[]
  legs: Leg[]
  /** `[lon, lat][]` polyline ready for MapLibre GL route rendering. */
  routeLine: [number, number][]
  geometrySource: 'route_shape' | 'stop_sequence'
  totalLengthM: number
  cumulativeMeters: number[]
}

export interface PreparedTrip {
  id: string
  routeId: string
  headsign: string
  direction: number
  start: number
  end: number
  days: number
  firstDay: number
  lastDay: number
  confidence: Confidence
  flags: Flag[]
  path: PreparedPath
}

function buildPath(index: TimetableIndex, pattern: PatternRow, line: MeasuredLine | null): PreparedPath {
  const { arrive, depart } = pattern
  const stops = pattern.stops.map((i) => {
    const [id, name, lat, lon] = index.stops[i]!
    return { id, name, lat, lon, at: [lat, lon] as LatLon }
  })
  const reachM = stops.slice(1).map((_, i) => ((arrive[i + 1]! - depart[i]!) * MAX_SPEED_KMH) / 3.6)
  const projected = line && projectInOrder(stops.map((s) => s.at), line, reachM)
  const places = stops.map((stop, i) => {
    const place = projected?.[i]
    if (
      !line ||
      !place ||
      place.offsetM > Math.min(STOP_FAR_OFF_LINE_M, place.nearestM + STOP_OFF_LINE_M)
    ) {
      return { at: stop.at, along: null }
    }
    return { at: pointAt(line, place.along).at, along: place.along }
  })

  let usedLine = false
  const legs = places.slice(1).map((to, i): Leg => {
    const from = places[i]!
    let lengthM = distanceM(from.at, to.at)
    const leg: Leg = {
      from: from.at,
      to: to.at,
      onLine: null,
      lengthM,
      bearing: bearingDeg(from.at, to.at),
    }
    if (line && from.along !== null && to.along !== null && to.along >= from.along && to.along - from.along <= reachM[i]!) {
      leg.onLine = { line, start: from.along, end: to.along }
      lengthM = to.along - from.along
      leg.lengthM = lengthM
      usedLine = true
    }
    return leg
  })

  const moves = (leg: Leg | undefined) => leg !== undefined && distanceM(leg.from, leg.to) > 0
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i]!
    if (!moves(leg)) {
      leg.bearing = (legs.slice(i).find(moves) ?? legs.slice(0, i).findLast(moves) ?? leg).bearing
    }
  }

  const cumulativeMeters: number[] = [0]
  for (const leg of legs) {
    cumulativeMeters.push(cumulativeMeters.at(-1)! + leg.lengthM)
  }
  const totalLengthM = cumulativeMeters.at(-1) ?? 0
  const routeLine: [number, number][] =
    usedLine && line
      ? line.points.map(([lat, lon]) => [lon, lat])
      : stops.map((s) => [s.lon, s.lat])

  return {
    stops: stops.map(({ id, name, lat, lon }) => ({ id, name, lat, lon })),
    arrive,
    depart,
    legs,
    routeLine,
    geometrySource: usedLine ? 'route_shape' : 'stop_sequence',
    totalLengthM,
    cumulativeMeters,
  }
}

/** Precomputes line projections and stop paths once per route file. */
export function prepareRoute(index: TimetableIndex, file: RouteFile): PreparedTrip[] {
  const lines = file.shapes.map((shape) => measureLine(decodeLine(shape)))
  const paths = file.patterns.map((pattern) => buildPath(index, pattern, lines[pattern.shape] ?? null))
  const firstDay = index.validFrom ? dayFromDate(index.validFrom) : -Infinity
  const lastDay = index.validTo ? dayFromDate(index.validTo) : Infinity
  return file.trips.map((trip) => {
    const path = paths[trip.pattern]!
    return {
      id: trip.id,
      routeId: file.id,
      headsign: trip.headsign,
      direction: path.stops.length > 0 ? file.patterns[trip.pattern]!.direction : 0,
      start: trip.start,
      end: trip.start + path.arrive.at(-1)!,
      days: trip.days,
      firstDay,
      lastDay,
      confidence: trip.confidence,
      flags: trip.flags,
      path,
    }
  })
}

export function runsOn(
  trip: Pick<PreparedTrip, 'days' | 'firstDay' | 'lastDay'>,
  day: number,
  ignoreDateRange = false,
): boolean {
  if (!ignoreDateRange && (day < trip.firstDay || day > trip.lastDay)) return false
  return (trip.days & weekdayBit(day)) !== 0
}

/**
 * Evaluates where a scheduled trip should be at `nowMs`.
 * When `ignoreDateRange` is true (used only when the local feed's calendar range has
 * elapsed, disclosed honestly in the UI), weekday bitmasks still apply.
 */
export function positionAt(
  trip: PreparedTrip,
  nowMs: number,
  options?: { ignoreDateRange?: boolean },
): ScheduledPosition | null {
  const ignoreDateRange = options?.ignoreDateRange ?? false
  const now = kolkataTime(nowMs)
  for (const day of [now.day, now.day - 1]) {
    const seconds = now.seconds + (now.day - day) * DAY_S
    if (seconds < trip.start || seconds > trip.end) continue
    if (!runsOn(trip, day, ignoreDateRange)) continue
    return positionOnTrip(trip, day, seconds - trip.start, nowMs)
  }
  return null
}

export function positionOnTrip(
  trip: PreparedTrip,
  day: number,
  elapsed: number,
  nowMs: number,
): ScheduledPosition {
  const { stops, arrive, depart, legs, totalLengthM, cumulativeMeters } = trip.path
  const ahead = arrive.findIndex((time, i) => i > 0 && time > elapsed)
  const next = ahead < 0 ? stops.length - 1 : ahead
  const leg = legs[next - 1]!
  const wait = depart[next - 1]!
  const travelDuration = Math.max(0, arrive[next]! - wait)
  const isDwelling = ahead >= 0 && elapsed < wait
  const t = ahead < 0 ? 1 : isDwelling || travelDuration === 0 ? 0 : Math.min(1, (elapsed - wait) / travelDuration)

  let at = between(leg.from, leg.to, t)
  let { bearing } = leg
  if (leg.onLine) {
    const { line, start, end } = leg.onLine
    ;({ at, bearing } = pointAt(line, start + (end - start) * t))
  }
  const distanceTraveledM = cumulativeMeters[next - 1]! + leg.lengthM * t
  const progress = totalLengthM > 0 ? Math.max(0, Math.min(1, distanceTraveledM / totalLengthM)) : 0
  const speedMps =
    ahead < 0 || isDwelling || travelDuration <= 0 ? 0 : Math.min(MAX_SPEED_KMH / 3.6, leg.lengthM / travelDuration)

  return {
    tripId: trip.id,
    routeId: trip.routeId,
    lat: at[0],
    lon: at[1],
    bearing,
    nextStop: stops[next]!,
    nextStopIndex: next,
    nextStopTime: timestampOf(day, trip.start + arrive[next]!),
    progress,
    speedMps,
    delaySeconds: null,
    source: 'timetable',
    confidence: leg.onLine ? trip.confidence : 'low',
    geometrySource: leg.onLine ? 'route_shape' : 'stop_sequence',
    serviceDay: day,
    elapsedSec: elapsed,
    updatedAt: nowMs,
  }
}

export function positionsAt(
  trips: readonly PreparedTrip[],
  nowMs: number,
  options?: { ignoreDateRange?: boolean },
): ScheduledPosition[] {
  const out: ScheduledPosition[] = []
  for (const trip of trips) {
    const pos = positionAt(trip, nowMs, options)
    if (pos) out.push(pos)
  }
  return out
}
