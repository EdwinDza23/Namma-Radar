import { decodeLine, type Confidence, type PatternRow, type RouteFile, type TimetableIndex } from '../shared/format.ts'
import { bearingDeg, distanceM, type LatLon } from '../shared/geo.ts'
import { MAX_SPEED_KMH, STOP_FAR_OFF_LINE_M, STOP_OFF_LINE_M } from '../shared/limits.ts'
import { between, measureLine, pointAt, projectInOrder, type MeasuredLine } from './line.ts'
import { DAY_S, dayFromDate, kolkataTime, timestampOf, weekdayBit } from './time.ts'

/** Where a position came from, with the label to show for it. */
export const SOURCE_TEXT = { live: 'Live', recent: 'Recent', timetable: 'Timetable estimate' } as const
export type PositionSourceName = keyof typeof SOURCE_TEXT

export interface BusPosition {
  tripId: string
  routeId: string
  lat: number
  lon: number
  /** Direction of travel in degrees: 0 is north, 90 is east. */
  bearing: number
  /** null when a GPS position is too far from the route to tell. */
  nextStop: { id: string; name: string } | null
  /** Expected arrival at `nextStop`, in milliseconds since 1970: the scheduled time plus any known delay. */
  nextStopTime: number | null
  /** Negative when early, null when unknown. A timetable cannot know how late a bus is. */
  delaySeconds: number | null
  source: PositionSourceName
  confidence: Confidence
  /** The moment this position is for, in milliseconds since 1970. */
  updatedAt: number
}

/** A position worked out from the timetable, so the next stop is always known. */
export interface ScheduledPosition extends BusPosition {
  nextStop: { id: string; name: string }
  nextStopTime: number
}

/** The way from one stop to the next: along the route line, or straight. */
interface Leg {
  from: LatLon
  to: LatLon
  /** Set when the bus follows the line, from and to these metres. */
  onLine: { line: MeasuredLine; start: number; end: number } | null
  bearing: number
}

interface Path {
  stops: { id: string; name: string }[]
  arrive: number[]
  depart: number[]
  legs: Leg[]
}

export interface PreparedTrip {
  id: string
  routeId: string
  headsign: string
  /** Seconds after midnight of the service day. */
  start: number
  end: number
  days: number
  /** First and last service day, as day numbers. */
  firstDay: number
  lastDay: number
  confidence: Confidence
  path: Path
}

function buildPath(index: TimetableIndex, pattern: PatternRow, line: MeasuredLine | null): Path {
  const { arrive, depart } = pattern
  const stops = pattern.stops.map((i) => {
    const [id, name, lat, lon] = index.stops[i]!
    return { id, name, at: [lat, lon] as LatLon }
  })
  const reachM = stops.slice(1).map((_, i) => ((arrive[i + 1]! - depart[i]!) * MAX_SPEED_KMH) / 3.6)
  const projected = line && projectInOrder(stops.map((stop) => stop.at), line, reachM)
  const places = stops.map((stop, i) => {
    const place = projected?.[i]
    // Leave the line where it misses the stop by over 1 km, or does not pass the stops in this order.
    if (!line || !place || place.offsetM > Math.min(STOP_FAR_OFF_LINE_M, place.nearestM + STOP_OFF_LINE_M))
      return { at: stop.at, along: null }
    return { at: pointAt(line, place.along).at, along: place.along }
  })

  const legs = places.slice(1).map((to, i): Leg => {
    const from = places[i]!
    const leg: Leg = { from: from.at, to: to.at, onLine: null, bearing: bearingDeg(from.at, to.at) }
    // Some source lines make long detours that no bus could drive in the scheduled time.
    if (line && from.along !== null && to.along !== null && to.along - from.along <= reachM[i]!)
      leg.onLine = { line, start: from.along, end: to.along }
    return leg
  })
  // Two stops in the same place have no direction between them: use the next leg's, or the last one's.
  const moves = (leg: Leg | undefined) => leg !== undefined && distanceM(leg.from, leg.to) > 0
  for (const [i, leg] of legs.entries())
    if (!moves(leg)) leg.bearing = (legs.slice(i).find(moves) ?? legs.slice(0, i).findLast(moves) ?? leg).bearing

  return { stops: stops.map(({ id, name }) => ({ id, name })), arrive, depart, legs }
}

/** Does the slow work once per route file: unpacking lines and placing stops on them. */
export function prepareRoute(index: TimetableIndex, file: RouteFile): PreparedTrip[] {
  const lines = file.shapes.map((shape) => measureLine(decodeLine(shape)))
  const paths = file.patterns.map((pattern) => buildPath(index, pattern, lines[pattern.shape] ?? null))
  const firstDay = dayFromDate(index.validFrom)
  const lastDay = dayFromDate(index.validTo)
  return file.trips.map((trip) => {
    const path = paths[trip.pattern]!
    return {
      id: trip.id,
      routeId: file.id,
      headsign: trip.headsign,
      start: trip.start,
      end: trip.start + path.arrive.at(-1)!,
      days: trip.days,
      firstDay,
      lastDay,
      confidence: trip.confidence,
      path,
    }
  })
}

/** Whether the trip belongs to this service day. */
export function runsOn(trip: Pick<PreparedTrip, 'days' | 'firstDay' | 'lastDay'>, day: number): boolean {
  return day >= trip.firstDay && day <= trip.lastDay && (trip.days & weekdayBit(day)) !== 0
}

/** Where the bus should be now, or null when the trip is not running. */
export function positionAt(trip: PreparedTrip, nowMs: number): ScheduledPosition | null {
  const now = kolkataTime(nowMs)
  // A trip from yesterday's service can still be running after midnight.
  for (const day of [now.day, now.day - 1]) {
    const seconds = now.seconds + (now.day - day) * DAY_S
    if (seconds < trip.start || seconds > trip.end) continue
    if (!runsOn(trip, day)) continue
    return positionOnTrip(trip, day, seconds - trip.start, nowMs)
  }
  return null
}

/** Where the timetable puts the bus `elapsed` seconds into the trip that started on this service day. */
export function positionOnTrip(trip: PreparedTrip, day: number, elapsed: number, nowMs: number): ScheduledPosition {
  const { stops, arrive, depart, legs } = trip.path
  // The first stop still ahead. At the very end that is the last stop itself.
  const ahead = arrive.findIndex((time, i) => i > 0 && time > elapsed)
  const next = ahead < 0 ? stops.length - 1 : ahead
  const leg = legs[next - 1]!
  const wait = depart[next - 1]!
  // Stays at 0 while the bus waits at the stop.
  const t = ahead < 0 ? 1 : Math.max(0, (elapsed - wait) / (arrive[next]! - wait))

  let at = between(leg.from, leg.to, t)
  let { bearing } = leg
  if (leg.onLine) {
    const { line, start, end } = leg.onLine
    ;({ at, bearing } = pointAt(line, start + (end - start) * t))
  }
  return {
    tripId: trip.id,
    routeId: trip.routeId,
    lat: at[0],
    lon: at[1],
    bearing,
    nextStop: stops[next]!,
    nextStopTime: timestampOf(day, trip.start + arrive[next]!),
    delaySeconds: null,
    source: 'timetable',
    confidence: leg.onLine ? trip.confidence : 'low',
    updatedAt: nowMs,
  }
}

export function positionsAt(trips: readonly PreparedTrip[], nowMs: number): ScheduledPosition[] {
  return trips.map((trip) => positionAt(trip, nowMs)).filter((position) => position !== null)
}
