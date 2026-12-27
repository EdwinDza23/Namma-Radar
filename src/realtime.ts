import { getCityBounds, getLiveBusProviders } from './cities/config-service.ts'
import { getDefaultCity } from './cities/index.ts'
import type { City, DataProvider } from './core/models/index.ts'
import {
  createUnavailableTrackingResult,
  type NormalizedVehicleFeed,
} from './core/transit/index.ts'
import {
  decodeGtfsRtVehiclePositions,
  decodeGtfsRtVehiclePositionsInSlices,
  fetchGtfsRealtimeFeed,
  type DecodedGtfsRtFeed,
  type GtfsRealtimeAdapterResult,
} from './data/providers/gtfs-realtime-provider.ts'
import type { Vehicle } from './types.ts'

export type VehiclePositions = DecodedGtfsRtFeed

/** Synchronous GTFS-Realtime protobuf decoder (re-exported from provider adapter). */
export const decodeVehiclePositions = decodeGtfsRtVehiclePositions

/** Sliced GTFS-Realtime protobuf decoder keeping large feeds off the main thread. */
export const decodeVehiclePositionsInSlices = decodeGtfsRtVehiclePositionsInSlices

export interface FetchVehiclesOptions {
  city?: City
  provider?: DataProvider
  cityEpoch?: number
  getCurrentEpoch?: () => number
  fetchImpl?: typeof fetch
  nowMs?: number
}

function resolveLiveBusProvider(city: City, explicit?: DataProvider): DataProvider | undefined {
  if (explicit) return explicit
  if (!city.features.hasLiveBusTracking || city.availability.busRealtime !== 'live') {
    return undefined
  }
  return getLiveBusProviders(city.id)[0]
}

/**
 * Fetches and normalizes live vehicle positions using the active city's configured live provider.
 * Returns an honest `UNAVAILABLE` result (with zero network calls) when live tracking is not
 * configured for the city.
 */
export async function fetchNormalizedVehicles(
  options: FetchVehiclesOptions & { signal?: AbortSignal } = {},
): Promise<GtfsRealtimeAdapterResult> {
  const city = options.city ?? getDefaultCity()
  const provider = resolveLiveBusProvider(city, options.provider)
  if (!provider) {
    const placeholder: DataProvider = {
      id: `${city.id}-bus-rt-unavailable`,
      cityId: city.id,
      operatorIds: city.operatorIds.slice(0, 1),
      modes: ['bus'],
      kind: 'gtfs_rt_vehicle_positions',
      access: 'public_remote',
      name: `${city.name} Live Bus Tracking`,
      endpoint: '',
      format: 'protobuf',
      attribution: 'Unavailable',
      isOfficial: false,
      isLiveSource: false,
      enabled: false,
    }
    const normalized: NormalizedVehicleFeed = createUnavailableTrackingResult(
      city.id,
      placeholder,
      `Live bus tracking is unavailable for ${city.name}.`,
      options.nowMs,
    )
    return { raw: { vehicles: [], timestamp: 0 }, normalized, latencyMs: 0 }
  }

  return fetchGtfsRealtimeFeed({
    city,
    provider,
    mode: 'bus',
    bounds: getCityBounds(city),
    signal: options.signal,
    cityEpoch: options.cityEpoch,
    getCurrentEpoch: options.getCurrentEpoch,
    fetchImpl: options.fetchImpl,
    nowMs: options.nowMs,
  })
}

/**
 * Backward-compatible wrapper returning `{ vehicles, timestamp }` for existing consumers.
 * Resolves the feed endpoint from the active city configuration (no hardcoded Bengaluru URL).
 */
export async function fetchVehicles(
  signal?: AbortSignal,
  options?: FetchVehiclesOptions,
): Promise<{ vehicles: Vehicle[]; timestamp: number }> {
  const city = options?.city ?? getDefaultCity()
  const provider = resolveLiveBusProvider(city, options?.provider)
  if (!provider) {
    throw new Error(`Live bus tracking is unavailable for ${city.name}.`)
  }
  const result = await fetchNormalizedVehicles({ ...options, city, provider, signal })
  return result.raw
}
