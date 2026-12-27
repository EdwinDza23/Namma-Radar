import type {
  CityId,
  DataFreshness,
  OperatorId,
  ProviderId,
  ProviderMetadata,
  TrackingSource,
  TransitMode,
} from './city.ts'

export type VehicleProgressStatus =
  | 'upcoming'
  | 'on_route'
  | 'approaching'
  | 'at_stop'
  | 'off_route'
  | 'reversing'
  | 'completed'
  | 'unknown'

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
  serviceClassId?: string
  headsign?: string
  trackingSource: TrackingSource
  status: VehicleProgressStatus
  isLiveSource: boolean
  provider: ProviderMetadata
}

export interface VehiclePosition {
  vehicleKey: string
  cityId: CityId
  operatorId: OperatorId
  providerId: ProviderId
  mode: TransitMode
  routeId: string
  tripId?: string
  lat: number
  lon: number
  bearing?: number
  speedMps?: number
  observedAtMs: number
  receivedAtMs: number
  ageSeconds: number
  freshness: DataFreshness
  trackingSource: TrackingSource
  isLiveSource: boolean
  currentStopId?: string
  nextStopId?: string
  nextStopDistanceMeters?: number
  progressPercentage?: number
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
