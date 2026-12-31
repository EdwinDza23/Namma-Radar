import { positionAt, positionsAt, type BusPosition, type PreparedTrip } from './positions.ts'

/** GPS newer than this is shown as it is. */
export const LIVE_MS = 60_000
/** GPS up to this old still tells how late the bus is. */
export const RECENT_MS = 10 * 60_000

/**
 * Where bus positions come from. The app only knows this interface, so a new
 * source needs no changes to the map or the panels.
 */
export interface PositionSource {
  /**
   * The buses to show for these trips. This is called many times a second, so
   * it must answer from what it already has: never wait here, and never throw.
   */
  positions(trips: readonly PreparedTrip[], nowMs: number): BusPosition[]
}

export class TimetableSource implements PositionSource {
  positions(trips: readonly PreparedTrip[], nowMs: number): BusPosition[] {
    return positionsAt(trips, nowMs)
  }
}

/**
 * Uses live positions while they are fresh, and the timetable otherwise.
 * `live` gives the last known GPS position of each bus, made with
 * `positionFromGps`, however old it is. The age is judged here.
 */
export class MergedSource implements PositionSource {
  private readonly live: PositionSource

  constructor(live: PositionSource) {
    this.live = live
  }

  positions(trips: readonly PreparedTrip[], nowMs: number): BusPosition[] {
    const newest = new Map<string, BusPosition>()
    for (const report of this.live.positions(trips, nowMs)) {
      // A time more than a minute ahead is a wrong clock, so its age means nothing.
      if (report.updatedAt - nowMs >= LIVE_MS) continue
      if (report.updatedAt > (newest.get(report.tripId)?.updatedAt ?? -Infinity)) newest.set(report.tripId, report)
    }
    return trips.map((trip) => merge(trip, newest.get(trip.id), nowMs)).filter((position) => position !== null)
  }
}

function merge(trip: PreparedTrip, report: BusPosition | undefined, nowMs: number): BusPosition | null {
  const ageMs = report ? nowMs - report.updatedAt : Infinity
  if (report && ageMs < LIVE_MS) return { ...report, source: 'live' }
  const delaySeconds = report?.delaySeconds ?? null
  if (ageMs > RECENT_MS || delaySeconds === null) return positionAt(trip, nowMs)
  // A bus 5 minutes late is where the timetable put it 5 minutes ago.
  // No position means that the bus has finished, even if the timetable alone would still show it.
  const estimate = positionAt(trip, nowMs - delaySeconds * 1000)
  return (
    estimate && {
      ...estimate,
      nextStopTime: estimate.nextStopTime + delaySeconds * 1000,
      delaySeconds,
      source: 'recent',
      updatedAt: nowMs,
    }
  )
}
