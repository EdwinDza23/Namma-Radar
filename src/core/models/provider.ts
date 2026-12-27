import type {
  CityId,
  OperatorId,
  ProviderId,
  TransitMode,
} from './city.ts'
import type { TrackingFreshnessState } from './realtime.ts'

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

export type DataProviderTransport = 'polling' | 'streaming' | 'static'

export type ProviderConnectivity = 'connected' | 'degraded' | 'disconnected' | 'unavailable'

export interface ProviderAuthConfig {
  /** Authentication mechanism required by the upstream feed (never embeds secret values). */
  type: 'none' | 'api_key_header' | 'bearer_token' | 'backend_proxy'
  /** Name of the server-side environment variable or proxy route — never a raw credential. */
  envKeyHint?: string
  /** Relative or HTTPS backend proxy path used so credentials never reach the browser. */
  proxyPath?: string
}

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
  transport?: DataProviderTransport
  auth?: ProviderAuthConfig
  pollIntervalMs?: number
  staleAfterMs?: number
  freshThresholdMs?: number
  delayedThresholdMs?: number
  /** Per-request abort timeout in milliseconds. */
  timeoutMs?: number
  /** Maximum retry attempts for transient network/5xx errors. */
  maxRetries?: number
  /** Base exponential backoff delay in milliseconds. */
  retryBaseDelayMs?: number
  /** Cap for exponential backoff delay in milliseconds. */
  retryMaxDelayMs?: number
  /** Minimum interval between outbound requests for rate-limit compliance. */
  rateLimitMinIntervalMs?: number
  enabled: boolean
  lastVerifiedAt?: string
  notes?: string
}

export interface TrackingStateCounts {
  LIVE: number
  STALE: number
  ESTIMATED: number
  SCHEDULED: number
  UNAVAILABLE: number
}

export function createEmptyTrackingStateCounts(): TrackingStateCounts {
  return {
    LIVE: 0,
    STALE: 0,
    ESTIMATED: 0,
    SCHEDULED: 0,
    UNAVAILABLE: 0,
  }
}

export interface DataProviderHealth {
  providerId: ProviderId
  cityId: CityId
  status: 'idle' | 'loading' | 'ok' | 'delayed' | 'stale' | 'error' | 'unavailable'
  connectivity?: ProviderConnectivity
  trackingState?: TrackingFreshnessState
  lastAttemptAtMs?: number
  lastSuccessAtMs?: number
  feedTimestampMs?: number
  lastVehicleGpsAtMs?: number
  recordCount?: number
  countsByState?: TrackingStateCounts
  latencyMs?: number
  successCount?: number
  failedRequestCount?: number
  consecutiveFailures?: number
  backoffUntilMs?: number
  errorMessage?: string
}
