import type { City, DataProvider } from '../../core/models/index.ts'
import {
  buildProviderMetadata,
  loadCityDataset,
  type CityLoaderContext,
} from '../../core/transit/index.ts'

export interface StaticDatasetResult<T> {
  data: T
  provider: ReturnType<typeof buildProviderMetadata>
  cityId: string
  url: string
}

export interface LoadStaticDatasetOptions<T> extends CityLoaderContext {
  city: City
  provider?: DataProvider
  datasetKey: string
  url: string | undefined
  signal?: AbortSignal
  validate?: (raw: unknown) => T
  label?: string
}

/**
 * Loads a static JSON or packed GTFS snapshot using city- and provider-scoped caching,
 * request deduplication, AbortController support, and `cityEpoch` stale-response protection.
 */
export async function loadStaticProviderDataset<T>(
  options: LoadStaticDatasetOptions<T>,
): Promise<StaticDatasetResult<T>> {
  const data = await loadCityDataset<T>({
    city: options.city,
    cityId: options.city.id,
    provider: options.provider,
    providerId: options.provider?.id,
    datasetKey: options.datasetKey,
    url: options.url,
    cache: options.cache,
    cityEpoch: options.cityEpoch,
    getCurrentEpoch: options.getCurrentEpoch,
    fetchImpl: options.fetchImpl,
    signal: options.signal,
    validate: options.validate,
    label: options.label,
  })
  return {
    data,
    cityId: options.city.id,
    url: options.url!,
    provider: options.provider
      ? buildProviderMetadata(options.provider)
      : {
          providerId: `${options.city.id}:${options.datasetKey}`,
          sourceName: `${options.city.name} Static Transit Data`,
          sourceUrl: options.url,
          isOfficial: false,
        },
  }
}
