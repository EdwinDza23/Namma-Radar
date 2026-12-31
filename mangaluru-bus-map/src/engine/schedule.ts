import type { Confidence } from '../shared/format.ts'
import { runsOn, type PreparedTrip } from './positions.ts'
import { DAY_S, kolkataTime, timestampOf } from './time.ts'

export interface ScheduledTime {
  trip: PreparedTrip
  /** Milliseconds since 1970. */
  time: number
  confidence: Confidence
}

const byTime = (a: ScheduledTime, b: ScheduledTime) => a.time - b.time

/**
 * Departures of today's service, including those after midnight tonight, and
 * those left over from yesterday's service that leave after midnight.
 */
export function departuresToday(trips: readonly PreparedTrip[], nowMs: number): ScheduledTime[] {
  const today = kolkataTime(nowMs).day
  const result: ScheduledTime[] = []
  for (const trip of trips) {
    for (const day of [today - 1, today]) {
      if (!runsOn(trip, day) || (day < today && trip.start < DAY_S)) continue
      result.push({ trip, time: timestampOf(day, trip.start), confidence: trip.confidence })
    }
  }
  return result.sort(byTime)
}

export interface Arrival extends ScheduledTime {
  /** The trip starts here, so this is when it leaves. */
  isStart: boolean
}

/** The next buses at any of these stops, up to the end of tomorrow's service. */
export function nextArrivals(
  trips: readonly PreparedTrip[],
  stopIds: ReadonlySet<string>,
  nowMs: number,
  limit = 10,
): Arrival[] {
  const today = kolkataTime(nowMs).day
  const result: Arrival[] = []
  for (const trip of trips) {
    const { stops, arrive } = trip.path
    for (const day of [today - 1, today, today + 1]) {
      if (!runsOn(trip, day)) continue
      // A loop can pass the same stop twice, but a pair of stops side by side counts once.
      for (const [i, stop] of stops.entries()) {
        if (!stopIds.has(stop.id) || (i > 0 && stopIds.has(stops[i - 1]!.id))) continue
        const time = timestampOf(day, trip.start + arrive[i]!)
        if (time >= nowMs) result.push({ trip, time, confidence: trip.confidence, isStart: i === 0 })
      }
    }
  }
  return result.sort(byTime).slice(0, limit)
}
