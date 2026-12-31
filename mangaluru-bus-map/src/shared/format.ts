/** The JSON files `npm run data` writes and the app reads. */

export type Confidence = 'high' | 'medium' | 'low'

/** Days as bits, Monday = 1 … Sunday = 64. */
export const DAY_NAMES = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export type DayName = (typeof DAY_NAMES)[number]
export const ALL_DAYS = 127

/** Reasons a trip is kept but trusted less. */
export const FLAGS = [
  'GAP_30_60',
  'OVER_4_HOURS',
  'STARTS_AFTER_21',
  'NO_SHAPE',
  'STOP_OFF_LINE',
  'STOP_FAR_OFF_LINE',
  'SHARED_TIMETABLE',
  'OUTSIDE_AREA',
  'NO_SERVICE_DAYS',
] as const
export type Flag = (typeof FLAGS)[number]

export const FLAG_TEXT: Record<Flag, string> = {
  GAP_30_60: 'has a gap of 30-60 minutes between two stops',
  OVER_4_HOURS: 'lasts over 4 hours',
  STARTS_AFTER_21: 'starts after 21:00',
  NO_SHAPE: 'has no usable route line',
  STOP_OFF_LINE: 'has a stop over 200 m from the route line',
  STOP_FAR_OFF_LINE: 'has a stop over 1 km from the route line',
  SHARED_TIMETABLE: 'uses the same departure pattern as many other routes, so it may be a placeholder',
  OUTSIDE_AREA: 'never comes within 30 km of Mangaluru',
  NO_SERVICE_DAYS: 'has no days of operation',
}

/** [id, name, lat, lon] */
export type StopRow = [string, string, number, number]

export interface RouteSummary {
  id: string
  shortName: string
  longName: string
  agency: string
  /** Path of the route file, relative to index.json. */
  file: string
  /** Indexes into `TimetableIndex.stops`, for "which routes serve this stop?". */
  stops: number[]
  trips: number
  /** Trips rated [high, medium, low]. */
  confidence: [number, number, number]
}

export interface TimetableIndex {
  schema: 1
  sample: boolean
  generatedAt: string
  feedVersion: string
  /** First and last service date in the feed, YYYYMMDD. */
  validFrom: string
  validTo: string
  stops: StopRow[]
  routes: RouteSummary[]
}

export interface PatternRow {
  direction: number
  /** Index into `RouteFile.shapes`, or -1 when there is no usable line. */
  shape: number
  /** Indexes into `TimetableIndex.stops`. */
  stops: number[]
  /** Seconds after the trip starts. */
  arrive: number[]
  depart: number[]
}

export interface TripRow {
  id: string
  headsign: string
  pattern: number
  /** Seconds after midnight of the service day. Can be 86400 or more. */
  start: number
  days: number
  confidence: Confidence
  flags: Flag[]
  /** Seconds that overrides.json added to the source times. Left out when there are none. */
  shift?: number
  /** The shift is for this trip alone, so it beats any shift for the route. */
  ownShift?: boolean
}

export interface RouteFile {
  schema: 1
  id: string
  /** Each line is packed by `encodeLine`. */
  shapes: number[][]
  patterns: PatternRow[]
  trips: TripRow[]
}

const SCALE = 1e5

/** Packs [lat, lon] points as integer differences (about 1 m precision). */
export function encodeLine(points: readonly (readonly [number, number])[]): number[] {
  const out: number[] = []
  let lat = 0
  let lon = 0
  for (const [pointLat, pointLon] of points) {
    const nextLat = Math.round(pointLat * SCALE)
    const nextLon = Math.round(pointLon * SCALE)
    out.push(nextLat - lat, nextLon - lon)
    lat = nextLat
    lon = nextLon
  }
  return out
}

export function decodeLine(packed: readonly number[]): [number, number][] {
  const points: [number, number][] = []
  let lat = 0
  let lon = 0
  for (let i = 0; i + 1 < packed.length; i += 2) {
    lat += packed[i]!
    lon += packed[i + 1]!
    points.push([lat / SCALE, lon / SCALE])
  }
  return points
}
