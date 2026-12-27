export type Route = {
  id: string
  number: string
  name: string
  color: string
  patternCount: number
  patternBucket: number
}

export type Stop = {
  id: string
  name: string
  lat: number
  lon: number
  routes: string[]
}

export type Pattern = {
  id: string
  routeId: string
  direction: string
  headsign: string
  shapeId: string
  stopIds: string[]
}

export type Network = {
  schema: number
  builtAt: string
  source: string
  license: string
  routes: Route[]
  stops: Stop[]
  counts: { routes: number; stops: number; patterns: number; shapes: number }
}

export type Vehicle = {
  id: string
  routeId: string
  tripId: string
  lat: number
  lon: number
  bearing?: number
  speed?: number
  timestamp: number
  /** Optional normalized multi-city provenance & telemetry fields (backward-compatible). */
  vehicleKey?: string
  operatorId?: string
  providerId?: string
  label?: string
  licensePlate?: string
  currentStopSequence?: number
  currentStopId?: string
  vehicleStatus?: 'INCOMING_AT' | 'STOPPED_AT' | 'IN_TRANSIT_TO'
  occupancyStatus?:
    | 'EMPTY'
    | 'MANY_SEATS_AVAILABLE'
    | 'FEW_SEATS_AVAILABLE'
    | 'STANDING_ROOM_ONLY'
    | 'CRUSHED_STANDING_ROOM_ONLY'
    | 'FULL'
    | 'NOT_ACCEPTING_PASSENGERS'
    | 'NO_DATA_AVAILABLE'
    | 'NOT_BOARDABLE'
  trackingState?: 'LIVE' | 'STALE' | 'ESTIMATED' | 'SCHEDULED' | 'UNAVAILABLE'
  sourceAttribution?: string
  isLiveSource?: boolean
}

/**
 * Returns the collision-free composite tracking key (`cityId:operatorId:vehicleId`)
 * for a vehicle, falling back to bare `id` only for legacy unnormalized records.
 */
export function getVehicleKey(vehicle: Pick<Vehicle, 'id' | 'vehicleKey'>): string {
  return vehicle.vehicleKey || vehicle.id
}
