import { runsOn } from '../engine/positions.ts'
import { DAY_S, dayFromDate, kolkataTime, timestampOf } from '../engine/time.ts'
import { parseCsv, toCsv } from '../shared/csv.ts'
import type { PatternRow, RouteFile, TimetableIndex } from '../shared/format.ts'

/** Scheduled times this far from now can be chosen. */
export const CHOICE_WINDOW_MS = 90 * 60_000
/** Beyond this the nearest time may well be another bus, so the user has to choose. */
export const AUTO_WINDOW_MS = 30 * 60_000
export const MIN_OBSERVATIONS = 5
/** A smaller median error than this is not worth correcting. */
const MIN_CORRECTION_S = 60

/** The whole timetable, saved in the browser as one piece so that its parts always match. */
export interface Bundle {
  index: TimetableIndex
  files: RouteFile[]
}

/** One bus seen at one stop. Names are included so that it still reads well after a timetable update. */
export interface Observation {
  routeId: string
  direction: number
  routeName: string
  towards: string
  stopId: string
  stopName: string
  /** Position of the stop in the trip, from 0. A loop can visit a stop twice. */
  stopNumber: number
  tripId: string
  /** Milliseconds since 1970, as shown when it was saved. */
  scheduled: number
  /** Seconds of `scheduled` that came from overrides.json, not from the source. */
  correction: number
  /** Milliseconds since 1970, in whole seconds. */
  actual: number
}

/** The same bus at the same stop on the same day. A correction in between does not make it another bus. */
export const observationKey = (o: Pick<Observation, 'tripId' | 'stopNumber' | 'scheduled' | 'correction'>) =>
  `${o.tripId}|${o.stopNumber}|${o.scheduled - o.correction * 1000}`

// --- Choosing a bus ---

export interface Variant {
  routeId: string
  direction: number
  from: string
  towards: string
}

/** Directions to choose from under one route name. In this feed each direction usually has its own route ID. */
export function variantsOf(bundle: Bundle, routeName: string): Variant[] {
  const ids = new Set(bundle.index.routes.filter((route) => route.shortName === routeName).map((route) => route.id))
  return bundle.files
    .filter((file) => ids.has(file.id))
    .flatMap((file) =>
      [...new Set(file.patterns.map((pattern) => pattern.direction))].sort().map((direction) => {
        const trip = file.trips.find((row) => file.patterns[row.pattern]!.direction === direction)!
        const first = file.patterns[trip.pattern]!.stops[0]!
        return { routeId: file.id, direction, from: bundle.index.stops[first]![1], towards: trip.headsign }
      }),
    )
}

/** Every stop in this direction once, those of the longest trip first. */
export function stopsOf(bundle: Bundle, file: RouteFile, direction: number): { id: string; name: string }[] {
  const lists = file.patterns
    .filter((pattern) => pattern.direction === direction)
    .map((pattern) => pattern.stops)
    .sort((a, b) => b.length - a.length)
  return [...new Set(lists.flat())].map((i) => ({ id: bundle.index.stops[i]![0], name: bundle.index.stops[i]![1] }))
}

/** A trip leaves its first stop, and arrives at the others. */
const secondsAt = (pattern: PatternRow, stopNumber: number) =>
  stopNumber === 0 ? pattern.depart[0]! : pattern.arrive[stopNumber]!

export interface Call {
  tripId: string
  stopNumber: number
  scheduled: number
  correction: number
  isStart: boolean
}

/** Scheduled buses at a stop within 90 minutes of now, in order. */
export function callsAround(bundle: Bundle, file: RouteFile, direction: number, stopId: string, nowMs: number): Call[] {
  const { index } = bundle
  const firstDay = dayFromDate(index.validFrom)
  const lastDay = dayFromDate(index.validTo)
  const today = kolkataTime(nowMs).day
  const calls: Call[] = []
  for (const trip of file.trips) {
    const pattern = file.patterns[trip.pattern]!
    if (pattern.direction !== direction) continue
    for (const [stopNumber, stop] of pattern.stops.entries()) {
      if (index.stops[stop]![0] !== stopId) continue
      for (const day of [today - 1, today, today + 1]) {
        if (!runsOn({ days: trip.days, firstDay, lastDay }, day)) continue
        const scheduled = timestampOf(day, trip.start + secondsAt(pattern, stopNumber))
        if (Math.abs(scheduled - nowMs) > CHOICE_WINDOW_MS) continue
        calls.push({ tripId: trip.id, stopNumber, scheduled, correction: trip.shift ?? 0, isStart: stopNumber === 0 })
      }
    }
  }
  return calls.sort((a, b) => a.scheduled - b.scheduled)
}

/** The nearest bus not recorded yet, if it is near enough to assume it is the right one. */
export function likelyCall(calls: readonly Call[], recorded: ReadonlySet<string>, nowMs: number): Call | undefined {
  const away = (call: Call) => Math.abs(call.scheduled - nowMs)
  return calls
    .filter((call) => away(call) <= AUTO_WINDOW_MS && !recorded.has(observationKey(call)))
    .sort((a, b) => away(a) - away(b))[0]
}

// --- Results ---

export interface Compared {
  observation: Observation
  /** Seconds after midnight that the trip starts in the source timetable. overrides.json goes by this time. */
  sourceStart: number
  /** Seconds late, compared with the source timetable. */
  sourceError: number
  /** Seconds late, compared with the timetable as corrected now. */
  error: number
  ownShift: boolean
}

/** Compares with the timetable in use now. Null when the trip or its source time has changed since. */
export function compare(bundle: Bundle, files: ReadonlyMap<string, RouteFile>, observation: Observation): Compared | null {
  const file = files.get(observation.routeId)
  const trip = file?.trips.find((row) => row.id === observation.tripId)
  if (!file || !trip) return null
  const pattern = file.patterns[trip.pattern]!
  const stop = pattern.stops[observation.stopNumber]
  if (stop === undefined || bundle.index.stops[stop]![0] !== observation.stopId) return null
  if (pattern.direction !== observation.direction) return null

  const shift = trip.shift ?? 0
  const sourceStart = trip.start - shift
  const sourceScheduled = observation.scheduled - observation.correction * 1000
  const expected = sourceStart + secondsAt(pattern, observation.stopNumber)
  if ((kolkataTime(sourceScheduled).seconds - expected) % DAY_S !== 0) return null
  const sourceError = (observation.actual - sourceScheduled) / 1000
  return { observation, sourceStart, sourceError, error: sourceError - shift, ownShift: trip.ownShift ?? false }
}

export function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

/** An entry for `shiftTimes` in overrides.json. */
export interface Correction {
  routeId: string
  direction?: number
  fromTime: string
  toTime: string
  minutes: number
}

export interface HourResult {
  /** Names this group in the saved approvals. */
  key: string
  routeId: string
  direction: number
  /** Trips that start in this hour of the source timetable. 24 is after midnight. */
  hour: number
  count: number
  /** Number of different days with an observation. */
  days: number
  /** Seconds late, compared with the timetable as corrected now. */
  median: number
  earliest: number
  latest: number
  /** Null when there are fewer than 5 observations, or nothing worth correcting. */
  suggestion: Correction | null
}

export const hourText = (hour: number) => `${String(hour).padStart(2, '0')}:00`

/**
 * Results per route, direction and starting hour. The hour is when the trip
 * starts, not when it reaches the stop, because that is how overrides.json
 * chooses the trips to shift.
 */
export function resultsByHour(compared: readonly Compared[], files: ReadonlyMap<string, RouteFile>): HourResult[] {
  const groups = Map.groupBy(compared, ({ observation, sourceStart }) =>
    JSON.stringify([observation.routeId, observation.direction, Math.floor(sourceStart / 3600)]),
  )
  return [...groups]
    .map(([key, items]): HourResult => {
      const [routeId, direction, hour] = JSON.parse(key) as [string, number, number]
      const errors = items.map((item) => item.error)
      const result: HourResult = {
        key,
        routeId,
        direction,
        hour,
        count: items.length,
        days: new Set(items.map((item) => kolkataTime(item.observation.scheduled).day)).size,
        median: median(errors),
        earliest: Math.min(...errors),
        latest: Math.max(...errors),
        suggestion: null,
      }
      // A shift for the route cannot move a trip that has its own.
      const usable = items.filter((item) => !item.ownShift)
      if (usable.length < MIN_OBSERVATIONS) return result
      if (Math.abs(median(usable.map((item) => item.error))) < MIN_CORRECTION_S) return result
      const twoWay = new Set(files.get(routeId)!.patterns.map((pattern) => pattern.direction)).size > 1
      result.suggestion = {
        routeId,
        ...(twoWay && { direction }),
        fromTime: hourText(hour),
        toTime: hourText(hour + 1),
        // Counted from the source times, so it replaces an earlier correction rather than adding to it.
        minutes: Math.round(median(usable.map((item) => item.sourceError)) / 60),
      }
      return result
    })
    .sort((a, b) => a.hour - b.hour)
}

/** "on time", "4 min late" or "2 min early". */
export function errorText(seconds: number): string {
  const minutes = Math.round(Math.abs(seconds) / 60)
  return minutes === 0 ? 'on time' : `${minutes} min ${seconds > 0 ? 'late' : 'early'}`
}

// --- CSV ---

const COLUMNS = [
  'route_id', 'direction', 'route_name', 'towards', 'stop_id', 'stop_number', 'stop_name', 'trip_id',
  'scheduled_time', 'actual_time', 'difference_minutes', 'correction_minutes',
] as const

const isoTime = (ms: number) => `${new Date(ms + 5.5 * 3_600_000).toISOString().slice(0, 19)}+05:30`

export function observationsToCsv(observations: readonly Observation[]): string {
  const rows = observations.map((o) => [
    o.routeId, o.direction, o.routeName, o.towards, o.stopId, o.stopNumber + 1, o.stopName, o.tripId,
    isoTime(o.scheduled), isoTime(o.actual), Math.round((o.actual - o.scheduled) / 6000) / 10, o.correction / 60,
  ])
  // The mark at the start makes Excel read names in other scripts correctly.
  return `\uFEFF${toCsv([COLUMNS, ...rows])}`
}

/** Reads an exported file. The difference is worked out again from the two times. */
export function observationsFromCsv(text: string): { observations: Observation[]; problems: string[] } {
  const rows = parseCsv(text)
  if (rows.length === 0) throw new Error('This file has no observations.')
  const missing = COLUMNS.filter((column) => column !== 'difference_minutes' && !(column in rows[0]!))
  if (missing.length > 0) throw new Error(`This is not a file of observations. Missing columns: ${missing.join(', ')}.`)

  const observations: Observation[] = []
  const problems: string[] = []
  for (const [i, row] of rows.entries()) {
    const time = (column: string) =>
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+05:30$/.test(row[column]!) ? Date.parse(row[column]!) : NaN
    const number = (column: string) => (row[column] === '' ? NaN : Number(row[column]))
    const observation: Observation = {
      routeId: row.route_id!,
      direction: number('direction'),
      routeName: row.route_name!,
      towards: row.towards!,
      stopId: row.stop_id!,
      stopName: row.stop_name!,
      stopNumber: number('stop_number') - 1,
      tripId: row.trip_id!,
      scheduled: time('scheduled_time'),
      correction: Math.round(number('correction_minutes') * 60),
      actual: time('actual_time'),
    }
    const bad = [
      ...(['route_id', 'stop_id', 'trip_id'] as const).filter((column) => row[column] === ''),
      ...(Number.isNaN(observation.scheduled) ? ['scheduled_time'] : []),
      ...(Number.isNaN(observation.actual) ? ['actual_time'] : []),
      ...(observation.direction === 0 || observation.direction === 1 ? [] : ['direction']),
      ...(Number.isInteger(observation.stopNumber) && observation.stopNumber >= 0 ? [] : ['stop_number']),
      ...(Number.isFinite(observation.correction) ? [] : ['correction_minutes']),
    ]
    if (bad.length > 0) problems.push(`Row ${i + 2}: cannot read ${bad.join(', ')}`)
    else observations.push(observation)
  }
  return { observations, problems }
}

/** Adds observations of buses that are not in the list yet. What is already there stays as it is. */
export function mergeObservations(
  existing: readonly Observation[],
  incoming: readonly Observation[],
): { observations: Observation[]; added: number } {
  const merged = new Map(existing.map((o) => [observationKey(o), o]))
  for (const o of incoming) if (!merged.has(observationKey(o))) merged.set(observationKey(o), o)
  return {
    observations: [...merged.values()].sort((a, b) => a.actual - b.actual),
    added: merged.size - existing.length,
  }
}
