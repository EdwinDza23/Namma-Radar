import type {
  City,
  DataProvider,
  GeoBounds,
  TransitMode,
  VehicleOccupancyStatus,
  VehicleStopStatus,
} from '../../core/models/index.ts'
import {
  buildProviderMetadata,
  createUnavailableTrackingResult,
  normalizeVehiclePositions,
  type NormalizedVehicleFeed,
  type RawVehicleRecord,
} from '../../core/transit/index.ts'
import {
  executeWithProviderPolicy,
  HttpStatusError,
  resolveProviderEndpoint,
  validateProviderSecurity,
  type AdapterCallOptions,
  type AdapterFeedResult,
  type LiveTrackingProviderAdapter,
  type ProviderPolicyState,
} from './provider-contract.ts'

/**
 * Field mapping specification for documented, authorized REST/JSON GPS feeds
 * (e.g. future municipal ICCC, KSRTC, or partner endpoints routed through a backend proxy).
 * Uses dot-notation paths so new providers are configured declaratively without code forks.
 */
export interface RestJsonFieldMapping {
  /** Path to the array of vehicle objects (omit if root payload is already an array). */
  vehiclesPath?: string
  /** Optional path to feed-level timestamp (Unix ms, Unix sec, or ISO-8601 string). */
  feedTimestampPath?: string
  /** Field path for unique vehicle ID within each vehicle item. */
  idField: string
  /** Field path for route identifier. */
  routeIdField: string
  /** Optional field path for trip identifier. */
  tripIdField?: string
  /** Optional field path for operator identifier (supports multi-operator feeds). */
  operatorIdField?: string
  /** Optional field path for human-readable label. */
  labelField?: string
  /** Optional field path for registration / license plate. */
  licensePlateField?: string
  /** Field path for WGS84 latitude. */
  latField: string
  /** Field path for WGS84 longitude. */
  lonField: string
  /** Optional field path for compass bearing (degrees). */
  bearingField?: string
  /** Optional field path for speed. */
  speedField?: string
  /** Unit of the upstream speed field. Defaults to `'mps'`. */
  speedUnit?: 'mps' | 'kmh'
  /** Optional field path for per-vehicle GPS timestamp. */
  timestampField?: string
  /** Format of upstream timestamps. Defaults to `'auto'`. */
  timestampFormat?: 'auto' | 'epoch_ms' | 'epoch_sec' | 'iso'
  /** Optional field path for stop status. */
  vehicleStatusField?: string
  /** Optional field path for occupancy status. */
  occupancyStatusField?: string
}

export interface RestJsonProviderConfig {
  city: City
  provider: DataProvider
  mapping: RestJsonFieldMapping
  mode?: TransitMode
  bounds?: GeoBounds
  boundsMarginDeg?: number
  fetchImpl?: typeof fetch
  policyState?: ProviderPolicyState
}

function readPath(obj: unknown, path: string | undefined): unknown {
  if (!path || obj === null || obj === undefined) return undefined
  const parts = path.split('.')
  let current: unknown = obj
  for (const part of parts) {
    if (typeof current !== 'object' || current === null) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

function toStringOrUndefined(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed ? trimmed : undefined
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

function parseTimestampMs(
  value: unknown,
  format: RestJsonFieldMapping['timestampFormat'] = 'auto',
): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (format === 'iso' || (format === 'auto' && typeof value === 'string' && /[-T:]/.test(value))) {
    const parsed = Date.parse(String(value))
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
  }
  const num = toNumber(value)
  if (num === undefined || num <= 0) return undefined
  if (format === 'epoch_ms') return num
  if (format === 'epoch_sec') return num * 1000
  // auto heuristic: epoch seconds < 1e12, epoch milliseconds >= 1e12
  return num >= 1_000_000_000_000 ? num : num * 1000
}

function parseStopStatus(value: unknown): VehicleStopStatus | undefined {
  const s = toStringOrUndefined(value)?.toUpperCase()
  if (s === 'INCOMING_AT' || s === 'STOPPED_AT' || s === 'IN_TRANSIT_TO') return s
  return undefined
}

function parseOccupancy(value: unknown): VehicleOccupancyStatus | undefined {
  const s = toStringOrUndefined(value)?.toUpperCase()
  switch (s) {
    case 'EMPTY':
    case 'MANY_SEATS_AVAILABLE':
    case 'FEW_SEATS_AVAILABLE':
    case 'STANDING_ROOM_ONLY':
    case 'CRUSHED_STANDING_ROOM_ONLY':
    case 'FULL':
    case 'NOT_ACCEPTING_PASSENGERS':
    case 'NO_DATA_AVAILABLE':
    case 'NOT_BOARDABLE':
      return s
    default:
      return undefined
  }
}

/**
 * Decodes an authorized REST/JSON GPS payload into provider-agnostic `RawVehicleRecord[]`
 * using declarative field mapping.
 */
export function decodeRestJsonVehiclePayload(
  payload: unknown,
  mapping: RestJsonFieldMapping,
  defaultOperatorId?: string,
): { records: RawVehicleRecord[]; feedTimestampMs?: number } {
  const rawList = mapping.vehiclesPath ? readPath(payload, mapping.vehiclesPath) : payload
  const feedTimestampMs = parseTimestampMs(
    readPath(payload, mapping.feedTimestampPath),
    mapping.timestampFormat,
  )
  if (!Array.isArray(rawList)) {
    return { records: [], feedTimestampMs }
  }

  const speedUnit = mapping.speedUnit ?? 'mps'
  const records: RawVehicleRecord[] = []
  let maxItemTs = 0

  for (const item of rawList) {
    const id = toStringOrUndefined(readPath(item, mapping.idField))
    const routeId = toStringOrUndefined(readPath(item, mapping.routeIdField)) ?? ''
    const lat = toNumber(readPath(item, mapping.latField))
    const lon = toNumber(readPath(item, mapping.lonField))
    if (!id || lat === undefined || lon === undefined) continue

    const rawSpeed = toNumber(readPath(item, mapping.speedField))
    const speedMps =
      rawSpeed === undefined ? undefined : speedUnit === 'kmh' ? rawSpeed / 3.6 : rawSpeed
    const itemTs = parseTimestampMs(
      readPath(item, mapping.timestampField),
      mapping.timestampFormat,
    )
    if (itemTs && itemTs > maxItemTs) maxItemTs = itemTs

    records.push({
      id,
      routeId,
      tripId: toStringOrUndefined(readPath(item, mapping.tripIdField)),
      operatorId: toStringOrUndefined(readPath(item, mapping.operatorIdField)) ?? defaultOperatorId,
      label: toStringOrUndefined(readPath(item, mapping.labelField)),
      licensePlate: toStringOrUndefined(readPath(item, mapping.licensePlateField)),
      lat,
      lon,
      bearing: toNumber(readPath(item, mapping.bearingField)),
      speedMps,
      observedAtMs: itemTs ?? feedTimestampMs ?? 0,
      vehicleStatus: parseStopStatus(readPath(item, mapping.vehicleStatusField)),
      occupancyStatus: parseOccupancy(readPath(item, mapping.occupancyStatusField)),
    })
  }

  return {
    records,
    feedTimestampMs: feedTimestampMs ?? (maxItemTs || undefined),
  }
}

/**
 * Creates a provider-independent REST/JSON live tracking adapter.
 * Strictly honors `provider.enabled`, `provider.isLiveSource`, and backend-proxy credential rules.
 * Never issues network calls when disabled or unconfigured.
 */
export function createRestJsonProviderAdapter(
  config: RestJsonProviderConfig,
): LiveTrackingProviderAdapter {
  const { city, provider, mapping, mode, bounds, boundsMarginDeg, fetchImpl, policyState } = config
  const endpoint = resolveProviderEndpoint(provider)

  const isConfigured = (): boolean =>
    Boolean(
      provider.enabled &&
        provider.isLiveSource &&
        endpoint &&
        !validateProviderSecurity(provider),
    )

  const fetchFeed = async (callOptions?: AdapterCallOptions): Promise<AdapterFeedResult> => {
    const nowMs = callOptions?.nowMs ?? Date.now()
    const securityError = validateProviderSecurity(provider)
    if (!provider.enabled || !provider.isLiveSource || !endpoint || securityError) {
      const normalized: NormalizedVehicleFeed = createUnavailableTrackingResult(
        city.id,
        provider,
        securityError ?? `Live provider "${provider.name}" is unavailable or not configured for ${city.name}.`,
        nowMs,
      )
      return { normalized, latencyMs: 0 }
    }

    const fetcher = callOptions?.fetchImpl ?? fetchImpl ?? fetch
    const { result: payload, latencyMs } = await executeWithProviderPolicy(
      async (attemptSignal) => {
        const response = await fetcher(endpoint, {
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: attemptSignal,
        })
        if (!response.ok) {
          const retryAfterHeader = response.headers?.get?.('Retry-After')
          const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN
          throw new HttpStatusError(
            response.status,
            `${provider.name} returned HTTP ${response.status}`,
            Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : undefined,
          )
        }
        return response.json() as Promise<unknown>
      },
      {
        provider,
        policyState,
        signal: callOptions?.signal,
        cityEpoch: callOptions?.cityEpoch,
        getCurrentEpoch: callOptions?.getCurrentEpoch,
      },
    )

    const decoded = decodeRestJsonVehiclePayload(payload, mapping, provider.operatorIds[0])
    const receivedAtMs = callOptions?.nowMs ?? Date.now()
    const feedTimestampMs = decoded.feedTimestampMs ?? 0
    if (!feedTimestampMs) {
      throw new Error(`${provider.name} did not include a valid feed or vehicle timestamp.`)
    }

    const normalized = normalizeVehiclePositions(decoded.records, {
      cityId: city.id,
      provider,
      mode: mode ?? provider.modes[0] ?? 'bus',
      defaultOperatorId: provider.operatorIds[0],
      trackingSource: 'LIVE',
      feedTimestampMs,
      receivedAtMs,
      bounds: callOptions?.bounds ?? bounds,
      boundsMarginDeg,
      latencyMs,
    })

    return { normalized, latencyMs }
  }

  return {
    provider,
    metadata: buildProviderMetadata(provider),
    supportsStreaming: false,
    isConfigured,
    fetchFeed,
  }
}
