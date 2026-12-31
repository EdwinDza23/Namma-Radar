import { DAY_NAMES, type DayName } from '../../src/features/mangaluru-timetable/format.ts'
import { formatTime, parseTime, type Feed, type Trip } from './gtfs.ts'

type Target = { tripId: string; routeId?: undefined } | { routeId: string; tripId?: undefined }
export interface Overrides {
  disableTrips: (Target & { reason: string })[]
  shiftTimes: (Target & { direction?: number; minutes: number; from: number; to: number; reason: string })[]
  routeDays: { routeId: string; days: number; reason: string }[]
}
export const NO_OVERRIDES: Overrides = { disableTrips: [], shiftTimes: [], routeDays: [] }

export function parseOverrides(json: string): Overrides {
  const fail = (where: string, problem: string): never => {
    throw new Error(`mangaluru-timetable-overrides.json: ${where} ${problem}`)
  }
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch (error) {
    return fail('file', `is not valid JSON (${(error as Error).message})`)
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return fail('file', 'must be an object')
  }
  const known = ['disableTrips', 'shiftTimes', 'routeDays']
  for (const key of Object.keys(data)) {
    if (!known.includes(key)) fail(`"${key}"`, `is not one of ${known.join(', ')}`)
  }

  const list = (key: string, fields: string[]): [Record<string, unknown>, string][] => {
    const value = (data as Record<string, unknown>)[key] ?? []
    if (!Array.isArray(value)) return fail(key, 'must be a list')
    return value.map((item: unknown, i) => {
      const where = `${key}[${i}]`
      if (typeof item !== 'object' || item === null) return fail(where, 'must be an object')
      for (const field of Object.keys(item)) {
        if (!fields.includes(field)) fail(where, `has an unknown field "${field}"`)
      }
      return [item as Record<string, unknown>, where]
    })
  }
  const reason = (item: Record<string, unknown>) =>
    typeof item.reason === 'string' ? item.reason : 'no reason given'
  const target = (item: Record<string, unknown>, where: string): Target => {
    const { tripId, routeId } = item
    if (typeof tripId === 'string' && routeId === undefined) return { tripId }
    if (typeof routeId === 'string' && tripId === undefined) return { routeId }
    return fail(where, 'needs either a tripId or a routeId')
  }
  const time = (value: unknown, fallback: number, where: string): number => {
    if (value === undefined) return fallback
    const seconds = typeof value === 'string' ? parseTime(`${value}:00`) : NaN
    return Number.isNaN(seconds) ? fail(where, 'needs times written like "07:30"') : seconds
  }

  return {
    disableTrips: list('disableTrips', ['tripId', 'routeId', 'reason']).map(([item, where]) => ({
      ...target(item, where),
      reason: reason(item),
    })),
    shiftTimes: list('shiftTimes', [
      'tripId',
      'routeId',
      'direction',
      'fromTime',
      'toTime',
      'minutes',
      'reason',
    ]).map(([item, where]) => {
      const { minutes, direction } = item
      if (typeof minutes !== 'number' || !Number.isFinite(minutes)) {
        return fail(where, 'needs a number of minutes')
      }
      if (direction !== undefined && (item.routeId === undefined || (direction !== 0 && direction !== 1))) {
        return fail(where, 'can only have a direction of 0 or 1, together with a routeId')
      }
      const from = time(item.fromTime, 0, where)
      const to = time(item.toTime, Infinity, where)
      if (from >= to) fail(where, 'needs fromTime earlier than toTime')
      return {
        ...target(item, where),
        ...(direction !== undefined && { direction }),
        minutes,
        from,
        to,
        reason: reason(item),
      }
    }),
    routeDays: list('routeDays', ['routeId', 'days', 'reason']).map(([item, where]) => {
      if (typeof item.routeId !== 'string') return fail(where, 'needs a routeId')
      if (!Array.isArray(item.days)) return fail(where, 'needs a list of days')
      const days = item.days.reduce<number>((bits, day) => {
        const i = DAY_NAMES.indexOf(day as DayName)
        return i < 0 ? fail(where, `has an unknown day "${day}"; use ${DAY_NAMES.join(', ')}`) : bits | (1 << i)
      }, 0)
      return { routeId: item.routeId, days, reason: reason(item) }
    }),
  }
}

export interface OverrideResult {
  trips: Trip[]
  disabled: { trip: Trip; reason: string }[]
  shifted: number
  daysChanged: number
  warnings: string[]
}

export function applyOverrides(feed: Feed, overrides: Overrides): OverrideResult {
  const warnings: string[] = []
  const tripIds = new Set(feed.trips.map((trip) => trip.id))
  for (const [key, items] of Object.entries(overrides) as [string, Partial<Target>[]][]) {
    for (const { tripId, routeId } of items) {
      if (tripId !== undefined && !tripIds.has(tripId)) {
        warnings.push(`${key}: trip "${tripId}" is not in the feed.`)
      }
      if (routeId !== undefined && !feed.routes.has(routeId)) {
        warnings.push(`${key}: route "${routeId}" is not in the feed.`)
      }
    }
  }

  const result: OverrideResult = { trips: [], disabled: [], shifted: 0, daysChanged: 0, warnings }
  for (const original of feed.trips) {
    const matches = (item: Target) =>
      item.tripId !== undefined ? item.tripId === original.id : item.routeId === original.routeId
    const disable = overrides.disableTrips.find(matches)
    if (disable) {
      result.disabled.push({ trip: original, reason: disable.reason })
      continue
    }

    let trip = original
    const start = trip.stopTimes[0]?.depart ?? NaN
    const shifts = overrides.shiftTimes.filter(
      (item) =>
        matches(item) &&
        (item.direction ?? trip.direction) === trip.direction &&
        start >= item.from &&
        start < item.to,
    )
    const shift = shifts.findLast((item) => item.tripId !== undefined) ?? shifts.at(-1)
    if (shift) {
      const seconds = Math.round(shift.minutes * 60)
      if (start + seconds < 0) {
        warnings.push(`shiftTimes: ${trip.id} would start before 00:00 (from ${formatTime(start)}); not shifted.`)
      } else {
        trip = {
          ...trip,
          stopTimes: trip.stopTimes.map((s) => ({
            ...s,
            arrive: s.arrive + seconds,
            depart: s.depart + seconds,
          })),
          shift: seconds,
          ownShift: shift.tripId !== undefined || undefined,
        }
        result.shifted++
      }
    }
    const routeDays = overrides.routeDays.findLast((item) => item.routeId === original.routeId)
    if (routeDays) {
      trip = { ...trip, days: routeDays.days }
      result.daysChanged++
    }
    result.trips.push(trip)
  }
  return result
}
