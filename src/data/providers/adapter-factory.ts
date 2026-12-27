import type { City, DataProvider, GeoBounds } from '../../core/models/index.ts'
import { buildProviderMetadata, createUnavailableTrackingResult } from '../../core/transit/index.ts'
import { createGtfsRealtimeAdapter } from './gtfs-realtime-provider.ts'
import type { LiveTrackingProviderAdapter, ProviderPolicyState } from './provider-contract.ts'
import {
  createRestJsonProviderAdapter,
  type RestJsonFieldMapping,
} from './rest-json-provider.ts'

/**
 * Default declarative field mapping for authorized backend-proxy REST/JSON feeds.
 * Backend proxies normalize vendor-specific telemetry (MSCL ICCC, KSRTC, Chalo, etc.)
 * into this PII-stripped schema before returning responses to the browser.
 */
export const DEFAULT_REST_JSON_MAPPING: RestJsonFieldMapping = {
  vehiclesPath: 'vehicles',
  feedTimestampPath: 'feedTimestampMs',
  idField: 'vehicleId',
  routeIdField: 'routeId',
  tripIdField: 'tripId',
  operatorIdField: 'operatorId',
  labelField: 'label',
  licensePlateField: 'licensePlate',
  latField: 'lat',
  lonField: 'lon',
  bearingField: 'bearing',
  speedField: 'speedMps',
  speedUnit: 'mps',
  timestampField: 'observedAtMs',
  timestampFormat: 'auto',
  vehicleStatusField: 'vehicleStatus',
  occupancyStatusField: 'occupancyStatus',
}

export interface CreateLiveTrackingAdapterParams {
  city: City
  provider: DataProvider
  bounds?: GeoBounds
  fetchImpl?: typeof fetch
  policyState?: ProviderPolicyState
  /** Optional provider-specific REST/JSON field mapping overriding `DEFAULT_REST_JSON_MAPPING`. */
  restMapping?: RestJsonFieldMapping
}

function createUnsupportedAdapter(city: City, provider: DataProvider): LiveTrackingProviderAdapter {
  const reason = `Unsupported live feed format "${provider.format}" for provider "${provider.name}".`
  return {
    provider,
    metadata: buildProviderMetadata(provider),
    supportsStreaming: false,
    isConfigured: () => false,
    fetchFeed: async (callOptions) => ({
      normalized: createUnavailableTrackingResult(city.id, provider, reason, callOptions?.nowMs),
      latencyMs: 0,
    }),
  }
}

/**
 * Dispatches a `DataProvider` to the matching live tracking adapter based on its configured
 * `format` and `kind`:
 * - `'protobuf'` (or `gtfs_rt_vehicle_positions` without `'json'`) -> GTFS-Realtime protobuf adapter
 * - `'json'` (or `authorized_custom_api` with `'json'`) -> REST/JSON proxy adapter
 * - Anything else -> zero-request unavailable adapter
 */
export function createLiveTrackingAdapter(
  params: CreateLiveTrackingAdapterParams,
): LiveTrackingProviderAdapter {
  const { city, provider, bounds, fetchImpl, policyState, restMapping } = params

  if (provider.format === 'json') {
    return createRestJsonProviderAdapter({
      city,
      provider,
      mapping: restMapping ?? DEFAULT_REST_JSON_MAPPING,
      bounds,
      fetchImpl,
      policyState,
    })
  }

  if (provider.format === 'protobuf' || provider.kind === 'gtfs_rt_vehicle_positions') {
    return createGtfsRealtimeAdapter({
      city,
      provider,
      bounds,
      fetchImpl,
      policyState,
    })
  }

  if (provider.kind === 'authorized_custom_api') {
    return createRestJsonProviderAdapter({
      city,
      provider,
      mapping: restMapping ?? DEFAULT_REST_JSON_MAPPING,
      bounds,
      fetchImpl,
      policyState,
    })
  }

  return createUnsupportedAdapter(city, provider)
}
