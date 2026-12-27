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

const MAX_ROAD_DISTANCE_METERS = 70
const MAX_HEADING_DIFFERENCE = 100
const DECODED_LIMIT = 1_500
const RETRY_AFTER_MS = 30_000

export interface BusShapesLoaderOptions extends CityLoaderContext {
  city?: City
  provider?: DataProvider
  shapesUrl?: string
  signal?: AbortSignal
}

export interface BusRoadsOptions extends BusShapesLoaderOptions {
  patternsBase?: string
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
  roadOf: (
    vehicle: Pick<Vehicle, 'id' | 'routeId' | 'vehicleKey'>,
    at: MapPoint,
    heading?: number,
  ) => RoadPath | undefined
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
  const projection =
    options?.projection ??
    createEquirectangularProjection(city.map.projectionAnchor.lat, city.map.projectionAnchor.lon)

  const bucketByRoute = new Map(routes.map((route) => [route.id, route.patternBucket]))
  const requestedBuckets = new Set<number>()
  const settledBuckets = new Set<number>()
  const shapesByRoute = new Map<string, Pattern[]>()
  const decoded = new Map<string, RoadPath>()
  const lastShapeByBus = new Map<string, Pattern>()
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
      let best: { shape: Pattern; path: RoadPath } | undefined
      let bestCost = Infinity
      for (const shape of shapesByRoute.get(vehicle.routeId) ?? []) {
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
