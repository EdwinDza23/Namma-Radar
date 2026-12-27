import { getCityOperators, getCityProviders, getDatasetPath } from '../../cities/config-service.ts'
import { getDefaultCity } from '../../cities/index.ts'
import type { City, DataProvider, StopNameNormalizationRule } from '../../core/models/index.ts'
import {
  collectStopNameRules,
  loadCityDataset,
  type CityLoaderContext,
} from '../../core/transit/index.ts'
import { cityCacheManager } from '../../data/cache.ts'
import type { Network, Pattern, Route, Stop } from '../../types.ts'
import { forEachInSlices, yieldToMain } from '../../core/main-thread.ts'
import { buildStopPlaces, makeStopPlace, type StopPlace } from './bmtc-helpers.ts'

export interface BusManifestSource {
  name: string
  url: string
  license: string
  attribution: string
}

export interface BusNetworkManifest {
  cityId: string
  builtAt: string
  schema: number
  license: string
  sources: BusManifestSource[]
  bounds: { south: number; west: number; north: number; east: number }
  counts: {
    routes: number
    stops: number
    patterns: number
    shapes: number
    places: number
    sourceRoutes?: number
    skippedRoutes?: number
    totalStopRefs?: number
    mappedStopRefs?: number
    unmatchedStopNames?: number
  }
  limitations: string[]
  skippedRoutes?: { number: string; description: string; mappedStops: number }[]
  unmatchedStops?: string[]
}

/** Everything the page needs to list routes and name live buses. */
export type BusRoutes = {
  builtAt: string
  routes: Route[]
  counts: Network['counts'] & { places: number }
}

/** Every stop, as GTFS lists it and joined into the places people know. */
export type BusStops = {
  stops: Stop[]
  stopMap: Map<string, Stop>
  places: StopPlace[]
  placeByStopId: Map<string, StopPlace>
}

export interface BusNetworkLoaderOptions extends CityLoaderContext {
  city?: City
  provider?: DataProvider
  stopNameRules?: readonly StopNameNormalizationRule[]
}

type PackedRoute = [
  id: string,
  number: string,
  name: string,
  color: string,
  patternCount: number,
  patternBucket: number,
]
/** Route indexes are stored as steps from the one before: small numbers compress far better. */
type PackedStop = [id: string, name: string, lat: number, lon: number, routeSteps: number[]]
type PackedPlace = [memberIndexes: number[], near?: string]

export type PackedBusRoutes = Omit<BusRoutes, 'routes'> & { schema: number; routes: PackedRoute[] }
/** `builtAt` ties the route indexes to the routes file they were made from. */
export type PackedBusStops = {
  schema: number
  builtAt: string
  stops: PackedStop[]
  places: PackedPlace[]
}

export function packBusNetwork(
  network: Network,
  options?: { stopNameRules?: readonly StopNameNormalizationRule[] },
): {
  routes: PackedBusRoutes
  stops: PackedBusStops
} {
  const routeIndexes = new Map(network.routes.map((route, index) => [route.id, index]))
  const stopIndexes = new Map(network.stops.map((stop, index) => [stop.id, index]))
  const { places } = buildStopPlaces(network.stops, { stopNameRules: options?.stopNameRules })
  const { schema, builtAt } = network
  return {
    routes: {
      schema,
      builtAt,
      counts: { ...network.counts, places: places.length },
      routes: network.routes.map((route) => [
        route.id,
        route.number,
        route.name,
        route.color,
        route.patternCount,
        route.patternBucket,
      ]),
    },
    stops: {
      schema,
      builtAt,
      stops: network.stops.map((stop) => {
        let previous = 0
        const steps = stop.routes.map((routeId) => {
          const index = routeIndexes.get(routeId)
          if (index === undefined) throw new Error(`Stop ${stop.id} lists unknown route ${routeId}`)
          const step = index - previous
          previous = index
          return step
        })
        return [stop.id, stop.name, stop.lat, stop.lon, steps]
      }),
      places: places.map((place) => {
        const members = place.members.map((stop) => stopIndexes.get(stop.id)!)
        return place.near ? [members, place.near] : [members]
      }),
    },
  }
}

export function unpackBusRoutes(packed: PackedBusRoutes): BusRoutes {
  return {
    builtAt: packed.builtAt,
    counts: packed.counts,
    routes: packed.routes.map(([id, number, name, color, patternCount, patternBucket]) => ({
      id,
      number,
      name,
      color,
      patternCount,
      patternBucket,
    })),
  }
}

export async function unpackBusStops(
  packed: PackedBusStops,
  { builtAt, routes }: BusRoutes,
  options?: { stopNameRules?: readonly StopNameNormalizationRule[] },
): Promise<BusStops> {
  if (packed.builtAt !== builtAt) throw new Error('Bus stops and routes are from different imports')
  const stops: Stop[] = []
  const stopMap = new Map<string, Stop>()
  await forEachInSlices(packed.stops, ([id, name, lat, lon, steps]) => {
    let index = 0
    const stop = { id, name, lat, lon, routes: steps.map((step) => routes[(index += step)]!.id) }
    stops.push(stop)
    stopMap.set(id, stop)
  })
  const places: StopPlace[] = []
  const placeByStopId = new Map<string, StopPlace>()
  await forEachInSlices(packed.places, ([memberIndexes, near]) => {
    const place = makeStopPlace(
      memberIndexes.map((index) => stops[index]!),
      near,
      { stopNameRules: options?.stopNameRules },
    )
    places.push(place)
    for (const stop of place.members) placeByStopId.set(stop.id, place)
  })
  return { stops, stopMap, places, placeByStopId }
}

function resolveBusStaticProvider(city: City, explicit?: DataProvider): DataProvider | undefined {
  if (explicit) return explicit
  return getCityProviders(city.id, { mode: 'bus', enabledOnly: true }).find(
    (provider) => provider.kind === 'gtfs_static',
  )
}

function resolveStopRules(
  city: City,
  explicit?: readonly StopNameNormalizationRule[],
): readonly StopNameNormalizationRule[] {
  if (explicit !== undefined) return explicit
  return collectStopNameRules(getCityOperators(city.id, { mode: 'bus' }), 'bus')
}

export async function loadBusRoutes(
  signal?: AbortSignal,
  options?: BusNetworkLoaderOptions,
): Promise<BusRoutes> {
  const city = options?.city ?? getDefaultCity()
  const provider = resolveBusStaticProvider(city, options?.provider)
  const url = getDatasetPath(city, 'busRoutes')
  const packed = await loadCityDataset<PackedBusRoutes>({
    city,
    cityId: city.id,
    provider,
    providerId: provider?.id,
    datasetKey: 'bus-routes',
    url,
    cache: options?.cache ?? cityCacheManager,
    cityEpoch: options?.cityEpoch,
    getCurrentEpoch: options?.getCurrentEpoch,
    fetchImpl: options?.fetchImpl,
    signal,
    label: 'Network data',
  })
  return unpackBusRoutes(packed)
}

export async function loadBusStops(
  routes: BusRoutes,
  signal?: AbortSignal,
  options?: BusNetworkLoaderOptions,
): Promise<BusStops> {
  const city = options?.city ?? getDefaultCity()
  const provider = resolveBusStaticProvider(city, options?.provider)
  const url = getDatasetPath(city, 'busStops')
  const packed = await loadCityDataset<PackedBusStops>({
    city,
    cityId: city.id,
    provider,
    providerId: provider?.id,
    datasetKey: 'bus-stops',
    url,
    cache: options?.cache ?? cityCacheManager,
    cityEpoch: options?.cityEpoch,
    getCurrentEpoch: options?.getCurrentEpoch,
    fetchImpl: options?.fetchImpl,
    signal,
    label: 'Network data',
  })
  await yieldToMain()
  const stops = await unpackBusStops(packed, routes, {
    stopNameRules: resolveStopRules(city, options?.stopNameRules),
  })
  signal?.throwIfAborted()
  return stops
}

/**
 * Loads one lazy stop-pattern bucket through the shared city/provider-scoped loader.
 */
export async function loadBusPatternBucket(
  bucket: number,
  signal?: AbortSignal,
  options?: BusNetworkLoaderOptions,
): Promise<Pattern[]> {
  const city = options?.city ?? getDefaultCity()
  const provider = resolveBusStaticProvider(city, options?.provider)
  const patternsBase = getDatasetPath(city, 'busPatternsBase')
  const padded = String(bucket).padStart(2, '0')
  return loadCityDataset<Pattern[]>({
    city,
    cityId: city.id,
    provider,
    providerId: provider?.id,
    datasetKey: `bus-patterns-${padded}`,
    url: patternsBase ? `${patternsBase}/${padded}.json` : undefined,
    cache: options?.cache ?? cityCacheManager,
    cityEpoch: options?.cityEpoch,
    getCurrentEpoch: options?.getCurrentEpoch,
    fetchImpl: options?.fetchImpl,
    signal,
    label: 'Route patterns',
  })
}

/**
 * Loads the city's static bus dataset manifest (sources, license, counts, limitations,
 * skipped routes, and unmapped stop names). Returns `undefined` with zero network requests
 * when no manifest is configured for the city.
 */
export async function loadBusManifest(
  signal?: AbortSignal,
  options?: BusNetworkLoaderOptions,
): Promise<BusNetworkManifest | undefined> {
  const city = options?.city ?? getDefaultCity()
  const url = getDatasetPath(city, 'busManifest')
  if (!url) return undefined
  const provider = resolveBusStaticProvider(city, options?.provider)
  return loadCityDataset<BusNetworkManifest>({
    city,
    cityId: city.id,
    provider,
    providerId: provider?.id,
    datasetKey: 'bus-manifest',
    url,
    cache: options?.cache ?? cityCacheManager,
    cityEpoch: options?.cityEpoch,
    getCurrentEpoch: options?.getCurrentEpoch,
    fetchImpl: options?.fetchImpl,
    signal,
    label: 'Dataset manifest',
  })
}
