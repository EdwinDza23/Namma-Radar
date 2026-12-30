import { getCityProviders, getDatasetPath } from '../../cities/config-service.ts'
import { getDefaultCity } from '../../cities/index.ts'
import { createEquirectangularProjection, type EquirectangularProjection } from '../../core/geo.ts'
import type { City, DataProvider } from '../../core/models/index.ts'
import { decodePolyline } from '../../core/polyline.ts'
import { loadCityDataset, type CityLoaderContext } from '../../core/transit/index.ts'
import { cityCacheManager } from '../../data/cache.ts'
import { getVehicleKey, type Pattern, type Route, type Vehicle } from '../../types.ts'
import {
  buildRoadPath,
  headingDifference,
  projectToRoad,
  type MapPoint,
  type RoadPath,
} from './bus-road-path.ts'
import { buildBusRun, type BusRun } from './bus-run.ts'

const MAX_ROAD_DISTANCE_METERS = 70
const MAX_HEADING_DIFFERENCE = 100
const DECODED_LIMIT = 1_500
const RETRY_AFTER_MS = 30_000
/** The live feed names the trip, and with it the shape: no need to look further if it fits. */
const TRIP_SHAPE_METERS = 40
const TRIP_SHAPE_TURN = 60
/** A bus this close to its first stop is waiting to depart, not driving. */
const AT_FIRST_STOP_METERS = 150

/** One timetable of a shape, as written by scripts/import_bus_timetable.py. */
export type PackedTimetable = {
  /** Metres along the shape: the first stop, then the steps from stop to stop. */
  m: number[]
  /** Seconds from each stop to the next. */
  s: number[]
  length: number
  /** Departure of each trip, in minutes after midnight. */
  trips: Record<string, number>
}

/** A trip's timetable along a road, and how long the bus still waits before it departs. */
export type BusTimetable = { run: BusRun; waitSec: number }

type RoadBus = Pick<Vehicle, 'id' | 'routeId' | 'vehicleKey'> & { tripId?: string }

export interface BusShapesLoaderOptions extends CityLoaderContext {
  city?: City
  provider?: DataProvider
  shapesUrl?: string
  signal?: AbortSignal
}

export interface BusRoadsOptions extends BusShapesLoaderOptions {
  patternsBase?: string
  timetableBase?: string
  projection?: EquirectangularProjection
}

function resolveBusStaticProvider(city: City, explicit?: DataProvider): DataProvider | undefined {
  if (explicit) return explicit
  return getCityProviders(city.id, { mode: 'bus', enabledOnly: true }).find(
    (provider) => provider.kind === 'gtfs_static',
  )
}

/** Clears cached road shapes for one city or all cities. */
export function clearBusRoadsCache(cityId?: string): void {
  if (cityId) cityCacheManager.clearCity(cityId)
  else cityCacheManager.clearAll()
}

/** Road shapes of every route for the active city, cached per city and provider. */
export function loadRouteShapes(options?: BusShapesLoaderOptions): Promise<Record<string, string>> {
  const city = options?.city ?? getDefaultCity()
  const provider = resolveBusStaticProvider(city, options?.provider)
  const url = options?.shapesUrl ?? getDatasetPath(city, 'busShapes')
  return loadCityDataset<Record<string, string>>({
    city,
    cityId: city.id,
    provider,
    providerId: provider?.id,
    datasetKey: 'bus-shapes',
    url,
    cache: options?.cache ?? cityCacheManager,
    cityEpoch: options?.cityEpoch,
    getCurrentEpoch: options?.getCurrentEpoch,
    fetchImpl: options?.fetchImpl,
    signal: options?.signal,
    label: 'Route shapes',
  })
}

export type BusRoads = {
  /** Downloads the roads of these routes; `onLoaded` runs once for each batch that arrives. */
  request: (routeIds: Iterable<string>, onLoaded: () => void) => void
  roadOf: (vehicle: RoadBus, at: MapPoint, heading?: number) => RoadPath | undefined
  /** How the bus's trip continues by its timetable from a place on the road `roadOf` found. */
  runOf: (
    vehicle: RoadBus,
    path: RoadPath,
    along: number,
    epochMs?: number,
  ) => BusTimetable | undefined
  /** The road, stops and destination last found for a bus; 'loading' until its shapes arrived. */
  tripOf: (
    vehicle: Pick<Vehicle, 'id' | 'routeId' | 'vehicleKey'>,
  ) => { pattern: Pattern; path: RoadPath } | 'loading' | undefined
}

/** Finds the road a bus is driving on: the shape of its route that fits its position and heading. */
export function createBusRoads(
  routes: readonly Pick<Route, 'id' | 'patternBucket'>[],
  options?: BusRoadsOptions,
): BusRoads {
  const city = options?.city ?? getDefaultCity()
  const provider = resolveBusStaticProvider(city, options?.provider)
  const cache = options?.cache ?? cityCacheManager
  const shapesUrl = options?.shapesUrl ?? getDatasetPath(city, 'busShapes')
  const patternsBase = options?.patternsBase ?? getDatasetPath(city, 'busPatternsBase')
  const timetableBase = options?.timetableBase ?? getDatasetPath(city, 'busTimetableBase')
  const projection =
    options?.projection ??
    createEquirectangularProjection(city.map.projectionAnchor.lat, city.map.projectionAnchor.lon)

  const bucketByRoute = new Map(routes.map((route) => [route.id, route.patternBucket]))
  const requestedBuckets = new Set<number>()
  const settledBuckets = new Set<number>()
  const shapesByRoute = new Map<string, Pattern[]>()
  const decoded = new Map<string, RoadPath>()
  const lastShapeByBus = new Map<string, Pattern>()
  const timetables = new Map<string, PackedTimetable[]>()
  const runs = new WeakMap<PackedTimetable, { path: RoadPath; run: BusRun | undefined }>()
  const minuteOfDay = new Intl.DateTimeFormat('en-GB', {
    timeZone: city.timezone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  let shapes: Record<string, string> | undefined

  const pathFor = (shapeId: string): RoadPath | undefined => {
    let path = decoded.get(shapeId)
    if (!path) {
      const encoded = shapes?.[shapeId]
      if (!encoded) return undefined
      path = buildRoadPath(decodePolyline(encoded), projection)
      if (decoded.size >= DECODED_LIMIT) decoded.delete(decoded.keys().next().value!)
      decoded.set(shapeId, path)
    }
    return path.xs.length > 1 ? path : undefined
  }

  /** Buses keep a typical pace without their timetable, so a failure here holds nothing up. */
  const loadTimetable = async (bucket: number) => {
    if (!timetableBase) return
    const name = String(bucket).padStart(2, '0')
    try {
      const shard = await loadCityDataset<Record<string, PackedTimetable[]>>({
        city,
        cityId: city.id,
        provider,
        providerId: provider?.id,
        datasetKey: `bus-timetable-${name}`,
        url: `${timetableBase}/${name}.json`,
        cache,
        cityEpoch: options?.cityEpoch,
        getCurrentEpoch: options?.getCurrentEpoch,
        fetchImpl: options?.fetchImpl,
        signal: options?.signal,
        label: 'Bus timetable',
      })
      for (const [shapeId, list] of Object.entries(shard)) timetables.set(shapeId, list)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      console.warn('Bus timetable could not be loaded:', error)
    }
  }

  /** Seconds until this minute of the day, negative once it has passed. */
  const secondsUntil = (minute: number, epochMs: number): number => {
    const [hours, minutes, seconds] = minuteOfDay.format(epochMs).split(':').map(Number)
    const ahead = minute * 60 - (hours! * 3600 + minutes! * 60 + seconds!)
    // Trips after midnight count on past 24:00
    return ((((ahead + 43_200) % 86_400) + 86_400) % 86_400) - 43_200
  }

  const loadBucket = async (bucket: number) => {
    if (!patternsBase) return
    const patterns = await loadCityDataset<Pattern[]>({
      city,
      cityId: city.id,
      provider,
      providerId: provider?.id,
      datasetKey: `bus-patterns-${String(bucket).padStart(2, '0')}`,
      url: `${patternsBase}/${String(bucket).padStart(2, '0')}.json`,
      cache,
      cityEpoch: options?.cityEpoch,
      getCurrentEpoch: options?.getCurrentEpoch,
      fetchImpl: options?.fetchImpl,
      signal: options?.signal,
      label: 'Route patterns',
    })
    for (const pattern of patterns) {
      const known = shapesByRoute.get(pattern.routeId) ?? []
      if (pattern.shapeId && !known.some(({ shapeId }) => shapeId === pattern.shapeId))
        known.push(pattern)
      shapesByRoute.set(pattern.routeId, known)
    }
  }

  return {
    request(routeIds, onLoaded) {
      if (!shapesUrl || !patternsBase) return
      const buckets = new Set<number>()
      for (const routeId of routeIds) {
        const bucket = bucketByRoute.get(routeId)
        if (bucket !== undefined && !requestedBuckets.has(bucket)) buckets.add(bucket)
      }
      if (buckets.size === 0) return
      for (const bucket of buckets) requestedBuckets.add(bucket)
      void Promise.all([
        loadRouteShapes({
          city,
          provider,
          cache,
          shapesUrl,
          cityEpoch: options?.cityEpoch,
          getCurrentEpoch: options?.getCurrentEpoch,
          fetchImpl: options?.fetchImpl,
          signal: options?.signal,
        }).then((loaded) => (shapes = loaded)),
        ...[...buckets].map(loadBucket),
        ...[...buckets].map(loadTimetable),
      ])
        .finally(() => {
          for (const bucket of buckets) settledBuckets.add(bucket)
        })
        .then(onLoaded, (error: unknown) => {
          if (error instanceof DOMException && error.name === 'AbortError') return
          // Buses still glide in straight lines meanwhile
          setTimeout(() => {
            for (const bucket of buckets) requestedBuckets.delete(bucket)
          }, RETRY_AFTER_MS)
          console.warn('Bus roads could not be loaded:', error)
        })
    },
    roadOf(vehicle, at, heading) {
      if (!shapes) return undefined
      const key = getVehicleKey(vehicle)
      const lastShape = lastShapeByBus.get(key)
      const tripShapeId = vehicle.tripId?.split(':')[0]
      let best: { shape: Pattern; path: RoadPath } | undefined
      let bestCost = Infinity
      const candidates = shapesByRoute.get(vehicle.routeId) ?? []
      const own = candidates.find(({ shapeId }) => shapeId === tripShapeId)
      const ownPath = own && pathFor(own.shapeId)
      const ownPlace = ownPath && projectToRoad(ownPath, at, { heading })
      if (
        ownPlace &&
        ownPlace.distance <= TRIP_SHAPE_METERS &&
        (heading === undefined || headingDifference(ownPlace.heading, heading) <= TRIP_SHAPE_TURN)
      ) {
        lastShapeByBus.set(key, own)
        return ownPath
      }
      for (const shape of candidates) {
        const path = pathFor(shape.shapeId)
        const place = path && projectToRoad(path, at, { heading })
        if (!path || !place || place.distance > MAX_ROAD_DISTANCE_METERS) continue
        const turn = heading === undefined ? 0 : headingDifference(place.heading, heading)
        if (turn > MAX_HEADING_DIFFERENCE) continue
        // Staying on the same variant of the route avoids needless hops between near-equal shapes
        const cost = place.distance + turn * 0.4 - (shape === lastShape ? 20 : 0)
        if (cost >= bestCost) continue
        bestCost = cost
        best = { shape, path }
      }
      if (best) lastShapeByBus.set(key, best.shape)
      return best?.path
    },
    runOf(vehicle, path, along, epochMs = Date.now()) {
      const shapeId = lastShapeByBus.get(getVehicleKey(vehicle))?.shapeId
      const known = shapeId === undefined ? undefined : timetables.get(shapeId)
      if (!known) return undefined
      const [tripShapeId, trip = ''] = (vehicle.tripId ?? '').split(':')
      const own =
        tripShapeId === shapeId ? known.find(({ trips }) => Object.hasOwn(trips, trip)) : undefined
      const timetable = own ?? known[0]!
      let cached = runs.get(timetable)
      if (cached?.path !== path) {
        // The path cuts its corners, so it is a little shorter than the shape it was made from
        const scale = path.length / timetable.length
        let meters = 0
        let seconds = 0
        cached = {
          path,
          run: buildBusRun(
            timetable.m.map((_, i) => (seconds += timetable.s[i - 1] ?? 0)),
            timetable.m.map((step) => (meters += step) * scale),
            path.length,
          ),
        }
        runs.set(timetable, cached)
      }
      const { run } = cached
      if (!run) return undefined
      const waits = own && along <= timetable.m[0]! + AT_FIRST_STOP_METERS
      return { run, waitSec: waits ? Math.max(0, secondsUntil(own.trips[trip]!, epochMs)) : 0 }
    },
    tripOf(vehicle) {
      if (!shapesUrl || !patternsBase) return undefined
      const shape = lastShapeByBus.get(getVehicleKey(vehicle))
      const path = shape && pathFor(shape.shapeId)
      if (path) return { pattern: shape, path }
      const bucket = bucketByRoute.get(vehicle.routeId)
      return bucket !== undefined && !settledBuckets.has(bucket) ? 'loading' : undefined
    },
  }
}
