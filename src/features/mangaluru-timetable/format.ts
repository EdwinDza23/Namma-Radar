/** Shared compact JSON format written by `scripts/build_mangaluru_timetable.ts`. */

export type Confidence = 'high' | 'medium' | 'low'

/** Days as bits, Monday = 1 … Sunday = 64. */
export const DAY_NAMES = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export type DayName = (typeof DAY_NAMES)[number]
export const ALL_DAYS = 127

/** Reasons a trip is kept in the timetable estimate but rated lower confidence. */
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
  GAP_30_60: 'Has a gap of 30–60 minutes between two stops',
  OVER_4_HOURS: 'Lasts over 4 hours',
  STARTS_AFTER_21: 'Starts after 21:00 IST',
  NO_SHAPE: 'Has no usable road-snapped route line',
  STOP_OFF_LINE: 'Has a stop over 200 m from the route line',
  STOP_FAR_OFF_LINE: 'Has a stop over 1 km from the route line',
  SHARED_TIMETABLE: 'Shares its departure pattern with several routes (may be a placeholder)',
  OUTSIDE_AREA: 'Never comes within 30 km of Mangaluru',
  NO_SERVICE_DAYS: 'Has no operating days listed',
}

/** [id, name, lat, lon] */
export type StopRow = [string, string, number, number]

export interface RouteSummary {
  id: string
  shortName: string
  longName: string
  agency: string
  /** Path of the route JSON file, relative to index.json. */
  file: string
  /** Indexes into `TimetableIndex.stops`. */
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
  /** Index into `RouteFile.shapes`, or -1 when no usable line exists. */
  shape: number
  /** Indexes into `TimetableIndex.stops`. */
  stops: number[]
  /** Seconds after trip departure. */
  arrive: number[]
  depart: number[]
}

export interface TripRow {
  id: string
  headsign: string
  pattern: number
  /** Seconds after midnight of the service day. Can be >= 86400. */
  start: number
  days: number
  confidence: Confidence
  flags: Flag[]
  shift?: number
  ownShift?: boolean
}

export interface RouteFile {
  schema: 1
  id: string
  /** Each shape is delta-encoded by `encodeLine`. */
  shapes: number[][]
  patterns: PatternRow[]
  trips: TripRow[]
}

const SCALE = 1e5

/** Packs [lat, lon] points as integer differences (~1 m precision). */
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
