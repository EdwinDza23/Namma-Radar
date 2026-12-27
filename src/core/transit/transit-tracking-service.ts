import { isPointInBounds, isValidGeoPoint } from '../geo.ts'
import {
  classifyFreshness,
  makeCompositeKey,
  resolveIsLiveSource,
  type CityId,
  type DataFreshness,
  type DataProvider,
  type DataProviderHealth,
  type GeoBounds,
  type OperatorId,
  type ProviderMetadata,
  type TrackingSource,
  type TransitMode,
  type VehiclePosition,
} from '../models/index.ts'

export interface RawVehicleRecord {
  id: string
  routeId: string
  tripId?: string
  lat: number
  lon: number
  bearing?: number
  speedMps?: number
  /** Observed timestamp in Unix epoch milliseconds. */
  observedAtMs: number
  trackingSource?: TrackingSource
  operatorId?: OperatorId
}

export interface NormalizedVehicleFeed {
  cityId: CityId
  providerId: string
  mode: TransitMode
  trackingSource: TrackingSource
  isLiveSource: boolean
  feedTimestampMs: number
  receivedAtMs: number
  vehicles: VehiclePosition[]
  droppedOutOfBounds: number
  droppedInvalid: number
  metadata: ProviderMetadata
  health: DataProviderHealth
}

export interface NormalizeVehiclesOptions {
  cityId: CityId
  provider: DataProvider
  mode?: TransitMode
  defaultOperatorId?: OperatorId
  trackingSource?: TrackingSource
  feedTimestampMs: number
  receivedAtMs?: number
  bounds?: GeoBounds
  boundsMarginDeg?: number
}

/** Builds normalized `ProviderMetadata` provenance from a `DataProvider`. */
export function buildProviderMetadata(provider: DataProvider): ProviderMetadata {
  return {
    providerId: provider.id,
    sourceName: provider.name,
    sourceUrl: provider.endpoint,
    license: provider.license,
    lastVerifiedAt: provider.lastVerifiedAt,
    isOfficial: provider.isOfficial,
  }
}

/** Maps freshness + error state onto a provider health status. */
export function computeProviderHealth(params: {
  provider: DataProvider
  feedTimestampMs?: number
  receivedAtMs: number
  recordCount: number
  errorMessage?: string
}): DataProviderHealth {
  const { provider, feedTimestampMs, receivedAtMs, recordCount, errorMessage } = params
  if (!provider.enabled) {
    return {
      providerId: provider.id,
      cityId: provider.cityId,
      status: 'unavailable',
      lastAttemptAtMs: receivedAtMs,
      recordCount: 0,
      errorMessage: errorMessage ?? `${provider.name} is disabled.`,
    }
  }
  if (errorMessage) {
    return {
      providerId: provider.id,
      cityId: provider.cityId,
      status: 'error',
      lastAttemptAtMs: receivedAtMs,
      feedTimestampMs,
      recordCount,
      errorMessage,
    }
  }
  if (!feedTimestampMs) {
    return {
      providerId: provider.id,
      cityId: provider.cityId,
      status: 'stale',
      lastAttemptAtMs: receivedAtMs,
      recordCount,
      errorMessage: 'Feed did not include a valid timestamp.',
    }
  }
  const ageSec = (receivedAtMs - feedTimestampMs) / 1000
  const freshSec = (provider.freshThresholdMs ?? 90_000) / 1000
  const delayedSec = (provider.delayedThresholdMs ?? 180_000) / 1000
  const freshness = classifyFreshness(ageSec, freshSec, delayedSec)
  const status: DataProviderHealth['status'] =
    freshness === 'live' ? 'ok' : freshness === 'delayed' ? 'delayed' : 'stale'
  return {
    providerId: provider.id,
    cityId: provider.cityId,
    status,
    lastAttemptAtMs: receivedAtMs,
    lastSuccessAtMs: receivedAtMs,
    feedTimestampMs,
    recordCount,
  }
}

/**
 * Normalizes provider-specific vehicle records into shared `VehiclePosition` models.
 * Enforces:
 * - `resolveIsLiveSource(provider.isLiveSource, trackingSource)` invariant so scheduled/estimated
 *   positions can never be marked as genuine live GPS.
 * - Valid WGS84 coordinates and optional city bounds filtering.
 * - Collision-free composite vehicle keys (`cityId:operatorId:id`).
 */
export function normalizeVehiclePositions(
  records: readonly RawVehicleRecord[],
  options: NormalizeVehiclesOptions,
): NormalizedVehicleFeed {
  const {
    cityId,
    provider,
    mode = provider.modes[0] ?? 'bus',
    defaultOperatorId = provider.operatorIds[0] ?? provider.id,
    trackingSource: feedSource = provider.isLiveSource ? 'LIVE' : 'ESTIMATED',
    feedTimestampMs,
    receivedAtMs = Date.now(),
    bounds,
    boundsMarginDeg = 0.25,
  } = options

  const freshSec = (provider.freshThresholdMs ?? 90_000) / 1000
  const delayedSec = (provider.delayedThresholdMs ?? 180_000) / 1000
  const isFeedLive = resolveIsLiveSource(provider.enabled && provider.isLiveSource, feedSource)

  const vehicles: VehiclePosition[] = []
  let droppedInvalid = 0
  let droppedOutOfBounds = 0

  for (const record of records) {
    if (!record.id || !isValidGeoPoint({ lat: record.lat, lon: record.lon })) {
      droppedInvalid++
      continue
    }
    if (bounds && !isPointInBounds({ lat: record.lat, lon: record.lon }, bounds, boundsMarginDeg)) {
      droppedOutOfBounds++
      continue
    }

    const operatorId = record.operatorId ?? defaultOperatorId
    const rawSource: TrackingSource = record.trackingSource ?? feedSource
    const effectiveSource: TrackingSource =
      rawSource === 'LIVE' && !provider.isLiveSource ? 'ESTIMATED' : rawSource
    const isLiveSource = resolveIsLiveSource(
      provider.enabled && provider.isLiveSource,
      effectiveSource,
    )
    const observedAtMs =
      Number.isFinite(record.observedAtMs) && record.observedAtMs > 0
        ? record.observedAtMs
        : feedTimestampMs
    const ageSeconds = (receivedAtMs - observedAtMs) / 1000
    const freshness: DataFreshness = isLiveSource
      ? classifyFreshness(ageSeconds, freshSec, delayedSec)
      : 'unknown'

    vehicles.push({
      vehicleKey: makeCompositeKey(cityId, operatorId, record.id),
      cityId,
      operatorId,
      providerId: provider.id,
      mode,
      routeId: record.routeId,
      tripId: record.tripId,
      lat: record.lat,
      lon: record.lon,
      bearing: Number.isFinite(record.bearing) ? record.bearing : undefined,
      speedMps:
        record.speedMps !== undefined &&
        Number.isFinite(record.speedMps) &&
        record.speedMps >= 0 &&
        record.speedMps <= 45
          ? record.speedMps
          : undefined,
      observedAtMs,
      receivedAtMs,
      ageSeconds,
      freshness,
      trackingSource: effectiveSource,
      isLiveSource,
    })
  }

  return {
    cityId,
    providerId: provider.id,
    mode,
    trackingSource: isFeedLive ? 'LIVE' : feedSource === 'LIVE' ? 'ESTIMATED' : feedSource,
    isLiveSource: isFeedLive,
    feedTimestampMs,
    receivedAtMs,
    vehicles,
    droppedOutOfBounds,
    droppedInvalid,
    metadata: buildProviderMetadata(provider),
    health: computeProviderHealth({
      provider,
      feedTimestampMs,
      receivedAtMs,
      recordCount: vehicles.length,
    }),
  }
}

/** Filters vehicles to exclude stale or far-future GPS timestamps. */
export function filterFreshVehicles<T extends Pick<VehiclePosition, 'observedAtMs'>>(
  vehicles: readonly T[],
  options?: { nowMs?: number; staleAfterMs?: number; maxFutureSkewMs?: number },
): T[] {
  const nowMs = options?.nowMs ?? Date.now()
  const staleAfterMs = options?.staleAfterMs ?? 240_000
  const maxFutureSkewMs = options?.maxFutureSkewMs ?? 60_000
  return vehicles.filter(
    (vehicle) =>
      nowMs - vehicle.observedAtMs <= staleAfterMs &&
      vehicle.observedAtMs <= nowMs + maxFutureSkewMs,
  )
}

/** Builds an honest unavailable feed result without fabricating vehicle positions. */
export function createUnavailableTrackingResult(
  cityId: CityId,
  provider: DataProvider,
  reason?: string,
  receivedAtMs = Date.now(),
): NormalizedVehicleFeed {
  return {
    cityId,
    providerId: provider.id,
    mode: provider.modes[0] ?? 'bus',
    trackingSource: 'UNAVAILABLE',
    isLiveSource: false,
    feedTimestampMs: 0,
    receivedAtMs,
    vehicles: [],
    droppedOutOfBounds: 0,
    droppedInvalid: 0,
    metadata: buildProviderMetadata(provider),
    health: {
      providerId: provider.id,
      cityId,
      status: 'unavailable',
      lastAttemptAtMs: receivedAtMs,
      recordCount: 0,
      errorMessage: reason ?? `Live tracking is unavailable for ${cityId}.`,
    },
  }
}
