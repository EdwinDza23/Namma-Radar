import type { CityId, OperatorId, ProviderId, TransitMode } from './city.ts'

export type DataProviderKind =
  | 'gtfs_static'
  | 'gtfs_rt_vehicle_positions'
  | 'gtfs_rt_trip_updates'
  | 'gtfs_rt_alerts'
  | 'schedule_estimator'
  | 'fare_catalog'
  | 'planned_corridors'
  | 'infrastructure'
  | 'city_3d_tiles'
  | 'authorized_custom_api'

export type DataProviderAccess =
  | 'public_bundled'
  | 'public_remote'
  | 'community_hosted'
  | 'api_key_required'
  | 'partner_restricted'

export interface DataProvider {
  id: ProviderId
  cityId: CityId
  operatorIds: OperatorId[]
  modes: TransitMode[]
  kind: DataProviderKind
  access: DataProviderAccess
  name: string
  endpoint: string
  format: 'json' | 'packed_json' | 'protobuf' | 'binary_tiles'
  license?: string
  attribution: string
  isOfficial: boolean
  isLiveSource: boolean
  pollIntervalMs?: number
  staleAfterMs?: number
  freshThresholdMs?: number
  delayedThresholdMs?: number
  enabled: boolean
  lastVerifiedAt?: string
  notes?: string
}

export interface DataProviderHealth {
  providerId: ProviderId
  cityId: CityId
  status: 'idle' | 'loading' | 'ok' | 'delayed' | 'stale' | 'error' | 'unavailable'
  lastAttemptAtMs?: number
  lastSuccessAtMs?: number
  feedTimestampMs?: number
  recordCount?: number
  errorMessage?: string
}
