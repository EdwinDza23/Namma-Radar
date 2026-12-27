import type {
  CityId,
  DataFreshness,
  OperatorId,
  ProviderId,
  ProviderMetadata,
  TrackingSource,
  TransitMode,
} from './city.ts'

/** Consistent cross-city freshness & provenance state exposed to UI and health monitoring. */
export type TrackingFreshnessState = 'LIVE' | 'STALE' | 'ESTIMATED' | 'SCHEDULED' | 'UNAVAILABLE'

export type VehicleProgressStatus =
  | 'upcoming'
  | 'on_route'
  | 'approaching'
  | 'at_stop'
  | 'off_route'
  | 'reversing'
  | 'completed'
  | 'unknown'

/** GTFS-RT VehicleStopStatus-compatible enum values. */
export type VehicleStopStatus = 'INCOMING_AT' | 'STOPPED_AT' | 'IN_TRANSIT_TO'

/** GTFS-RT OccupancyStatus-compatible enum values. */
export type VehicleOccupancyStatus =
  | 'EMPTY'
  | 'MANY_SEATS_AVAILABLE'
  | 'FEW_SEATS_AVAILABLE'
  | 'STANDING_ROOM_ONLY'
  | 'CRUSHED_STANDING_ROOM_ONLY'
  | 'FULL'
  | 'NOT_ACCEPTING_PASSENGERS'
  | 'NO_DATA_AVAILABLE'
  | 'NOT_BOARDABLE'

export interface TransitVehicle {
  id: string
  key: string
  cityId: CityId
  operatorId: OperatorId
  mode: TransitMode
  routeId: string
  tripId?: string
  patternId?: string
  label?: string
  licensePlate?: string
  serviceClassId?: string
  headsign?: string
  trackingSource: TrackingSource
  trackingState: TrackingFreshnessState
  status: VehicleProgressStatus
  vehicleStatus?: VehicleStopStatus
  occupancyStatus?: VehicleOccupancyStatus
  isLiveSource: boolean
  provider: ProviderMetadata
}

export interface VehiclePosition {
  vehicleKey: string
  vehicleId: string
  cityId: CityId
  operatorId: OperatorId
  providerId: ProviderId
  mode: TransitMode
  routeId: string
  tripId?: string
  label?: string
  licensePlate?: string
  lat: number
  lon: number
  bearing?: number
  speedMps?: number
  observedAtMs: number
  receivedAtMs: number
  ageSeconds: number
  freshness: DataFreshness
  trackingState: TrackingFreshnessState
  trackingSource: TrackingSource
  isLiveSource: boolean
  vehicleStatus?: VehicleStopStatus
  occupancyStatus?: VehicleOccupancyStatus
  currentStopSequence?: number
  currentStopId?: string
  nextStopId?: string
  nextStopDistanceMeters?: number
  progressPercentage?: number
  sourceAttribution?: string
  rawConfidence?: 'high' | 'medium' | 'low'
}

/**
 * Enforces the multi-city provenance invariant: a record may report `isLiveSource: true`
 * only when backed by an enabled live provider and tagged `trackingSource: 'LIVE'`.
 */
export function resolveIsLiveSource(
  providerIsLive: boolean,
  trackingSource: TrackingSource,
): boolean {
  return providerIsLive && trackingSource === 'LIVE'
}

export function classifyFreshness(
  ageSeconds: number,
  freshThresholdSec = 90,
  delayedThresholdSec = 180,
): DataFreshness {
  if (!Number.isFinite(ageSeconds) || ageSeconds < -60) return 'unknown'
  if (ageSeconds <= freshThresholdSec) return 'live'
  if (ageSeconds <= delayedThresholdSec) return 'delayed'
  return 'stale'
}

/**
 * Maps provider provenance, tracking source, and GPS freshness onto one of the five
 * canonical tracking states (`LIVE`, `STALE`, `ESTIMATED`, `SCHEDULED`, `UNAVAILABLE`).
 * Never maps scheduled or estimated data to `LIVE`.
 */
export function resolveTrackingFreshnessState(params: {
  isLiveSource: boolean
  trackingSource: TrackingSource
  freshness: DataFreshness
}): TrackingFreshnessState {
  const { isLiveSource, trackingSource, freshness } = params
  if (trackingSource === 'UNAVAILABLE') return 'UNAVAILABLE'
  if (trackingSource === 'SCHEDULED') return 'SCHEDULED'
  if (trackingSource === 'ESTIMATED' || !isLiveSource) return 'ESTIMATED'
  if (freshness === 'live' || freshness === 'delayed') return 'LIVE'
  if (freshness === 'stale') return 'STALE'
  return 'UNAVAILABLE'
}

/** Human-readable occupancy label for vehicle details panels. */
export function formatOccupancyStatus(status: VehicleOccupancyStatus | undefined): string | undefined {
  switch (status) {
    case 'EMPTY':
      return 'Empty'
    case 'MANY_SEATS_AVAILABLE':
      return 'Many seats available'
    case 'FEW_SEATS_AVAILABLE':
      return 'Few seats available'
    case 'STANDING_ROOM_ONLY':
      return 'Standing room only'
    case 'CRUSHED_STANDING_ROOM_ONLY':
      return 'Very crowded'
    case 'FULL':
      return 'Full'
    case 'NOT_ACCEPTING_PASSENGERS':
      return 'Not accepting passengers'
    case 'NOT_BOARDABLE':
      return 'Not boardable'
    case 'NO_DATA_AVAILABLE':
    default:
      return undefined
  }
}

/** Human-readable stop status label for vehicle details panels. */
export function formatVehicleStopStatus(status: VehicleStopStatus | undefined): string | undefined {
  switch (status) {
    case 'INCOMING_AT':
      return 'Arriving at stop'
    case 'STOPPED_AT':
      return 'Stopped at stop'
    case 'IN_TRANSIT_TO':
      return 'In transit'
    default:
      return undefined
  }
}
