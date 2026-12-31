import { ALL_DAYS, DAY_NAMES } from '../../src/shared/format.ts'
import type { LatLon } from '../../src/shared/geo.ts'
import { parseCsv } from '../../src/shared/csv.ts'

export const REQUIRED_COLUMNS = {
  'agency.txt': ['agency_id', 'agency_name'],
  'calendar.txt': ['service_id', ...['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']],
  'feed_info.txt': ['feed_version'],
  'routes.txt': ['route_id', 'agency_id', 'route_short_name', 'route_long_name'],
  'shapes.txt': ['shape_id', 'shape_pt_lat', 'shape_pt_lon', 'shape_pt_sequence'],
  'stop_times.txt': ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence'],
  'stops.txt': ['stop_id', 'stop_name', 'stop_lat', 'stop_lon'],
  'trips.txt': ['route_id', 'service_id', 'trip_id', 'trip_headsign', 'direction_id', 'shape_id'],
} as const
export type GtfsFileName = keyof typeof REQUIRED_COLUMNS
export type GtfsText = Record<GtfsFileName, string>

export interface Stop {
  id: string
  name: string
  /** Null when the feed has no valid coordinates. */
  at: LatLon | null
}
export interface Route {
  id: string
  shortName: string
  longName: string
  agency: string
}
export interface StopTime {
  stopId: string
  /** Seconds after midnight of the service day; NaN when unreadable. */
  arrive: number
  depart: number
}
export interface Trip {
  id: string
  routeId: string
  headsign: string
  direction: number
  shapeId: string
  days: number
  stopTimes: StopTime[]
  /** Set by overrides.json: seconds already added to every time, and whether the entry named this trip. */
  shift?: number
  ownShift?: boolean
}
export interface Feed {
  version: string
  validFrom: string
  validTo: string
  stops: Map<string, Stop>
  routes: Map<string, Route>
  shapes: Map<string, LatLon[]>
  trips: Trip[]
  stopTimeRows: number
  warnings: string[]
}

/** "25:10:00" -> 90600. GTFS hours can pass 24. Returns NaN when unreadable. */
export function parseTime(text: string): number {
  const match = /^(\d{1,3}):([0-5]\d):([0-5]\d)$/.exec(text)
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : NaN
}

export function formatTime(seconds: number): string {
  const part = (value: number) => String(value).padStart(2, '0')
  return `${part(Math.floor(seconds / 3600))}:${part(Math.floor(seconds / 60) % 60)}:${part(Math.round(seconds) % 60)}`
}

function parsePosition(lat: string | undefined, lon: string | undefined): LatLon | null {
  if (!lat || !lon) return null
  const point: LatLon = [Number(lat), Number(lon)]
  const valid = Math.abs(point[0]) <= 90 && Math.abs(point[1]) <= 180 && !(point[0] === 0 && point[1] === 0)
  return valid ? point : null
}

export function parseFeed(files: GtfsText): Feed {
  const warnings: string[] = []
  const table = (name: GtfsFileName) => {
    const rows = parseCsv(files[name])
    const missing = REQUIRED_COLUMNS[name].filter((column) => rows[0] && !(column in rows[0]))
    if (rows.length === 0) throw new Error(`${name} is empty. The feed cannot be used.`)
    if (missing.length > 0) throw new Error(`${name} is missing columns: ${missing.join(', ')}`)
    return rows
  }
  const byId = <T extends { id: string }>(name: string, items: T[]) => {
    const map = new Map(items.map((item) => [item.id, item]))
    if (map.size < items.length) warnings.push(`${name} has ${items.length - map.size} repeated IDs; the last was used.`)
    return map
  }

  const agencies = new Map(table('agency.txt').map((row) => [row.agency_id!, row.agency_name!]))
  const calendar = table('calendar.txt')
  const weekdays = REQUIRED_COLUMNS['calendar.txt'].slice(1)
  const services = new Map(
    calendar.map((row) => [
      row.service_id!,
      weekdays.reduce((bits, day, i) => (row[day] === '1' ? bits | (1 << i) : bits), 0),
    ]),
  )
  const stops = byId(
    'stops.txt',
    table('stops.txt').map((row) => ({
      id: row.stop_id!,
      name: row.stop_name!,
      at: parsePosition(row.stop_lat, row.stop_lon),
    })),
  )
  const routes = byId(
    'routes.txt',
    table('routes.txt').map((row) => ({
      id: row.route_id!,
      shortName: row.route_short_name!,
      longName: row.route_long_name!,
      agency: agencies.get(row.agency_id!) ?? row.agency_id!,
    })),
  )

  const shapeRows = new Map<string, { sequence: number; at: LatLon }[]>()
  let badShapePoints = 0
  for (const row of table('shapes.txt')) {
    const at = parsePosition(row.shape_pt_lat, row.shape_pt_lon)
    if (!at) {
      badShapePoints++
      continue
    }
    const points = shapeRows.get(row.shape_id!) ?? []
    points.push({ sequence: Number(row.shape_pt_sequence), at })
    shapeRows.set(row.shape_id!, points)
  }
  if (badShapePoints > 0) warnings.push(`shapes.txt has ${badShapePoints} points without valid coordinates; skipped.`)
  const shapes = new Map(
    [...shapeRows].map(([id, points]) => [id, points.sort((a, b) => a.sequence - b.sequence).map((p) => p.at)]),
  )

  const timesByTrip = new Map<string, (StopTime & { sequence: number })[]>()
  const stopTimeRows = table('stop_times.txt')
  for (const row of stopTimeRows) {
    const arrive = parseTime(row.arrival_time!)
    const depart = parseTime(row.departure_time!)
    const list = timesByTrip.get(row.trip_id!) ?? []
    list.push({ sequence: Number(row.stop_sequence), stopId: row.stop_id!, arrive, depart })
    timesByTrip.set(row.trip_id!, list)
  }

  const trips = [
    ...byId(
      'trips.txt',
      table('trips.txt').map((row) => {
        const days = services.get(row.service_id!)
        if (days === undefined) warnings.push(`Trip ${row.trip_id} uses unknown service "${row.service_id}".`)
        return {
          id: row.trip_id!,
          routeId: row.route_id!,
          headsign: row.trip_headsign!,
          direction: Number(row.direction_id || 0),
          shapeId: row.shape_id!,
          days: days ?? 0,
          stopTimes: (timesByTrip.get(row.trip_id!) ?? [])
            .sort((a, b) => a.sequence - b.sequence)
            .map(({ stopId, arrive, depart }) => ({ stopId, arrive, depart })),
        }
      }),
    ).values(),
  ]
  const knownTrips = new Set(trips.map((trip) => trip.id))
  const orphans = [...timesByTrip.keys()].filter((id) => !knownTrips.has(id)).length
  if (orphans > 0) warnings.push(`stop_times.txt has times for ${orphans} trips that are not in trips.txt; ignored.`)

  return {
    version: table('feed_info.txt')[0]!.feed_version!,
    validFrom: calendar.map((row) => row.start_date ?? '').filter(Boolean).sort()[0] ?? '',
    validTo: calendar.map((row) => row.end_date ?? '').filter(Boolean).sort().at(-1) ?? '',
    stops,
    routes,
    shapes,
    trips,
    stopTimeRows: stopTimeRows.length,
    warnings,
  }
}

export function daysText(days: number): string {
  if (days === ALL_DAYS) return 'every day'
  return DAY_NAMES.filter((_, i) => days & (1 << i)).join(', ') || 'never'
}
