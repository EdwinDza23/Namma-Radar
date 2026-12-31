import { makeCompositeKey } from '../../core/models/index.ts'
import {
  normalizeMangaluruRouteNumber,
  resolveMangaluruOperatorId,
} from '../../cities/mangaluru/proxy-contract.ts'
import type { Route, Stop, Vehicle } from '../../types.ts'
import type { Confidence, Flag, RouteFile, RouteSummary, TimetableIndex } from './format.ts'
import { distanceM } from './geo.ts'
import {
  positionAt,
  prepareRoute,
  type PreparedTrip,
  type ScheduledPosition,
} from './positions.ts'
import { nextArrivals, nextDepartures } from './schedule.ts'
import { dayFromDate, kolkataTime, timestampOf } from './time.ts'

export const MANGALURU_TIMETABLE_INDEX_URL = '/data/cities/mangaluru/timetable/index.json'
export const MANGALURU_TIMETABLE_PROVIDER_ID = 'mangaluru-local-timetable-estimator'
export const MANGALURU_TIMETABLE_ATTRIBUTION =
  'Timetable estimate (local GTFS — not live GPS)'

const ROUTE_LOAD_CONCURRENCY = 8
const EXTRA_ROUTE_PREFIX = 'mlr-tt:'
const STOP_MATCH_MAX_METERS = 180

export interface MangaluruEstimatedStopState {
  stop: Stop
  index: number
  state: 'completed' | 'next' | 'upcoming'
  scheduledArrivalMs: number
  scheduledDepartureMs: number
  distanceFromBusMeters?: number
}

export interface MangaluruEstimatedTripDetails {
  tripId: string
  routeId: string
  timetableRouteId: string
  headsign: string
  agency: string
  confidence: Confidence
  flags: Flag[]
  geometrySource: 'route_shape' | 'stop_sequence'
  delaySeconds: null
  routeLine: [number, number][]
  originStop: Stop
  destinationStop: Stop
  nextStop: Stop
  nextStopIndex: number
  nextStopTime: number
  distanceTraveledMeters: number
  totalDistanceMeters: number
  progressPercent: number
  speedKmh: number
  bearing: number
  calendarExpired: boolean
  validFrom: string
  validTo: string
  stopStates: MangaluruEstimatedStopState[]
}

export interface MangaluruTimetableDeparture {
  tripId: string
  headsign: string
  timeMs: number
  confidence: Confidence
}

export interface MangaluruTimetableStopArrival {
  routeId: string
  routeNumber: string
  headsign: string
  timeMs: number
  isStart: boolean
  confidence: Confidence
}

interface TimetableRouteMeta {
  summary: RouteSummary
  mappedRouteId: string
  operatorId: string
  routeNumber: string
  routeName: string
}

export interface MangaluruTimetableRuntime {
  readonly index: TimetableIndex
  readonly trips: readonly PreparedTrip[]
  readonly extraRoutes: readonly Route[]
  readonly routeIdMap: ReadonlyMap<string, string>
  readonly isCalendarExpiredAt: (nowMs: number) => boolean
  readonly sampleVehiclesAt: (nowMs: number) => Vehicle[]
  readonly getTripDetails: (
    vehicleKey: string,
    nowMs: number,
  ) => MangaluruEstimatedTripDetails | undefined
  readonly getRouteTripCount: (routeId: string) => number
  readonly getNextDeparturesForRoute: (
    routeId: string,
    nowMs: number,
    limit?: number,
  ) => MangaluruTimetableDeparture[]
  readonly getNextArrivalsForStop: (
    stop: Stop,
    nowMs: number,
    limit?: number,
  ) => MangaluruTimetableStopArrival[]
  readonly getScheduledTripLine: (vehicleKey: string) => [number, number][] | undefined
  readonly getSummaryStats: () => {
    routeCount: number
    matchedRouteCount: number
    extraRouteCount: number
    stopCount: number
    tripCount: number
    confidence: [number, number, number]
    validFrom: string
    validTo: string
  }
}

export interface LoadMangaluruTimetableOptions {
  staticRoutes: readonly Route[]
  indexUrl?: string
  fetchImpl?: typeof fetch
  signal?: AbortSignal
  cityEpoch?: number
  getCurrentEpoch?: () => number
  onProgress?: (loaded: number, total: number) => void
}

export function isMangaluruTimetableVehicleKey(key: string): boolean {
  return key.startsWith('mangaluru:') && key.includes(':tt:')
}

export function formatIsoDateCompact(yyyymmdd: string): string {
  if (!/^\d{8}$/.test(yyyymmdd)) return yyyymmdd
  return `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

function makeAbortError(): Error {
  const err = new Error('Mangaluru timetable load aborted')
  err.name = 'AbortError'
  return err
}

function isJsonResponse(response: Response): boolean {
  const contentType = response.headers.get('content-type') ?? ''
  // Guard against dev/preview SPA fallback returning index.html with HTTP 200.
  if (contentType && /text\/html/i.test(contentType)) return false
  return true
}

function buildRouteColor(agency: string, shortName: string): string {
  if (/ksrtc/i.test(agency) || /ksrtc/i.test(shortName)) return 'b91c1c'
  if (/express|\bexp\b/i.test(shortName)) return '1d4ed8'
  return '0f766e'
}

function resolveMappedRouteId(
  summary: RouteSummary,
  staticByNumber: ReadonlyMap<string, Route>,
  staticById: ReadonlyMap<string, Route>,
): { mappedRouteId: string; matched: boolean } {
  const exactId = staticById.get(summary.id)
  if (exactId) return { mappedRouteId: exactId.id, matched: true }
  const normalized = normalizeMangaluruRouteNumber(summary.shortName)
  if (normalized) {
    const byNumber = staticByNumber.get(normalized)
    if (byNumber) return { mappedRouteId: byNumber.id, matched: true }
  }
  return { mappedRouteId: `${EXTRA_ROUTE_PREFIX}${summary.id}`, matched: false }
}

function toVehicle(
  trip: PreparedTrip,
  pos: ScheduledPosition,
  meta: TimetableRouteMeta,
  nowMs: number,
): Vehicle {
  const vehicleKey = makeCompositeKey('mangaluru', meta.operatorId, `tt:${trip.id}`)
  return {
    id: `tt:${trip.id}`,
    vehicleKey,
    operatorId: meta.operatorId,
    providerId: MANGALURU_TIMETABLE_PROVIDER_ID,
    routeId: meta.mappedRouteId,
    tripId: trip.id,
    label: `${meta.routeNumber} (est.)`,
    lat: pos.lat,
    lon: pos.lon,
    bearing: pos.bearing,
    speed: pos.speedMps,
    timestamp: Math.floor(nowMs / 1000),
    currentStopSequence: pos.nextStopIndex,
    currentStopId: pos.nextStop.id,
    vehicleStatus: pos.speedMps <= 0.1 ? 'STOPPED_AT' : 'IN_TRANSIT_TO',
    trackingState: 'ESTIMATED',
    sourceAttribution: MANGALURU_TIMETABLE_ATTRIBUTION,
    isLiveSource: false,
  }
}

export function buildMangaluruTimetableRuntime(
  index: TimetableIndex,
  routeFiles: readonly RouteFile[],
  staticRoutes: readonly Route[],
): MangaluruTimetableRuntime {
  const staticById = new Map(staticRoutes.map((route) => [route.id, route]))
  const staticByNumber = new Map<string, Route>()
  for (const route of staticRoutes) {
    const normalized = normalizeMangaluruRouteNumber(route.number)
    if (normalized && !staticByNumber.has(normalized)) {
      staticByNumber.set(normalized, route)
    }
  }

  const routeIdMap = new Map<string, string>()
  const metaByTtRouteId = new Map<string, TimetableRouteMeta>()
  const tripsByMappedRouteId = new Map<string, PreparedTrip[]>()
  const allTrips: PreparedTrip[] = []
  const tripByVehicleKey = new Map<string, { trip: PreparedTrip; meta: TimetableRouteMeta }>()
  const extraRoutes: Route[] = []
  let matchedRouteCount = 0
  const confidenceTotals: [number, number, number] = [0, 0, 0]

  const fileByRouteId = new Map(routeFiles.map((file) => [file.id, file]))

  for (let i = 0; i < index.routes.length; i++) {
    const summary = index.routes[i]!
    const file = fileByRouteId.get(summary.id)
    if (!file) continue

    const { mappedRouteId, matched } = resolveMappedRouteId(summary, staticByNumber, staticById)
    if (matched) matchedRouteCount++
    else {
      extraRoutes.push({
        id: mappedRouteId,
        number: summary.shortName || summary.id,
        name: summary.longName || summary.shortName || 'Mangaluru city bus',
        color: buildRouteColor(summary.agency, summary.shortName),
        patternCount: file.patterns.length,
        patternBucket: -1,
      })
    }

    const operatorId = resolveMangaluruOperatorId(summary.agency)
    const meta: TimetableRouteMeta = {
      summary,
      mappedRouteId,
      operatorId,
      routeNumber: summary.shortName || staticById.get(mappedRouteId)?.number || summary.id,
      routeName: summary.longName || staticById.get(mappedRouteId)?.name || '',
    }
    routeIdMap.set(summary.id, mappedRouteId)
    metaByTtRouteId.set(summary.id, meta)
    confidenceTotals[0] += summary.confidence[0]
    confidenceTotals[1] += summary.confidence[1]
    confidenceTotals[2] += summary.confidence[2]

    const prepared = prepareRoute(index, file)
    const bucket = tripsByMappedRouteId.get(mappedRouteId) ?? []
    for (const trip of prepared) {
      allTrips.push(trip)
      bucket.push(trip)
      const vehicleKey = makeCompositeKey('mangaluru', operatorId, `tt:${trip.id}`)
      tripByVehicleKey.set(vehicleKey, { trip, meta })
    }
    tripsByMappedRouteId.set(mappedRouteId, bucket)
  }

  // Pre-index timetable stops to trips for fast nearby stop arrivals.
  const tripsByTtStopIndex = new Map<string, PreparedTrip[]>()
  for (const trip of allTrips) {
    const seen = new Set<string>()
    for (const stop of trip.path.stops) {
      if (seen.has(stop.id)) continue
      seen.add(stop.id)
      const list = tripsByTtStopIndex.get(stop.id) ?? []
      list.push(trip)
      tripsByTtStopIndex.set(stop.id, list)
    }
  }

  const firstDay = index.validFrom ? dayFromDate(index.validFrom) : -Infinity
  const lastDay = index.validTo ? dayFromDate(index.validTo) : Infinity
  const isCalendarExpiredAt = (nowMs: number) => {
    const today = kolkataTime(nowMs).day
    return today < firstDay || today > lastDay
  }

  const sampleVehiclesAt = (nowMs: number): Vehicle[] => {
    const ignoreDateRange = isCalendarExpiredAt(nowMs)
    const out: Vehicle[] = []
    for (const trip of allTrips) {
      const pos = positionAt(trip, nowMs, { ignoreDateRange })
      if (!pos) continue
      const meta = metaByTtRouteId.get(trip.routeId)
      if (!meta) continue
      out.push(toVehicle(trip, pos, meta, nowMs))
    }
    return out
  }

  const getTripDetails = (
    vehicleKey: string,
    nowMs: number,
  ): MangaluruEstimatedTripDetails | undefined => {
    const entry = tripByVehicleKey.get(vehicleKey)
    if (!entry) return undefined
    const { trip, meta } = entry
    const calendarExpired = isCalendarExpiredAt(nowMs)
    const pos = positionAt(trip, nowMs, { ignoreDateRange: calendarExpired })
    if (!pos) return undefined

    const { stops, arrive, depart, routeLine, totalLengthM, cumulativeMeters } = trip.path
    const toStop = (s: { id: string; name: string; lat: number; lon: number }): Stop => ({
      id: `mlr-tt-stop:${s.id}`,
      name: s.name,
      lat: s.lat,
      lon: s.lon,
      routes: [meta.mappedRouteId],
    })
    const distanceTraveledMeters = pos.progress * totalLengthM
    const stopStates: MangaluruEstimatedStopState[] = stops.map((s, i) => {
      const state: 'completed' | 'next' | 'upcoming' =
        i < pos.nextStopIndex ? 'completed' : i === pos.nextStopIndex ? 'next' : 'upcoming'
      return {
        stop: toStop(s),
        index: i,
        state,
        scheduledArrivalMs: timestampOf(pos.serviceDay, trip.start + arrive[i]!),
        scheduledDepartureMs: timestampOf(pos.serviceDay, trip.start + depart[i]!),
        distanceFromBusMeters:
          state === 'completed'
            ? undefined
            : Math.max(0, (cumulativeMeters[i] ?? 0) - distanceTraveledMeters),
      }
    })

    return {
      tripId: trip.id,
      routeId: meta.mappedRouteId,
      timetableRouteId: trip.routeId,
      headsign: trip.headsign || meta.routeName,
      agency: meta.summary.agency,
      confidence: pos.confidence,
      flags: trip.flags,
      geometrySource: pos.geometrySource,
      delaySeconds: null,
      routeLine,
      originStop: stopStates[0]!.stop,
      destinationStop: stopStates.at(-1)!.stop,
      nextStop: stopStates[pos.nextStopIndex]!.stop,
      nextStopIndex: pos.nextStopIndex,
      nextStopTime: pos.nextStopTime,
      distanceTraveledMeters,
      totalDistanceMeters: totalLengthM,
      progressPercent: pos.progress * 100,
      speedKmh: pos.speedMps * 3.6,
      bearing: pos.bearing,
      calendarExpired,
      validFrom: index.validFrom,
      validTo: index.validTo,
      stopStates,
    }
  }

  const getNextDeparturesForRoute = (
    routeId: string,
    nowMs: number,
    limit = 6,
  ): MangaluruTimetableDeparture[] => {
    const trips = tripsByMappedRouteId.get(routeId)
    if (!trips?.length) return []
    const ignoreDateRange = isCalendarExpiredAt(nowMs)
    return nextDepartures(trips, nowMs, limit, { ignoreDateRange }).map((dep) => ({
      tripId: dep.trip.id,
      headsign: dep.trip.headsign,
      timeMs: dep.time,
      confidence: dep.confidence,
    }))
  }

  const getNextArrivalsForStop = (
    stop: Stop,
    nowMs: number,
    limit = 8,
  ): MangaluruTimetableStopArrival[] => {
    const stopPoint = [stop.lat, stop.lon] as const
    const matchingIds = new Set<string>()
    const candidateTrips = new Set<PreparedTrip>()
    for (const row of index.stops) {
      const [id, , lat, lon] = row
      if (distanceM(stopPoint, [lat, lon]) <= STOP_MATCH_MAX_METERS) {
        matchingIds.add(id)
        const list = tripsByTtStopIndex.get(id)
        if (list) for (const trip of list) candidateTrips.add(trip)
      }
    }
    if (matchingIds.size === 0 || candidateTrips.size === 0) return []
    const ignoreDateRange = isCalendarExpiredAt(nowMs)
    // Prefer trips running today or tomorrow even when matching a single stop cluster.
    const arrivals = nextArrivals([...candidateTrips], matchingIds, nowMs, limit, {
      ignoreDateRange,
    })
    return arrivals.map((item) => {
      const meta = metaByTtRouteId.get(item.trip.routeId)
      return {
        routeId: meta?.mappedRouteId ?? `${EXTRA_ROUTE_PREFIX}${item.trip.routeId}`,
        routeNumber: meta?.routeNumber ?? item.trip.routeId,
        headsign: item.trip.headsign || meta?.routeName || '',
        timeMs: item.time,
        isStart: item.isStart,
        confidence: item.confidence,
      }
    })
  }

  return {
    index,
    trips: allTrips,
    extraRoutes,
    routeIdMap,
    isCalendarExpiredAt,
    sampleVehiclesAt,
    getTripDetails,
    getRouteTripCount: (routeId) => tripsByMappedRouteId.get(routeId)?.length ?? 0,
    getNextDeparturesForRoute,
    getNextArrivalsForStop,
    getScheduledTripLine: (vehicleKey) => tripByVehicleKey.get(vehicleKey)?.trip.path.routeLine,
    getSummaryStats: () => ({
      routeCount: index.routes.length,
      matchedRouteCount,
      extraRouteCount: extraRoutes.length,
      stopCount: index.stops.length,
      tripCount: allTrips.length,
      confidence: confidenceTotals,
      validFrom: index.validFrom,
      validTo: index.validTo,
    }),
  }
}

export async function loadMangaluruTimetableRuntime(
  options: LoadMangaluruTimetableOptions,
): Promise<MangaluruTimetableRuntime | undefined> {
  const fetchImpl = options.fetchImpl ?? fetch
  const indexUrl = options.indexUrl ?? MANGALURU_TIMETABLE_INDEX_URL
  const checkAlive = () => {
    if (options.signal?.aborted) throw makeAbortError()
    if (options.getCurrentEpoch && options.cityEpoch !== undefined) {
      if (options.getCurrentEpoch() !== options.cityEpoch) throw makeAbortError()
    }
  }

  let indexRes: Response
  try {
    indexRes = await fetchImpl(indexUrl, { signal: options.signal })
  } catch (error) {
    if (isAbortError(error)) throw error
    return undefined
  }
  checkAlive()
  if (!indexRes.ok || !isJsonResponse(indexRes)) return undefined

  let index: TimetableIndex
  try {
    const parsed = (await indexRes.json()) as Partial<TimetableIndex>
    if (parsed.schema !== 1 || !Array.isArray(parsed.routes) || !Array.isArray(parsed.stops)) {
      return undefined
    }
    index = parsed as TimetableIndex
  } catch {
    return undefined
  }

  const baseDir = indexUrl.slice(0, indexUrl.lastIndexOf('/') + 1)
  const total = index.routes.length
  const files: RouteFile[] = []
  let nextIndex = 0
  let loaded = 0

  const worker = async () => {
    while (nextIndex < total) {
      const current = nextIndex++
      const summary = index.routes[current]!
      checkAlive()
      try {
        const res = await fetchImpl(`${baseDir}${summary.file}`, { signal: options.signal })
        checkAlive()
        if (res.ok && isJsonResponse(res)) {
          const file = (await res.json()) as Partial<RouteFile>
          if (file.schema === 1 && Array.isArray(file.trips) && Array.isArray(file.patterns)) {
            files.push(file as RouteFile)
          }
        }
      } catch (error) {
        if (isAbortError(error)) throw error
      } finally {
        loaded++
        options.onProgress?.(loaded, total)
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(ROUTE_LOAD_CONCURRENCY, Math.max(1, total)) }, () => worker()),
  )
  checkAlive()
  if (files.length === 0) return undefined

  return buildMangaluruTimetableRuntime(index, files, options.staticRoutes)
}
