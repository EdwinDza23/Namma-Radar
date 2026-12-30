import {
  sanitizeUpstreamVehicleForProxy,
  type MangaluruNormalizedProxyPayload,
  type MangaluruNormalizedProxyVehicle,
  type SanitizeProxyResult,
  type UpstreamVehicleInput,
} from '../../src/cities/mangaluru/proxy-contract.ts'
import type { OperatorId, VehicleOccupancyStatus, VehicleStopStatus } from '../../src/core/models/index.ts'
import { decodeGtfsRtVehiclePositions } from '../../src/data/providers/gtfs-realtime-provider.ts'
import type { Route } from '../../src/types.ts'

export interface NormalizedProxyResult {
  payload: MangaluruNormalizedProxyPayload & {
    droppedDuplicates: number
    rejectedReasons: Record<string, number>
  }
  newestVehicleGpsAtMs?: number
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function pickString(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
    if (typeof val === 'number' && Number.isFinite(val)) return String(val)
  }
  return undefined
}

function pickNumber(obj: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const val = obj[key]
    if (typeof val === 'number' && Number.isFinite(val)) return val
    if (typeof val === 'string' && val.trim() !== '') {
      const parsed = Number(val)
      if (Number.isFinite(parsed)) return parsed
    }
  }
  return undefined
}

function parseTimestampMs(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (typeof raw === 'string' && /[-T:]/.test(raw)) {
    const parsed = Date.parse(raw)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
  }
  const num = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(num) || num <= 0) return undefined
  return num >= 1_000_000_000_000 ? num : num * 1000
}

function pickTimestampMs(obj: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const parsed = parseTimestampMs(obj[key])
    if (parsed !== undefined) return parsed
  }
  return undefined
}

function parseStopStatus(raw: string | undefined): VehicleStopStatus | undefined {
  const s = raw?.toUpperCase()
  if (s === 'INCOMING_AT' || s === 'STOPPED_AT' || s === 'IN_TRANSIT_TO') return s
  return undefined
}

function parseOccupancy(raw: string | undefined): VehicleOccupancyStatus | undefined {
  const s = raw?.toUpperCase()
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

function extractVehicleArray(rawPayload: unknown): {
  items?: unknown[]
  feedTimestampMs?: number
} {
  if (Array.isArray(rawPayload)) {
    return { items: rawPayload }
  }
  const root = asRecord(rawPayload)
  if (!root) return {}
  const feedTimestampMs = pickTimestampMs(root, [
    'feedTimestampMs',
    'feed_timestamp_ms',
    'feedTimestamp',
    'feed_timestamp',
    'timestamp',
    'updatedAt',
    'generatedAt',
  ])
  const candidateArrays = [
    root.vehicles,
    root.items,
    root.records,
    root.data,
    asRecord(root.data)?.vehicles,
    asRecord(root.data)?.items,
    asRecord(root.result)?.vehicles,
  ]
  for (const candidate of candidateArrays) {
    if (Array.isArray(candidate)) {
      return { items: candidate, feedTimestampMs }
    }
  }
  return {}
}

/**
 * Maps heterogeneous upstream JSON field aliases into `UpstreamVehicleInput`.
 * Extra / sensitive vendor fields (IMEI, SIM, driver, SOS, panic, tokens) are NEVER copied
 * and are additionally stripped by the allow-list `sanitizeUpstreamVehicleForProxy()`.
 */
function coerceUpstreamJsonItem(
  item: unknown,
  fallbackTimestampMs: number | undefined,
): UpstreamVehicleInput | undefined {
  const rec = asRecord(item)
  if (!rec) return undefined

  const speedMps = pickNumber(rec, ['speedMps', 'speed_mps'])
  const speedKmh = pickNumber(rec, ['speedKmh', 'speed_kmh', 'speed'])
  const observedAtMs =
    pickTimestampMs(rec, [
      'observedAtMs',
      'observed_at_ms',
      'observedAt',
      'observed_at',
      'gpsTime',
      'gps_time',
      'gpsTimestamp',
      'timestamp',
      'ts',
      'lastUpdated',
    ]) ?? fallbackTimestampMs

  return {
    vehicleId: pickString(rec, [
      'vehicleId',
      'vehicle_id',
      'id',
      'busId',
      'bus_id',
      'vehicleNo',
      'vehicle_no',
    ]),
    routeId: pickString(rec, ['routeId', 'route_id']),
    routeNumber: pickString(rec, ['routeNumber', 'route_number', 'routeNo', 'route_no', 'route']),
    tripId: pickString(rec, ['tripId', 'trip_id']),
    operatorId: pickString(rec, ['operatorId', 'operator_id']),
    agency: pickString(rec, ['agency', 'agency_id', 'operator', 'operatorName']),
    label: pickString(rec, ['label', 'busName', 'name']),
    licensePlate: pickString(rec, [
      'licensePlate',
      'license_plate',
      'registrationNumber',
      'registration_number',
      'regNo',
      'reg_no',
    ]),
    lat: pickNumber(rec, ['lat', 'latitude']),
    lon: pickNumber(rec, ['lon', 'lng', 'longitude']),
    bearing: pickNumber(rec, ['bearing', 'heading', 'direction', 'angle']),
    speedMps,
    speedKmh: speedMps === undefined ? speedKmh : undefined,
    observedAtMs,
    vehicleStatus: parseStopStatus(pickString(rec, ['vehicleStatus', 'vehicle_status', 'status'])),
    occupancyStatus: parseOccupancy(
      pickString(rec, ['occupancyStatus', 'occupancy_status', 'occupancy']),
    ),
  }
}

function finalizeSanitizedRecords(
  inputs: readonly (UpstreamVehicleInput | undefined)[],
  options: {
    providerId: string
    fallbackOperatorId: OperatorId
    routes: readonly Pick<Route, 'id' | 'number'>[]
    feedTimestampMs?: number
    nowMs: number
    staleAfterMs: number
  },
): NormalizedProxyResult {
  const deduped = new Map<string, MangaluruNormalizedProxyVehicle>()
  const rejectedReasons: Record<string, number> = {}
  let rejectedCount = 0
  let unmappedRouteCount = 0
  let droppedDuplicates = 0
  let newestVehicleGpsAtMs = 0

  for (const input of inputs) {
    if (!input) {
      rejectedCount++
      rejectedReasons.invalid_item = (rejectedReasons.invalid_item ?? 0) + 1
      continue
    }
    const sanitized: SanitizeProxyResult = sanitizeUpstreamVehicleForProxy(input, {
      fallbackOperatorId: options.fallbackOperatorId,
      routes: options.routes,
      nowMs: options.nowMs,
      staleAfterMs: options.staleAfterMs,
    })
    if (!sanitized.vehicle) {
      rejectedCount++
      const reason = sanitized.rejectReason ?? 'rejected'
      rejectedReasons[reason] = (rejectedReasons[reason] ?? 0) + 1
      continue
    }
    const v = sanitized.vehicle
    if (v.observedAtMs > newestVehicleGpsAtMs) newestVehicleGpsAtMs = v.observedAtMs

    const compositeKey = `mangaluru:${v.operatorId}:${v.vehicleId}`
    const existing = deduped.get(compositeKey)
    if (existing) {
      droppedDuplicates++
      if (v.observedAtMs > existing.observedAtMs) {
        deduped.set(compositeKey, v)
      }
      continue
    }
    deduped.set(compositeKey, v)
  }

  // Count unmapped routes on the final deduplicated fleet for accurate monitoring.
  for (const vehicle of deduped.values()) {
    if (!vehicle.routeId) unmappedRouteCount++
  }

  const effectiveFeedTs =
    options.feedTimestampMs && Number.isFinite(options.feedTimestampMs) && options.feedTimestampMs > 0
      ? options.feedTimestampMs
      : newestVehicleGpsAtMs || options.nowMs

  return {
    payload: {
      providerId: options.providerId,
      feedTimestampMs: effectiveFeedTs,
      vehicles: [...deduped.values()],
      rejectedCount,
      unmappedRouteCount,
      droppedDuplicates,
      rejectedReasons,
    },
    newestVehicleGpsAtMs: newestVehicleGpsAtMs || undefined,
  }
}

/**
 * Normalizes and PII-sanitizes an authorized REST/JSON upstream payload.
 * Throws if the payload is not a recognized JSON vehicle array/envelope.
 */
export function normalizeUpstreamJsonPayload(
  rawPayload: unknown,
  options: {
    providerId: string
    fallbackOperatorId: OperatorId
    routes: readonly Pick<Route, 'id' | 'number'>[]
    nowMs: number
    staleAfterMs: number
  },
): NormalizedProxyResult {
  const { items, feedTimestampMs } = extractVehicleArray(rawPayload)
  if (!items) {
    throw new Error('Upstream JSON payload did not contain a vehicles array.')
  }
  const coerced = items.map((item) => coerceUpstreamJsonItem(item, feedTimestampMs))
  return finalizeSanitizedRecords(coerced, { ...options, feedTimestampMs })
}

/**
 * Decodes, normalizes, and PII-sanitizes an authorized GTFS-RT protobuf payload.
 * Guarantees no unknown protobuf extensions, driver info, IMEI, SIM, or SOS fields leak out.
 */
export function normalizeUpstreamProtobufPayload(
  bytes: Uint8Array,
  options: {
    providerId: string
    fallbackOperatorId: OperatorId
    routes: readonly Pick<Route, 'id' | 'number'>[]
    nowMs: number
    staleAfterMs: number
  },
): NormalizedProxyResult {
  const decoded = decodeGtfsRtVehiclePositions(bytes)
  if (!decoded.timestamp) {
    throw new Error('Upstream GTFS-RT feed did not include a valid FeedHeader timestamp.')
  }
  const feedTimestampMs = decoded.timestamp * 1000
  const coerced: UpstreamVehicleInput[] = decoded.vehicles.map((v) => ({
    vehicleId: v.id,
    routeId: v.routeId || undefined,
    tripId: v.tripId || undefined,
    label: v.label,
    licensePlate: v.licensePlate,
    lat: v.lat,
    lon: v.lon,
    bearing: v.bearing,
    speedMps: v.speed,
    observedAtMs: (v.timestamp || decoded.timestamp) * 1000,
    vehicleStatus: v.vehicleStatus,
    occupancyStatus: v.occupancyStatus,
  }))
  return finalizeSanitizedRecords(coerced, { ...options, feedTimestampMs })
}
