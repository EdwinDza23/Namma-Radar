import { distanceM, projectToSegment, type LatLon } from '../shared/geo.ts'
import { measureLine, sliceLine } from './line.ts'
import { positionOnTrip, runsOn, type BusPosition, type PreparedTrip } from './positions.ts'
import { DAY_S, kolkataTime } from './time.ts'

/** One GPS report from a bus. */
export interface GpsFix {
  tripId: string
  lat: number
  lon: number
  /** When the bus was there, in milliseconds since 1970. Not when the report arrived. */
  time: number
  /** Direction of travel in degrees, if the bus reports it. */
  bearing?: number
}

/** Further than this from the route, the bus is not following the trip. */
const MAX_OFF_ROUTE_M = 500
/** More than this early or late is more likely a wrong trip than a delay. */
const MAX_DELAY_S = 2 * 3600
/**
 * When a road is used twice, prefer the pass closest to the timetable: each
 * 10 seconds of delay counts like 1 metre between the bus and the road. Just
 * before or after a bus turns back, this can choose the wrong pass.
 */
const DELAY_COST_M_PER_S = 0.1

interface Match {
  day: number
  /** Seconds into the trip at which the timetable puts the bus here. */
  elapsed: number
  delaySeconds: number
}

/** Finds the place on the trip where the bus is, and so how late it is. */
function matchToTrip(trip: PreparedTrip, fix: GpsFix): Match | null {
  const at: LatLon = [fix.lat, fix.lon]
  const { arrive, depart, legs } = trip.path
  const now = kolkataTime(fix.time)
  // Yesterday's trip can still be running, and a bus can be early for a trip just after midnight.
  const days = [now.day, now.day - 1, now.day + 1].filter((day) => runsOn(trip, day))
  let best: (Match & { cost: number; offsetM: number }) | null = null

  const consider = (elapsed: number, offsetM: number) => {
    for (const day of days) {
      const delaySeconds = now.seconds + (now.day - day) * DAY_S - trip.start - elapsed
      const cost = offsetM ** 2 + (delaySeconds * DELAY_COST_M_PER_S) ** 2
      if (!best || cost < best.cost) best = { day, elapsed, delaySeconds, cost, offsetM }
    }
  }
  for (const [i, { from, to, onLine }] of legs.entries()) {
    const line = measureLine(onLine ? sliceLine(onLine.line, onLine.start, onLine.end) : [from, to])
    if (!line) {
      consider(depart[i]!, distanceM(at, from))
      continue
    }
    const length = line.along.at(-1)!
    for (let j = 1; j < line.points.length; j++) {
      const { t, offsetM } = projectToSegment(at, line.points[j - 1]!, line.points[j]!)
      const along = line.along[j - 1]! + t * (line.along[j]! - line.along[j - 1]!)
      consider(depart[i]! + (along / length) * (arrive[i + 1]! - depart[i]!), offsetM)
    }
  }

  // TypeScript does not see that `consider` changes this.
  const match = best as (Match & { offsetM: number }) | null
  if (!match || match.offsetM > MAX_OFF_ROUTE_M || Math.abs(match.delaySeconds) > MAX_DELAY_S) return null
  // A bus waiting for its trip to begin is not early: it will leave on time.
  const isWaiting = match.elapsed + match.delaySeconds < 0
  // Adding 0 turns -0 into 0.
  return { day: match.day, elapsed: match.elapsed, delaySeconds: isWaiting ? 0 : Math.round(match.delaySeconds) + 0 }
}

/**
 * Turns a GPS report into a position with a next stop and a delay. Those are
 * null when the bus is not near its route. Live sources should call this once
 * for each report and keep the result, because it searches the whole route.
 */
export function positionFromGps(trip: PreparedTrip, fix: GpsFix): BusPosition {
  const match = matchToTrip(trip, fix)
  const scheduled = match && positionOnTrip(trip, match.day, match.elapsed, fix.time)
  return {
    tripId: trip.id,
    routeId: trip.routeId,
    lat: fix.lat,
    lon: fix.lon,
    // North when there is nothing to tell the direction.
    bearing: fix.bearing ?? scheduled?.bearing ?? 0,
    nextStop: scheduled?.nextStop ?? null,
    nextStopTime: scheduled && scheduled.nextStopTime + match.delaySeconds * 1000,
    delaySeconds: match?.delaySeconds ?? null,
    source: 'live',
    confidence: 'high',
    updatedAt: fix.time,
  }
}
