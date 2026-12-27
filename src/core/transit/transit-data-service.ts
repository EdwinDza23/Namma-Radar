import { cityCacheManager, type CityCacheManager } from '../../data/cache.ts'
import type { City, CityDatasetPaths, CityId, DataProvider, ProviderId } from '../models/index.ts'

export class DatasetUnavailableError extends Error {
  readonly cityId: CityId
  readonly datasetKey: string

  constructor(cityId: CityId, datasetKey: string, message?: string) {
    super(message ?? `Dataset "${datasetKey}" is unavailable for city "${cityId}"`)
    this.name = 'DatasetUnavailableError'
    this.cityId = cityId
    this.datasetKey = datasetKey
  }
}

export interface CityLoaderContext {
  city?: City
  cityId?: CityId
  provider?: DataProvider
  providerId?: ProviderId
  cache?: CityCacheManager
  cityEpoch?: number
  getCurrentEpoch?: () => number
  fetchImpl?: typeof fetch
}

/** Builds a cache key partitioned by provider ID and dataset identifier within a city's map. */
export function createCityDataCacheKey(
  providerId: ProviderId | undefined,
  datasetKey: string,
): string {
  return `${providerId ?? 'default'}:${datasetKey}`
}

/** Returns false when a city epoch snapshot no longer matches the active epoch. */
export function isCityEpochCurrent(
  requestEpoch: number | undefined,
  getCurrentEpoch: (() => number) | undefined,
): boolean {
  if (requestEpoch === undefined || !getCurrentEpoch) return true
  return requestEpoch === getCurrentEpoch()
}

export function createAbortError(message = 'Request aborted because city context changed'): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, 'AbortError')
  }
  const err = new Error(message)
  err.name = 'AbortError'
  return err
}

export function assertCityEpochCurrent(
  requestEpoch: number | undefined,
  getCurrentEpoch: (() => number) | undefined,
  signal?: AbortSignal,
): void {
  signal?.throwIfAborted()
  if (!isCityEpochCurrent(requestEpoch, getCurrentEpoch)) {
    throw createAbortError()
  }
}

/**
 * Fetches JSON for a resolved URL with abort support and descriptive error context.
 */
export async function fetchCityJson<T>(
  url: string,
  options?: { signal?: AbortSignal; fetchImpl?: typeof fetch; label?: string },
): Promise<T> {
  const fetcher = options?.fetchImpl ?? fetch
  const response = await fetcher(url, { signal: options?.signal })
  if (!response.ok) {
    throw new Error(`${options?.label ?? 'Transit data'} returned ${response.status}: ${url}`)
  }
  return (await response.json()) as T
}

export interface LoadCityDatasetOptions<T> extends CityLoaderContext {
  datasetKey: string
  url: string | undefined
  signal?: AbortSignal
  validate?: (raw: unknown) => T
  label?: string
  unavailableMessage?: string
}

/**
 * City- and provider-scoped dataset loader with:
 * - Graceful zero-request failure when a dataset URL is unavailable
 * - `CityCacheManager` partitioning and in-flight request deduplication
 * - `AbortController` and `cityEpoch` stale-response rejection
 */
export async function loadCityDataset<T>(options: LoadCityDatasetOptions<T>): Promise<T> {
  const cityId = options.city?.id ?? options.cityId ?? 'default'
  const providerId = options.provider?.id ?? options.providerId
  if (!options.url) {
    throw new DatasetUnavailableError(cityId, options.datasetKey, options.unavailableMessage)
  }

  assertCityEpochCurrent(options.cityEpoch, options.getCurrentEpoch, options.signal)

  const cache = options.cache ?? cityCacheManager
  const cacheKey = createCityDataCacheKey(providerId, options.datasetKey)

  const load = async (): Promise<T> => {
    const raw = await fetchCityJson<unknown>(options.url!, {
      signal: options.signal,
      fetchImpl: options.fetchImpl,
      label: options.label,
    })
    assertCityEpochCurrent(options.cityEpoch, options.getCurrentEpoch, options.signal)
    return options.validate ? options.validate(raw) : (raw as T)
  }

  // Per-caller abort signals bypass shared in-flight deduplication only if not already cached,
  // preventing one aborted caller from cancelling a shared request for other live consumers.
  if (options.signal) {
    if (cache.has(cityId, cacheKey)) {
      const cached = cache.get<T>(cityId, cacheKey)!
      assertCityEpochCurrent(options.cityEpoch, options.getCurrentEpoch, options.signal)
      return cached
    }
    const value = await load()
    if (isCityEpochCurrent(options.cityEpoch, options.getCurrentEpoch) && !options.signal.aborted) {
      cache.set(cityId, cacheKey, value)
    }
    return value
  }

  const value = await cache.getOrLoad(cityId, cacheKey, load)
  assertCityEpochCurrent(options.cityEpoch, options.getCurrentEpoch)
  return value
}

export interface TransitDataService {
  readonly city: City
  readonly cache: CityCacheManager
  resolveDatasetUrl: <K extends keyof CityDatasetPaths>(key: K) => string | undefined
  loadDataset: <T>(
    options: Omit<LoadCityDatasetOptions<T>, 'city' | 'cityId' | 'cache'>,
  ) => Promise<T>
  clearCityCache: () => void
}

export function createTransitDataService(
  city: City,
  options?: {
    cache?: CityCacheManager
    resolveDatasetUrl?: <K extends keyof CityDatasetPaths>(city: City, key: K) => string | undefined
  },
): TransitDataService {
  const cache = options?.cache ?? cityCacheManager
  const resolver =
    options?.resolveDatasetUrl ??
    ((target: City, key: keyof CityDatasetPaths) => target.datasets[key])

  return {
    city,
    cache,
    resolveDatasetUrl: (key) => resolver(city, key),
    loadDataset: (loadOptions) =>
      loadCityDataset({
        ...loadOptions,
        city,
        cityId: city.id,
        cache,
      }),
    clearCityCache: () => cache.clearCity(city.id),
  }
}
