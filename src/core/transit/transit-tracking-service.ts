import { isPointInBounds, isValidGeoPoint } from '../geo.ts'
import {
  classifyFreshness,
  createEmptyTrackingStateCounts,
  makeCompositeKey,
  resolveIsLiveSource,
  resolveTrackingFreshnessState,
  type CityId,
  type DataFreshness,
  type DataProvider,
  type DataProviderHealth,
  type GeoBounds,
  type OperatorId,
  type ProviderConnectivity,
  type ProviderMetadata,
  type TrackingFreshnessState,
  type TrackingSource,
  type TrackingStateCounts,
  type TransitMode,
  type VehicleOccupancyStatus,
  type VehiclePosition,
  type VehicleStopStatus,
} from '../models/index.ts'

export interface RawVehicleRecord {
  id: string
  routeId: string
  tripId?: string
  label?: string
  licensePlate?: string
  lat: number
  lon: number
  bearing?: number
  speedMps?: number
  /** Observed timestamp in Unix epoch milliseconds. */
  observedAtMs: number
  trackingSource?: TrackingSource
  operatorId?: OperatorId
  vehicleStatus?: VehicleStopStatus
  occupancyStatus?: VehicleOccupancyStatus
  currentStopSequence?: number
  currentStopId?: string
}

export interface NormalizedVehicleFeed {
  cityId: CityId
  providerId: string
  mode: TransitMode
  trackingSource: TrackingSource
  trackingState: TrackingFreshnessState
  isLiveSource: boolean
  feedTimestampMs: number
  receivedAtMs: number
  vehicles: VehiclePosition[]
  countsByState: TrackingStateCounts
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
  latencyMs?: number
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

/** Counts normalized vehicles by canonical tracking state (`LIVE`, `STALE`, `ESTIMATED`, `SCHEDULED`, `UNAVAILABLE`). */
export function countVehiclesByState(
  vehicles: readonly Pick<VehiclePosition, 'trackingState'>[],
): TrackingStateCounts {
  const counts = createEmptyTrackingStateCounts()
  for (const vehicle of vehicles) {
    counts[vehicle.trackingState]++
  }
  return counts
}

/** Maps freshness + error state onto a provider health status and connectivity flag. */
export function computeProviderHealth(params: {
  provider: DataProvider
  feedTimestampMs?: number
  lastVehicleGpsAtMs?: number
  receivedAtMs: number
  recordCount: number
  countsByState?: TrackingStateCounts
  latencyMs?: number
  successCount?: number
  failedRequestCount?: number
  consecutiveFailures?: number
  backoffUntilMs?: number
  errorMessage?: string
}): DataProviderHealth {
  const {
    provider,
    feedTimestampMs,
    lastVehicleGpsAtMs,
    receivedAtMs,
    recordCount,
    countsByState,
    latencyMs,
    successCount,
    failedRequestCount,
    consecutiveFailures,
    backoffUntilMs,
    errorMessage,
  } = params
  if (!provider.enabled) {
    return {
      providerId: provider.id,
      cityId: provider.cityId,
      status: 'unavailable',
      connectivity: 'unavailable',
      trackingState: 'UNAVAILABLE',
      lastAttemptAtMs: receivedAtMs,
      recordCount: 0,
      countsByState: createEmptyTrackingStateCounts(),
      errorMessage: errorMessage ?? `${provider.name} is disabled.`,
    }
  }
  if (errorMessage) {
    return {
      providerId: provider.id,
      cityId: provider.cityId,
      status: 'error',
      connectivity: 'disconnected',
      trackingState: provider.isLiveSource ? 'STALE' : 'UNAVAILABLE',
      lastAttemptAtMs: receivedAtMs,
      feedTimestampMs,
      lastVehicleGpsAtMs,
      recordCount,
      countsByState,
      latencyMs,
      successCount,
      failedRequestCount,
      consecutiveFailures,
      backoffUntilMs,
      errorMessage,
    }
  }
  if (!feedTimestampMs) {
    return {
      providerId: provider.id,
      cityId: provider.cityId,
      status: 'stale',
      connectivity: 'degraded',
      trackingState: provider.isLiveSource ? 'STALE' : 'ESTIMATED',
      lastAttemptAtMs: receivedAtMs,
      recordCount,
      countsByState,
      latencyMs,
      successCount,
      failedRequestCount,
      consecutiveFailures,
      backoffUntilMs,
      errorMessage: 'Feed did not include a valid timestamp.',
    }
  }
  const ageSec = (receivedAtMs - feedTimestampMs) / 1000
  const freshSec = (provider.freshThresholdMs ?? 90_000) / 1000
  const delayedSec = (provider.delayedThresholdMs ?? 180_000) / 1000
  const freshness = classifyFreshness(ageSec, freshSec, delayedSec)
  const status: DataProviderHealth['status'] =
    freshness === 'live' ? 'ok' : freshness === 'delayed' ? 'delayed' : 'stale'
  const connectivity: ProviderConnectivity =
    freshness === 'live' ? 'connected' : 'degraded'
  const trackingState: TrackingFreshnessState = provider.isLiveSource
    ? freshness === 'stale'
      ? 'STALE'
      : 'LIVE'
    : 'ESTIMATED'
  return {
    providerId: provider.id,
    cityId: provider.cityId,
    status,
    connectivity,
    trackingState,
    lastAttemptAtMs: receivedAtMs,
    lastSuccessAtMs: receivedAtMs,
    feedTimestampMs,
    lastVehicleGpsAtMs,
    recordCount,
    countsByState,
    latencyMs,
    successCount,
    failedRequestCount,
    consecutiveFailures: consecutiveFailures ?? 0,
    backoffUntilMs,
  }
}

/**
 * Normalizes provider-specific vehicle records into shared `VehiclePosition` models.
 * Enforces:
 * - `resolveIsLiveSource(provider.isLiveSource, trackingSource)` invariant so scheduled/estimated
 *   positions can never be marked as genuine live GPS.
 * - Valid WGS84 coordinates, sane headings [0, 360), sane speeds [0, 45] m/s, and optional city bounds filtering.
 * - Collision-free composite vehicle keys (`cityId:operatorId:id`).
 * - Canonical `trackingState` (`LIVE | STALE | ESTIMATED | SCHEDULED | UNAVAILABLE`).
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
    latencyMs,
  } = options

  const freshSec = (provider.freshThresholdMs ?? 90_000) / 1000
  const delayedSec = (provider.delayedThresholdMs ?? 180_000) / 1000
  const isFeedLive = resolveIsLiveSource(provider.enabled && provider.isLiveSource, feedSource)

  const vehicles: VehiclePosition[] = []
  let droppedInvalid = 0
  let droppedOutOfBounds = 0
  let latestVehicleGpsMs = 0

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
    if (observedAtMs > latestVehicleGpsMs) latestVehicleGpsMs = observedAtMs
    const ageSeconds = (receivedAtMs - observedAtMs) / 1000
    const freshness: DataFreshness = isLiveSource
      ? classifyFreshness(ageSeconds, freshSec, delayedSec)
      : 'unknown'
    const trackingState = resolveTrackingFreshnessState({
      isLiveSource,
      trackingSource: effectiveSource,
      freshness,
    })

    const normalizedBearing =
      record.bearing !== undefined && Number.isFinite(record.bearing)
        ? ((record.bearing % 360) + 360) % 360
        : undefined

    vehicles.push({
      vehicleKey: makeCompositeKey(cityId, operatorId, record.id),
      vehicleId: record.id,
      cityId,
      operatorId,
      providerId: provider.id,
      mode,
      routeId: record.routeId,
      tripId: record.tripId,
      label: record.label,
      licensePlate: record.licensePlate,
      lat: record.lat,
      lon: record.lon,
      bearing: normalizedBearing,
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
      trackingState,
      trackingSource: effectiveSource,
      isLiveSource,
      vehicleStatus: record.vehicleStatus,
      occupancyStatus: record.occupancyStatus,
      currentStopSequence:
        record.currentStopSequence !== undefined &&
        Number.isFinite(record.currentStopSequence) &&
        record.currentStopSequence >= 0
          ? record.currentStopSequence
          : undefined,
      currentStopId: record.currentStopId,
      sourceAttribution: provider.attribution,
    })
  }

  const countsByState = countVehiclesByState(vehicles)
  const effectiveFeedSource: TrackingSource = isFeedLive
    ? 'LIVE'
    : feedSource === 'LIVE'
      ? 'ESTIMATED'
      : feedSource
  const feedAgeSec = (receivedAtMs - feedTimestampMs) / 1000
  const feedFreshness = isFeedLive ? classifyFreshness(feedAgeSec, freshSec, delayedSec) : 'unknown'
  const feedTrackingState = resolveTrackingFreshnessState({
    isLiveSource: isFeedLive,
    trackingSource: effectiveFeedSource,
    freshness: feedFreshness,
  })

  return {
    cityId,
    providerId: provider.id,
    mode,
    trackingSource: effectiveFeedSource,
    trackingState: feedTrackingState,
    isLiveSource: isFeedLive,
    feedTimestampMs,
    receivedAtMs,
    vehicles,
    countsByState,
    droppedOutOfBounds,
    droppedInvalid,
    metadata: buildProviderMetadata(provider),
    health: computeProviderHealth({
      provider,
      feedTimestampMs,
      lastVehicleGpsAtMs: latestVehicleGpsMs || undefined,
      receivedAtMs,
      recordCount: vehicles.length,
      countsByState,
      latencyMs,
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

/**
 * Re-evaluates freshness states for a fleet as wall-clock time advances between polls.
 * Used to de-emphasize vehicles whose GPS updates have stopped without waiting for a network poll.
 */
export function reclassifyVehicleFreshness(
  vehicles: readonly VehiclePosition[],
  nowMs: number,
  thresholds?: { freshThresholdMs?: number; delayedThresholdMs?: number },
): VehiclePosition[] {
  const freshSec = (thresholds?.freshThresholdMs ?? 90_000) / 1000
  const delayedSec = (thresholds?.delayedThresholdMs ?? 180_000) / 1000
  return vehicles.map((vehicle) => {
    if (!vehicle.isLiveSource) return vehicle
    const ageSeconds = (nowMs - vehicle.observedAtMs) / 1000
    const freshness = classifyFreshness(ageSeconds, freshSec, delayedSec)
    const trackingState = resolveTrackingFreshnessState({
      isLiveSource: vehicle.isLiveSource,
      trackingSource: vehicle.trackingSource,
      freshness,
    })
    return { ...vehicle, ageSeconds, freshness, trackingState }
  })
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
    trackingState: 'UNAVAILABLE',
    isLiveSource: false,
    feedTimestampMs: 0,
    receivedAtMs,
    vehicles: [],
    countsByState: createEmptyTrackingStateCounts(),
    droppedOutOfBounds: 0,
    droppedInvalid: 0,
    metadata: buildProviderMetadata(provider),
    health: {
      providerId: provider.id,
      cityId,
      status: 'unavailable',
      connectivity: 'unavailable',
      trackingState: 'UNAVAILABLE',
      lastAttemptAtMs: receivedAtMs,
      recordCount: 0,
      countsByState: createEmptyTrackingStateCounts(),
      errorMessage: reason ?? `Live tracking is unavailable for ${cityId}.`,
    },
  }
}
