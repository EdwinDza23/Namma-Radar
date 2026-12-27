import { isPointInBounds, isValidGeoPoint } from '../../core/geo.ts'
import type {
  GeoBounds,
  OperatorId,
  VehicleOccupancyStatus,
  VehicleStopStatus,
} from '../../core/models/index.ts'
import type { Route } from '../../types.ts'

/**
 * Canonical future backend-proxy paths for authorized Mangaluru live vehicle feeds.
 * IMPORTANT: These are contract definitions only. Active `MANGALURU_FUTURE_PROVIDER_CONTRACTS`
 * keep `enabled: false`, `endpoint: ''`, and `auth.proxyPath: ''` until formal authorization
 * and server-side proxy deployments are verified.
 */
export const MANGALURU_PROXY_ROUTES = {
  mscl: '/api/proxy/mangaluru/mscl/vehicles',
  ksrtc: '/api/proxy/mangaluru/ksrtc/vehicles',
  chalo: '/api/proxy/mangaluru/chalo/vehicles',
} as const

/**
 * Required server-side environment variables for future authorized Mangaluru proxies.
 * Never prefix these with `VITE_` and never embed their values in frontend code or bundles.
 */
export const MANGALURU_PROXY_ENV_VARS = {
  mscl: {
    endpoint: 'MSCL_ICCC_UPSTREAM_URL',
    apiKey: 'MSCL_ICCC_API_KEY',
  },
  ksrtc: {
    endpoint: 'KSRTC_GTFS_RT_UPSTREAM_URL',
    token: 'KSRTC_GTFS_RT_TOKEN',
  },
  chalo: {
    endpoint: 'CHALO_PARTNER_UPSTREAM_URL',
    apiKey: 'CHALO_PARTNER_API_KEY',
  },
} as const

/**
 * AIS-140 / VLTD / driver / emergency / credential fields that any Mangaluru backend proxy
 * MUST strip before returning vehicle telemetry to public browser clients.
 */
export const MANGALURU_SENSITIVE_FIELD_DENYLIST = [
  'imei',
  'sim',
  'simNumber',
  'iccid',
  'msisdn',
  'phone',
  'mobile',
  'driverId',
  'driverName',
  'conductorId',
  'conductorName',
  'panic',
  'panicFlag',
  'emergency',
  'emergencyFlag',
  'sos',
  'alertFlag',
  'token',
  'apiKey',
  'api_key',
  'secret',
  'password',
  'authorization',
  'rawPayload',
] as const

/** Geographic envelope for Mangaluru urban/suburban live vehicle validation. */
export const MANGALURU_VALIDATION_BOUNDS: GeoBounds = {
  south: 12.68,
  west: 74.65,
  north: 13.15,
  east: 75.1,
}

/** Normalized, PII-stripped vehicle contract emitted by Mangaluru backend proxies. */
export interface MangaluruNormalizedProxyVehicle {
  vehicleId: string
  routeId: string
  tripId?: string
  operatorId: OperatorId
  label?: string
  licensePlate?: string
  lat: number
  lon: number
  bearing?: number
  speedMps?: number
  observedAtMs: number
  vehicleStatus?: VehicleStopStatus
  occupancyStatus?: VehicleOccupancyStatus
}

/** Top-level response contract matching `DEFAULT_REST_JSON_MAPPING`. */
export interface MangaluruNormalizedProxyPayload {
  providerId: string
  feedTimestampMs: number
  vehicles: MangaluruNormalizedProxyVehicle[]
  rejectedCount: number
  unmappedRouteCount: number
}

export type RouteMatchStatus = 'exact' | 'normalized_number' | 'unmapped'

export interface RouteMatchResult {
  routeId: string
  status: RouteMatchStatus
}

/** Normalizes a route number for matching (e.g. `"2-C"` -> `"2C"`, `"02 c"` -> `"2C"`). */
export function normalizeMangaluruRouteNumber(raw: string): string {
  const compact = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
  return compact.replace(/^0+(?=\d)/, '')
}

/**
 * Matches an upstream route identifier or number against the verified Mangaluru static catalog.
 * Returns `status: 'unmapped'` rather than guessing when no verified route matches.
 */
export function resolveMangaluruRouteId(
  upstreamRoute: string | undefined,
  routes: readonly Pick<Route, 'id' | 'number'>[],
): RouteMatchResult {
  const trimmed = upstreamRoute?.trim()
  if (!trimmed) return { routeId: '', status: 'unmapped' }

  const exact = routes.find((r) => r.id === trimmed || r.id.toLowerCase() === trimmed.toLowerCase())
  if (exact) return { routeId: exact.id, status: 'exact' }

  const normalized = normalizeMangaluruRouteNumber(trimmed)
  if (!normalized) return { routeId: '', status: 'unmapped' }

  const byNumber = routes.find((r) => normalizeMangaluruRouteNumber(r.number) === normalized)
  if (byNumber) return { routeId: byNumber.id, status: 'normalized_number' }

  return { routeId: '', status: 'unmapped' }
}

/**
 * Maps upstream agency/operator codes to canonical Mangaluru operator IDs.
 * Unknown operator labels default to the feed's fallback operator (never invented agencies).
 */
export function resolveMangaluruOperatorId(
  upstreamOperator: string | undefined,
  fallbackOperatorId: OperatorId = 'dk-private',
): OperatorId {
  const raw = upstreamOperator?.trim().toLowerCase() ?? ''
  if (!raw) return fallbackOperatorId
  if (raw.includes('ksrtc')) return 'ksrtc-mangaluru'
  if (
    raw.includes('dkboa') ||
    raw.includes('private') ||
    raw.includes('mscl') ||
    raw.includes('mangaluru-city') ||
    raw.includes('chalo') ||
    raw === 'dk-private'
  ) {
    return 'dk-private'
  }
  return fallbackOperatorId
}

export interface UpstreamVehicleInput {
  vehicleId?: string
  routeId?: string
  routeNumber?: string
  tripId?: string
  operatorId?: string
  agency?: string
  label?: string
  licensePlate?: string
  lat?: number
  lon?: number
  bearing?: number
  speedMps?: number
  speedKmh?: number
  observedAtMs?: number
  vehicleStatus?: VehicleStopStatus
  occupancyStatus?: VehicleOccupancyStatus
  /** Any extra upstream properties (e.g. AIS-140 PII/emergency metadata) are ignored and dropped. */
  [key: string]: unknown
}

export interface SanitizeProxyOptions {
  fallbackOperatorId: OperatorId
  routes: readonly Pick<Route, 'id' | 'number'>[]
  bounds?: GeoBounds
  boundsMarginDeg?: number
  nowMs?: number
  staleAfterMs?: number
  maxFutureSkewMs?: number
}

export interface SanitizeProxyResult {
  vehicle?: MangaluruNormalizedProxyVehicle
  routeMatchStatus?: RouteMatchStatus
  rejectReason?:
    | 'missing_vehicle_id'
    | 'invalid_coordinates'
    | 'out_of_bounds'
    | 'invalid_timestamp'
    | 'stale_timestamp'
    | 'future_timestamp'
}

/**
 * Allow-list sanitizer intended for backend proxy handlers handling authorized MSCL, KSRTC,
 * or Chalo feeds. Guarantees:
 * - No AIS-140 PII, driver info, panic/emergency flags, IMEI, SIM, or tokens leak into output.
 * - Coordinates are valid WGS84 points inside Mangaluru bounds.
 * - Timestamps are valid, non-stale, and not far in the future.
 * - Speeds are converted safely to m/s and dropped if outside [0, 45] m/s.
 */
export function sanitizeUpstreamVehicleForProxy(
  raw: UpstreamVehicleInput,
  options: SanitizeProxyOptions,
): SanitizeProxyResult {
  const vehicleId = typeof raw.vehicleId === 'string' ? raw.vehicleId.trim() : ''
  if (!vehicleId) return { rejectReason: 'missing_vehicle_id' }

  const lat = raw.lat
  const lon = raw.lon
  if (typeof lat !== 'number' || typeof lon !== 'number' || !isValidGeoPoint({ lat, lon })) {
    return { rejectReason: 'invalid_coordinates' }
  }

  const bounds = options.bounds ?? MANGALURU_VALIDATION_BOUNDS
  if (!isPointInBounds({ lat, lon }, bounds, options.boundsMarginDeg ?? 0.1)) {
    return { rejectReason: 'out_of_bounds' }
  }

  const observedAtMs = raw.observedAtMs
  if (typeof observedAtMs !== 'number' || !Number.isFinite(observedAtMs) || observedAtMs <= 0) {
    return { rejectReason: 'invalid_timestamp' }
  }

  const nowMs = options.nowMs ?? Date.now()
  const staleAfterMs = options.staleAfterMs ?? 240_000
  const maxFutureSkewMs = options.maxFutureSkewMs ?? 60_000
  if (nowMs - observedAtMs > staleAfterMs) {
    return { rejectReason: 'stale_timestamp' }
  }
  if (observedAtMs > nowMs + maxFutureSkewMs) {
    return { rejectReason: 'future_timestamp' }
  }

  const rawSpeed =
    typeof raw.speedMps === 'number' && Number.isFinite(raw.speedMps)
      ? raw.speedMps
      : typeof raw.speedKmh === 'number' && Number.isFinite(raw.speedKmh)
        ? raw.speedKmh / 3.6
        : undefined
  const speedMps = rawSpeed !== undefined && rawSpeed >= 0 && rawSpeed <= 45 ? rawSpeed : undefined

  const bearing =
    typeof raw.bearing === 'number' && Number.isFinite(raw.bearing)
      ? ((raw.bearing % 360) + 360) % 360
      : undefined

  const routeMatch = resolveMangaluruRouteId(raw.routeId ?? raw.routeNumber, options.routes)
  const operatorId = resolveMangaluruOperatorId(
    raw.operatorId ?? raw.agency,
    options.fallbackOperatorId,
  )

  // Explicit allow-list object guarantees zero leakage of PII, credentials, or emergency flags.
  const vehicle: MangaluruNormalizedProxyVehicle = {
    vehicleId,
    routeId: routeMatch.routeId,
    operatorId,
    lat,
    lon,
    observedAtMs,
    ...(typeof raw.tripId === 'string' && raw.tripId.trim() ? { tripId: raw.tripId.trim() } : {}),
    ...(typeof raw.label === 'string' && raw.label.trim() ? { label: raw.label.trim() } : {}),
    ...(typeof raw.licensePlate === 'string' && raw.licensePlate.trim()
      ? { licensePlate: raw.licensePlate.trim() }
      : {}),
    ...(bearing !== undefined ? { bearing } : {}),
    ...(speedMps !== undefined ? { speedMps } : {}),
    ...(raw.vehicleStatus ? { vehicleStatus: raw.vehicleStatus } : {}),
    ...(raw.occupancyStatus ? { occupancyStatus: raw.occupancyStatus } : {}),
  }

  return { vehicle, routeMatchStatus: routeMatch.status }
}
