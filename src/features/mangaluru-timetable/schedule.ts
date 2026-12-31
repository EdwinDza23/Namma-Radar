import type { Confidence } from './format.ts'
import { runsOn, type PreparedTrip } from './positions.ts'
import { DAY_S, kolkataTime, timestampOf } from './time.ts'

export interface ScheduledTime {
  trip: PreparedTrip
  time: number
  confidence: Confidence
}

export interface Arrival extends ScheduledTime {
  isStart: boolean
}

const byTime = (a: ScheduledTime, b: ScheduledTime) => a.time - b.time

export function nextDepartures(
  trips: readonly PreparedTrip[],
  nowMs: number,
  limit = 6,
  options?: { ignoreDateRange?: boolean },
): ScheduledTime[] {
  const ignoreDateRange = options?.ignoreDateRange ?? false
  const today = kolkataTime(nowMs).day
  const result: ScheduledTime[] = []
  for (const trip of trips) {
    for (const day of [today - 1, today, today + 1]) {
      if (!runsOn(trip, day, ignoreDateRange) || (day < today && trip.start < DAY_S)) continue
      const time = timestampOf(day, trip.start)
      if (time >= nowMs) result.push({ trip, time, confidence: trip.confidence })
    }
  }
  return result.sort(byTime).slice(0, limit)
}

export function nextArrivals(
  trips: readonly PreparedTrip[],
  stopIds: ReadonlySet<string>,
  nowMs: number,
  limit = 10,
  options?: { ignoreDateRange?: boolean },
): Arrival[] {
  const ignoreDateRange = options?.ignoreDateRange ?? false
  const today = kolkataTime(nowMs).day
  const result: Arrival[] = []
  for (const trip of trips) {
    const { stops, arrive } = trip.path
    for (const day of [today - 1, today, today + 1]) {
      if (!runsOn(trip, day, ignoreDateRange)) continue
      for (let i = 0; i < stops.length; i++) {
        const stop = stops[i]!
        if (!stopIds.has(stop.id) || (i > 0 && stopIds.has(stops[i - 1]!.id))) continue
        const time = timestampOf(day, trip.start + arrive[i]!)
        if (time >= nowMs) {
          result.push({ trip, time, confidence: trip.confidence, isStart: i === 0 })
        }
      }
    }
  }
  return result.sort(byTime).slice(0, limit)
}
