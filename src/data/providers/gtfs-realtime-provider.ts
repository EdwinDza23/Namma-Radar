import { forEachInSlices } from '../../core/main-thread.ts'
import type {
  City,
  DataProvider,
  GeoBounds,
  TransitMode,
  VehicleOccupancyStatus,
  VehicleStopStatus,
} from '../../core/models/index.ts'
import {
  assertCityEpochCurrent,
  buildProviderMetadata,
  createUnavailableTrackingResult,
  normalizeVehiclePositions,
  type NormalizedVehicleFeed,
  type RawVehicleRecord,
} from '../../core/transit/index.ts'
import type { Vehicle } from '../../types.ts'
import {
  executeWithProviderPolicy,
  HttpStatusError,
  resolveProviderEndpoint,
  validateProviderSecurity,
  type AdapterCallOptions,
  type LiveTrackingProviderAdapter,
  type ProviderPolicyState,
} from './provider-contract.ts'

export type DecodedGtfsRtFeed = {
  vehicles: Vehicle[]
  /** Unix epoch seconds from FeedHeader.timestamp. */
  timestamp: number
}

type Field = { number: number; wire: number; value: number | Uint8Array }

function varint(bytes: Uint8Array, start: number): [number, number] {
  let value = 0
  let shift = 0
  let offset = start
  while (offset < bytes.length) {
    const byte = bytes[offset++]!
    value += (byte & 0x7f) * 2 ** shift
    if ((byte & 0x80) === 0) return [value, offset]
    shift += 7
    if (shift > 49) throw new Error('Invalid protobuf varint')
  }
  throw new Error('Unexpected end of protobuf message')
}

function fields(bytes: Uint8Array): Field[] {
  const result: Field[] = []
  let offset = 0
  while (offset < bytes.length) {
    const [key, afterKey] = varint(bytes, offset)
    offset = afterKey
    const number = Math.floor(key / 8)
    const wire = key & 7
    if (wire === 0) {
      const [value, next] = varint(bytes, offset)
      result.push({ number, wire, value })
      offset = next
    } else if (wire === 2) {
      const [length, next] = varint(bytes, offset)
      const end = next + length
      if (end > bytes.length) throw new Error('Invalid protobuf field length')
      result.push({ number, wire, value: bytes.subarray(next, end) })
      offset = end
    } else if (wire === 1) {
      if (offset + 8 > bytes.length) throw new Error('Invalid fixed64 field')
      result.push({ number, wire, value: bytes.subarray(offset, offset + 8) })
      offset += 8
    } else if (wire === 5) {
      if (offset + 4 > bytes.length) throw new Error('Invalid fixed32 field')
      result.push({ number, wire, value: bytes.subarray(offset, offset + 4) })
      offset += 4
    } else {
      throw new Error('Unsupported protobuf wire type')
    }
  }
  return result
}

const textDecoder = new TextDecoder()

function stringField(field: Field | undefined): string {
  if (!(field?.value instanceof Uint8Array)) return ''
  return textDecoder.decode(field.value)
}

function fixed32(field: Field | undefined): number | undefined {
  if (!(field?.value instanceof Uint8Array) || field.value.length < 4) return undefined
  return new DataView(field.value.buffer, field.value.byteOffset, 4).getFloat32(0, true)
}

const VEHICLE_STOP_STATUS_MAP: Record<number, VehicleStopStatus> = {
  0: 'INCOMING_AT',
  1: 'STOPPED_AT',
  2: 'IN_TRANSIT_TO',
}

const OCCUPANCY_STATUS_MAP: Record<number, VehicleOccupancyStatus> = {
  0: 'EMPTY',
  1: 'MANY_SEATS_AVAILABLE',
  2: 'FEW_SEATS_AVAILABLE',
  3: 'STANDING_ROOM_ONLY',
  4: 'CRUSHED_STANDING_ROOM_ONLY',
  5: 'FULL',
  6: 'NOT_ACCEPTING_PASSENGERS',
  7: 'NO_DATA_AVAILABLE',
  8: 'NOT_BOARDABLE',
}

function parseVehicle(
  message: Uint8Array,
  entityId: string,
  feedTimestamp: number,
): Vehicle | undefined {
  const messageFields = fields(message)
  const trip = messageFields.find((field) => field.number === 1 && field.wire === 2)
  const position = messageFields.find((field) => field.number === 2 && field.wire === 2)
  if (!(trip?.value instanceof Uint8Array) || !(position?.value instanceof Uint8Array))
    return undefined

  const tripFields = fields(trip.value)
  const positionFields = fields(position.value)
  const lat = fixed32(positionFields.find((field) => field.number === 1 && field.wire === 5))
  const lon = fixed32(positionFields.find((field) => field.number === 2 && field.wire === 5))
  if (lat === undefined || lon === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180)
    return undefined

  const stopSeqField = messageFields.find((field) => field.number === 3 && field.wire === 0)
  const statusField = messageFields.find((field) => field.number === 4 && field.wire === 0)
  const timestampField = messageFields.find((field) => field.number === 6 && field.wire === 0)
  const stopIdField = messageFields.find((field) => field.number === 7 && field.wire === 2)
  const descriptorField = messageFields.find((field) => field.number === 8 && field.wire === 2)
  const occupancyField = messageFields.find((field) => field.number === 9 && field.wire === 0)

  let label: string | undefined
  let licensePlate: string | undefined
  if (descriptorField?.value instanceof Uint8Array) {
    const descFields = fields(descriptorField.value)
    const rawLabel = stringField(descFields.find((field) => field.number === 2 && field.wire === 2))
    const rawPlate = stringField(descFields.find((field) => field.number === 3 && field.wire === 2))
    if (rawLabel) label = rawLabel
    if (rawPlate) licensePlate = rawPlate
  }

  const bearing = fixed32(positionFields.find((field) => field.number === 3 && field.wire === 5))
  const reportedSpeed = fixed32(
    positionFields.find((field) => field.number === 5 && field.wire === 5),
  )
  const currentStopId = stringField(stopIdField) || undefined
  const currentStopSequence = typeof stopSeqField?.value === 'number' ? stopSeqField.value : undefined
  const vehicleStatus =
    typeof statusField?.value === 'number' ? VEHICLE_STOP_STATUS_MAP[statusField.value] : undefined
  const occupancyStatus =
    typeof occupancyField?.value === 'number'
      ? OCCUPANCY_STATUS_MAP[occupancyField.value]
      : undefined

  return {
    id: entityId,
    tripId: stringField(tripFields.find((field) => field.number === 1 && field.wire === 2)),
    routeId: stringField(tripFields.find((field) => field.number === 5 && field.wire === 2)),
    lat,
    lon,
    bearing,
    speed:
      reportedSpeed !== undefined && reportedSpeed >= 0 && reportedSpeed <= 45
        ? reportedSpeed
        : undefined,
    timestamp: typeof timestampField?.value === 'number' ? timestampField.value : feedTimestamp,
    ...(label ? { label } : {}),
    ...(licensePlate ? { licensePlate } : {}),
    ...(currentStopSequence !== undefined ? { currentStopSequence } : {}),
    ...(currentStopId ? { currentStopId } : {}),
    ...(vehicleStatus ? { vehicleStatus } : {}),
    ...(occupancyStatus ? { occupancyStatus } : {}),
  }
}

function readFeedField(field: Field, feed: DecodedGtfsRtFeed): void {
  if (!(field.value instanceof Uint8Array)) return
  if (field.number === 1) {
    const headerTimestamp = fields(field.value).find((part) => part.number === 3 && part.wire === 0)
    if (typeof headerTimestamp?.value === 'number') feed.timestamp = headerTimestamp.value
  }
  if (field.number === 2) {
    const entityFields = fields(field.value)
    const entityId = stringField(entityFields.find((part) => part.number === 1 && part.wire === 2))
    const position = entityFields.find((part) => part.number === 4 && part.wire === 2)
    if (position?.value instanceof Uint8Array) {
      const vehicle = parseVehicle(position.value, entityId, feed.timestamp)
      if (vehicle) feed.vehicles.push(vehicle)
    }
  }
}

/** Synchronous GTFS-Realtime protobuf VehiclePositions decoder. */
export function decodeGtfsRtVehiclePositions(bytes: Uint8Array): DecodedGtfsRtFeed {
  const feed: DecodedGtfsRtFeed = { vehicles: [], timestamp: 0 }
  for (const field of fields(bytes)) readFeedField(field, feed)
  return feed
}

/** Sliced GTFS-Realtime protobuf decoder keeping large feeds off the main thread. */
export async function decodeGtfsRtVehiclePositionsInSlices(
  bytes: Uint8Array,
): Promise<DecodedGtfsRtFeed> {
  const feed: DecodedGtfsRtFeed = { vehicles: [], timestamp: 0 }
  await forEachInSlices(fields(bytes), (field) => readFeedField(field, feed))
  return feed
}

/** Fetches the raw binary GTFS-RT protobuf payload from a provider endpoint. */
export async function fetchGtfsRtBuffer(
  endpoint: string,
  options?: { signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<Uint8Array> {
  const fetcher = options?.fetchImpl ?? fetch
  const response = await fetcher(endpoint, { cache: 'no-store', signal: options?.signal })
  if (!response.ok) {
    const retryAfterHeader = response.headers?.get?.('Retry-After')
    const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN
    throw new HttpStatusError(
      response.status,
      `Live feed returned ${response.status}`,
      Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : undefined,
    )
  }
  return new Uint8Array(await response.arrayBuffer())
}

/** Converts decoded legacy `Vehicle[]` records into provider-agnostic `RawVehicleRecord[]`. */
export function toRawVehicleRecords(
  vehicles: readonly Vehicle[],
  fallbackTimestampSec: number,
  operatorId?: string,
): RawVehicleRecord[] {
  return vehicles.map((vehicle) => ({
    id: vehicle.id,
    routeId: vehicle.routeId,
    tripId: vehicle.tripId || undefined,
    label: vehicle.label,
    licensePlate: vehicle.licensePlate,
    lat: vehicle.lat,
    lon: vehicle.lon,
    bearing: vehicle.bearing,
    speedMps: vehicle.speed,
    observedAtMs: (vehicle.timestamp || fallbackTimestampSec) * 1000,
    operatorId,
    vehicleStatus: vehicle.vehicleStatus,
    occupancyStatus: vehicle.occupancyStatus,
    currentStopSequence: vehicle.currentStopSequence,
    currentStopId: vehicle.currentStopId,
  }))
}

export interface FetchGtfsRealtimeOptions {
  city: City
  provider: DataProvider
  mode?: TransitMode
  bounds?: GeoBounds
  boundsMarginDeg?: number
  signal?: AbortSignal
  cityEpoch?: number
  getCurrentEpoch?: () => number
  fetchImpl?: typeof fetch
  nowMs?: number
  policyState?: ProviderPolicyState
}

export interface GtfsRealtimeAdapterResult {
  raw: DecodedGtfsRtFeed
  normalized: NormalizedVehicleFeed
  latencyMs: number
}

/**
 * Provider-agnostic GTFS-Realtime pipeline:
 * 1. Validates provider availability and credential safety (never polls disabled/unsafe providers).
 * 2. Fetches raw protobuf payload via timeout, retry, backoff, and rate-limit policy.
 * 3. Decodes VehiclePositions in slices (including optional status, occupancy, label, stop_id).
 * 4. Normalizes into `VehiclePosition[]` with composite IDs, provenance, bounds checking, and health.
 */
export async function fetchGtfsRealtimeFeed(
  options: FetchGtfsRealtimeOptions,
): Promise<GtfsRealtimeAdapterResult> {
  const { city, provider, signal, cityEpoch, getCurrentEpoch, fetchImpl, nowMs, policyState } =
    options
  const endpoint = resolveProviderEndpoint(provider)
  const securityError = validateProviderSecurity(provider)
  if (!provider.enabled || !provider.isLiveSource || !endpoint || securityError) {
    return {
      raw: { vehicles: [], timestamp: 0 },
      normalized: createUnavailableTrackingResult(
        city.id,
        provider,
        securityError ?? `Live provider "${provider.name}" is unavailable or disabled for ${city.name}.`,
        nowMs,
      ),
      latencyMs: 0,
    }
  }

  const { result: bytes, latencyMs } = await executeWithProviderPolicy(
    (attemptSignal) => fetchGtfsRtBuffer(endpoint, { signal: attemptSignal, fetchImpl }),
    {
      provider,
      policyState,
      signal,
      cityEpoch,
      getCurrentEpoch,
    },
  )

  assertCityEpochCurrent(cityEpoch, getCurrentEpoch, signal)
  const decoded = await decodeGtfsRtVehiclePositionsInSlices(bytes)
  assertCityEpochCurrent(cityEpoch, getCurrentEpoch, signal)
  if (!decoded.timestamp) {
    throw new Error('Live feed did not include a timestamp')
  }

  const receivedAtMs = nowMs ?? Date.now()
  const rawRecords = toRawVehicleRecords(
    decoded.vehicles,
    decoded.timestamp,
    provider.operatorIds[0],
  )
  const normalized = normalizeVehiclePositions(rawRecords, {
    cityId: city.id,
    provider,
    mode: options.mode ?? provider.modes[0] ?? 'bus',
    defaultOperatorId: provider.operatorIds[0],
    trackingSource: 'LIVE',
    feedTimestampMs: decoded.timestamp * 1000,
    receivedAtMs,
    bounds: options.bounds,
    boundsMarginDeg: options.boundsMarginDeg,
    latencyMs,
  })

  return { raw: decoded, normalized, latencyMs }
}

/** Contract implemented by any real-time vehicle provider adapter (GTFS-RT, custom API, etc.). */
export interface RealtimeVehicleProviderAdapter extends LiveTrackingProviderAdapter {
  fetchFeed: (options?: AdapterCallOptions) => Promise<GtfsRealtimeAdapterResult>
}

export function createGtfsRealtimeAdapter(params: {
  city: City
  provider: DataProvider
  bounds?: GeoBounds
  fetchImpl?: typeof fetch
  policyState?: ProviderPolicyState
}): RealtimeVehicleProviderAdapter {
  const { city, provider, bounds, fetchImpl, policyState } = params
  const endpoint = resolveProviderEndpoint(provider)
  return {
    provider,
    metadata: buildProviderMetadata(provider),
    supportsStreaming: false,
    isConfigured: () =>
      Boolean(provider.enabled && provider.isLiveSource && endpoint && !validateProviderSecurity(provider)),
    fetchFeed: (callOptions) =>
      fetchGtfsRealtimeFeed({
        city,
        provider,
        bounds: callOptions?.bounds ?? bounds,
        fetchImpl: callOptions?.fetchImpl ?? fetchImpl,
        policyState,
        signal: callOptions?.signal,
        cityEpoch: callOptions?.cityEpoch,
        getCurrentEpoch: callOptions?.getCurrentEpoch,
        nowMs: callOptions?.nowMs,
      }),
  }
}
