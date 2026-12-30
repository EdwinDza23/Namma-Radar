export type CityId = string
export type OperatorId = string
export type ProviderId = string

/** Generic physical transport modes — decoupled from city operator names. */
export type TransitMode = 'bus' | 'metro' | 'suburban_rail' | 'brts' | 'tram' | 'ferry'

export type DataFreshness = 'live' | 'delayed' | 'stale' | 'unknown'

export type TrackingSource = 'LIVE' | 'SCHEDULED' | 'ESTIMATED' | 'UNAVAILABLE'

export type OperationalStatus =
  | 'OPERATIONAL'
  | 'PARTIALLY_OPERATIONAL'
  | 'UNDER_CONSTRUCTION'
  | 'APPROVED'
  | 'PLANNED'
  | 'PROPOSED'
  | 'TEMPORARILY_SUSPENDED'
  | 'INACTIVE'
  | 'DATA_UNAVAILABLE'

export type GeoPoint = {
  lat: number
  lon: number
}

export type GeoBounds = {
  south: number
  west: number
  north: number
  east: number
}

export type ProviderMetadata = {
  providerId: ProviderId
  sourceName: string
  sourceUrl?: string
  license?: string
  lastVerifiedAt?: string
  isOfficial: boolean
}

export type CityStatus = 'active' | 'beta' | 'planned'

export interface CityFeatureFlags {
  hasLiveBusTracking: boolean
  hasMetro: boolean
  hasMetroFares: boolean
  hasPlannedCorridors: boolean
  has3DCityTiles: boolean
  hasBus3DRide: boolean
  hasMetro3DRide: boolean
  hasWeatherAtmosphere: boolean
  hasSessionReplay: boolean
}

export interface CityDatasetAvailability {
  /** Whether static bus routes/stops/patterns are bundled and verified for runtime use. */
  busStatic: 'ready' | 'pending' | 'unavailable'
  /** Whether an authorized live bus GPS/GTFS-RT feed is configured and verified. */
  busRealtime: 'live' | 'unavailable'
  /** Whether static metro network/schedules are bundled and verified. */
  metroStatic: 'ready' | 'pending' | 'unavailable'
  /** Whether prebuilt 3D city tile assets are available locally. */
  city3DTiles: 'ready' | 'unavailable'
}

export interface CityDatasetPaths {
  busRoutes?: string
  busStops?: string
  busShapes?: string
  busPatternsBase?: string
  /** Shards of stop times by route, numbered like the patterns. */
  busTimetableBase?: string
  busManifest?: string
  busSchedules?: string
  metroNetwork?: string
  metroShapes?: string
  metroSchedules?: string
  metroPlannedNetwork?: string
  metroInfrastructure?: string
  metroFares?: string
  metroGtfsFares?: string
  metroFareMetadata?: string
  city3DTilesBase?: string
}

export interface CityMapConfig {
  center: GeoPoint
  defaultZoom: number
  minZoom: number
  maxZoom: number
  /** Optional pan constraint keeping users near the city network. */
  maxBounds?: [southwest: [number, number], northeast: [number, number]]
  /** Flat-plane anchor for 3D roads & vehicle road snapping. */
  projectionAnchor: GeoPoint
  /** Zoom at which stop markers start loading / appearing. */
  stopsLoadZoom: number
  /** Zoom above which vehicles uncluster. */
  unclusteredZoom: number
}

export interface CityBranding {
  appName: string
  cityTag: string
  tagline: string
  description: string
  primaryColor?: string
}

export interface City {
  id: CityId
  name: string
  state: string
  country: 'IN'
  timezone: string
  currency: 'INR'
  languages: string[]
  defaultMode: TransitMode
  enabledModes: TransitMode[]
  isDefault?: boolean
  status: CityStatus
  branding: CityBranding
  map: CityMapConfig
  dataBasePath: string
  datasets: CityDatasetPaths
  availability: CityDatasetAvailability
  operatorIds: OperatorId[]
  providerIds: ProviderId[]
  features: CityFeatureFlags
  attribution: string[]
  /** Optional plain-language status note for beta or planned cities. */
  statusNote?: string
}

/** Builds a collision-free composite key across cities and operators. */
export function makeCompositeKey(cityId: CityId, operatorId: OperatorId, entityId: string): string {
  return `${cityId}:${operatorId}:${entityId}`
}

/** Parses a composite key back into its constituent parts. */
export function parseCompositeKey(
  key: string,
): { cityId: CityId; operatorId: OperatorId; entityId: string } | undefined {
  const firstColon = key.indexOf(':')
  if (firstColon <= 0) return undefined
  const secondColon = key.indexOf(':', firstColon + 1)
  if (secondColon <= firstColon + 1 || secondColon >= key.length - 1) return undefined
  return {
    cityId: key.slice(0, firstColon),
    operatorId: key.slice(firstColon + 1, secondColon),
    entityId: key.slice(secondColon + 1),
  }
}

export function isCityOperational(city: Pick<City, 'status'>): boolean {
  return city.status === 'active' || city.status === 'beta'
}
