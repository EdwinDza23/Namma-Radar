import { resolveCityConfig } from './config-service.ts'
import { getDefaultCity, type City, type CityId } from './index.ts'

export const CITY_QUERY_PARAM = 'city'

export interface CityUrlSyncResult {
  cityId: CityId
  city: City
  isFallback: boolean
  requestedCityId?: string
}

/** Parses `?city=<cityId>` from a URL search string safely, defaulting to Bengaluru. */
export function resolveCityFromSearch(search: string): CityUrlSyncResult {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  const requested = params.get(CITY_QUERY_PARAM)
  const resolved = resolveCityConfig(requested)
  return {
    cityId: resolved.city.id,
    city: resolved.city,
    isFallback: resolved.isFallback,
    requestedCityId: resolved.requestedCityId,
  }
}

/** Returns an updated URL search string with `?city=<cityId>` synchronized (omits param for default). */
export function buildCitySearch(currentSearch: string, cityId: CityId): string {
  const params = new URLSearchParams(
    currentSearch.startsWith('?') ? currentSearch.slice(1) : currentSearch,
  )
  const defaultCityId = getDefaultCity().id
  if (cityId === defaultCityId) {
    params.delete(CITY_QUERY_PARAM)
  } else {
    params.set(CITY_QUERY_PARAM, cityId)
  }
  const serialized = params.toString()
  return serialized ? `?${serialized}` : ''
}
