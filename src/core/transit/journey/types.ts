import type {
  CityId,
  GeoPoint,
  OperatorId,
  ProviderMetadata,
  TrackingFreshnessState,
  TransitMode,
} from '../../models/index.ts'
import type { EtaConfidence, EtaGeometrySource, EtaResult } from '../eta-engine.ts'

export type JourneyNodeKind = 'stop' | 'station' | 'place'

export interface JourneyStopNode {
  /** Collision-free composite key (`cityId:operatorId:id`). */
  key: string
  id: string
  cityId: CityId
  operatorIds: OperatorId[]
  modes: TransitMode[]
  name: string
  lat: number
  lon: number
  routeIds: string[]
  zoneId?: string
  parentStationId?: string
  memberStopIds?: string[]
  nearLabel?: string
  isInterchange: boolean
  kind: JourneyNodeKind
  /** True when the node has verified coordinates and belongs to the active transit network. */
  isConnected: boolean
  /** Optional explanation when a place is not connected to the transit network. */
  unmappedReason?: string
  provenance?: ProviderMetadata
}

export interface JourneyGraphRoute {
  key: string
  id: string
  cityId: CityId
  operatorId: OperatorId
  operatorName: string
  operatorShortName: string
  mode: TransitMode
  number: string
  name: string
  color: string
  textColor?: string
  isJourneyEnabled: boolean
  provenance: ProviderMetadata
}

export interface JourneyPatternFrequency {
  startSec: number
  endSec: number
  headwaySecs: number
  exactTimes: 0 | 1
}

export interface JourneyPatternTripTiming {
  tripId: string
  serviceId: string
  /** `[arrivalSec, departureSec]` per stop in `pattern.stopIds`. */
  times: readonly [number | null, number | null][]
  frequencies?: readonly JourneyPatternFrequency[]
}

export interface JourneyGraphPattern {
  key: string
  id: string
  cityId: CityId
  operatorId: OperatorId
  mode: TransitMode
  routeId: string
  direction: string
  headsign: string
  shapeId: string
  /** Ordered stop IDs (resolved against `nodesById` or `nodeKeys`). */
  stopIds: string[]
  /** Composite node keys aligned 1:1 with `stopIds`. */
  stopKeys: string[]
  /** Optional verified timetable trips for scheduled legs (e.g. Metro or GTFS bus). */
  trips?: JourneyPatternTripTiming[]
  /** Active service IDs for the evaluated date (when schedule-backed). */
  activeServiceIds?: ReadonlySet<string>
}

export interface JourneyTransferRule {
  fromNodeKey: string
  toNodeKey: string
  /** Official minimum transfer time (seconds), if defined in GTFS `transfers.txt`. */
  minTransferTimeSec?: number
  /** Transfer type (0=recommended, 1=timed, 2=min-time, 3=forbidden). */
  transferType: 0 | 1 | 2 | 3
  isOfficial: boolean
  sourceLabel?: string
}

export interface JourneyWalkEdge {
  fromNodeKey: string
  toNodeKey: string
  distanceMeters: number
  durationSec: number
  /** Official GTFS transfer time overrides heuristic walking time when present. */
  isOfficialTransfer: boolean
  minTransferTimeSec?: number
  sourceLabel?: string
}

export interface JourneyLiveRouteInfo {
  routeId: string
  vehicleCount: number
  freshVehicleCount: number
  /** Mean measured speed (m/s) across fresh moving vehicles on this route, if any. */
  medianSpeedMps?: number
  latestObservedAtMs?: number
  trackingState: TrackingFreshnessState
  sourceAttribution?: string
}

export interface JourneyHistoricalSpeed {
  speedMps: number
  sourceLabel: string
}

export interface JourneyFareLegInput {
  cityId: CityId
  operatorId: OperatorId
  mode: TransitMode
  routeId?: string
  boardStopId: string
  alightStopId: string
  departureTimestampMs?: number
}

export interface JourneyFareLegResult {
  available: boolean
  fareInr?: number
  productCode?: string
  productName?: string
  source?: string
  sourceUrl?: string
  lastVerifiedAt?: string
  isStale?: boolean
  disclaimer?: string
  reason?: string
}

export interface JourneyWaypointInput {
  id: string
  /** Selected node composite key or raw ID when picked from network search. */
  nodeKey?: string
  nodeId?: string
  /** Human label entered or picked by the user. */
  label: string
  /** Optional raw coordinates for an arbitrary place/map pin (not assumed to be a transit stop). */
  coordinates?: GeoPoint
  /** True when the user picked an unmapped stop name with no known coordinates. */
  isUnmapped?: boolean
}

export type JourneyWaypointResolutionStatus =
  | 'transit_node'
  | 'walk_connected'
  | 'unmapped'
  | 'disconnected'

export interface JourneyWaypointResolution {
  id: string
  label: string
  status: JourneyWaypointResolutionStatus
  matchedNode?: JourneyStopNode
  walkDistanceMeters?: number
  note?: string
}

export type JourneyLegMode = TransitMode | 'walk'

export type JourneyLegDataSource =
  | 'live_gps'
  | 'schedule_timetable'
  | 'frequency_estimate'
  | 'historical_speed'
  | 'network_estimate'
  | 'walking_estimate'

export interface JourneyLeg {
  id: string
  index: number
  cityId: CityId
  mode: JourneyLegMode
  operatorId: string
  operatorName: string
  operatorShortName: string
  operatorColor: string
  routeId?: string
  routeNumber?: string
  routeName?: string
  tripId?: string
  patternId?: string
  shapeId?: string
  direction?: string
  headsign?: string
  boardStop: JourneyStopNode
  alightStop: JourneyStopNode
  /** Ordered stop IDs along this leg (empty for walking connectors). */
  stopIds: string[]
  /** Ordered stop nodes along this leg. */
  stops: JourneyStopNode[]
  /** Number of transit stops traversed (alight - board). 0 for walking legs. */
  stopCount: number
  /** GeoJSON `[lon, lat][]` polyline for this leg. */
  geometry: [number, number][]
  geometrySource: EtaGeometrySource
  distanceMeters: number
  durationSec: number
  /** Waiting time before boarding this leg (only populated when backed by timetable/live evidence). */
  waitDurationSec?: number
  isWaitTimeKnown: boolean
  departureSec?: number
  arrivalSec?: number
  isDurationEstimated: boolean
  isScheduleExact: boolean
  frequencyHeadwaySec?: number
  trackingState: TrackingFreshnessState
  dataSource: JourneyLegDataSource
  confidence: EtaConfidence
  lastUpdatedAtMs?: number
  /** Phase 6 ETA engine evaluation backing this leg's duration/ETA when applicable. */
  eta?: EtaResult
  provenance: ProviderMetadata
  liveVehicleCount?: number
  /** True when the leg connects through an intermediate waypoint stop. */
  endsAtWaypointId?: string
  startsAtWaypointId?: string
}

export interface JourneyTransfer {
  id: string
  afterLegIndex: number
  fromMode: JourneyLegMode
  toMode: JourneyLegMode
  fromOperatorId: string
  toOperatorId: string
  alightStop: JourneyStopNode
  boardStop: JourneyStopNode
  /** Walking distance between alight and board stop (undefined only if coordinates missing). */
  walkDistanceMeters?: number
  /** Estimated walking/transfer movement time (seconds). */
  walkDurationSec: number
  /** Waiting-time estimate in seconds — ONLY populated when timetable or live data supports it. */
  waitDurationSec?: number
  isWaitTimeKnown: boolean
  isEstimated: boolean
  isOfficialRule: boolean
  interchangeLabel?: string
  /** Honest description — never invents platform info, lifts, or guaranteed connections. */
  basis: string
}

export interface JourneyFareSummary {
  available: boolean
  totalFareInr?: number
  verifiedLegsTotalInr?: number
  hasPartialFare: boolean
  currency: 'INR'
  legs: Array<{
    legId: string
    mode: TransitMode
    operatorId: string
    routeNumber?: string
    available: boolean
    fareInr?: number
    productCode?: string
    productName?: string
    source?: string
    lastVerifiedAt?: string
    isStale?: boolean
    reason?: string
  }>
  note: string
  disclaimer?: string
}

export type JourneyCategory =
  | 'recommended'
  | 'fastest'
  | 'fewest_transfers'
  | 'least_walking'
  | 'fewest_stops'
  | 'alternative'

export interface JourneyCandidate {
  id: string
  cityId: CityId
  datasetVersion: string
  category: JourneyCategory
  label: string
  origin: JourneyStopNode
  destination: JourneyStopNode
  waypoints: JourneyWaypointResolution[]
  legs: JourneyLeg[]
  transfers: JourneyTransfer[]
  modesUsed: TransitMode[]
  operatorIds: string[]
  totalDurationSec: number
  rideDurationSec: number
  walkDurationSec: number
  transferDurationSec: number
  /** Known total waiting time from scheduled legs (undefined when unscheduled). */
  waitDurationSec?: number
  hasUnknownWaitTime: boolean
  totalDistanceMeters: number
  transitDistanceMeters: number
  walkDistanceMeters: number
  stopCount: number
  transferCount: number
  departureSec?: number
  arrivalSec?: number
  hasLiveData: boolean
  hasScheduleData: boolean
  isApproximate: boolean
  reliability: EtaConfidence
  freshnessState: TrackingFreshnessState
  lastUpdatedAtMs?: number
  fare: JourneyFareSummary
  limitations: string[]
}

export type JourneySortBy =
  | 'recommended'
  | 'duration'
  | 'transfers'
  | 'walking'
  | 'stops'
  | 'fare'

export interface JourneyFilterOptions {
  allowedModes?: readonly TransitMode[]
  maxTransfers?: number
  maxWalkMeters?: number
}

export interface JourneySearchRequest {
  origin: JourneyWaypointInput
  destination: JourneyWaypointInput
  waypoints?: readonly JourneyWaypointInput[]
  allowedModes?: readonly TransitMode[]
  /** Departure time in epoch ms (defaults to `Date.now()`). */
  departureTimeMs?: number
  /** Optional explicit local time-of-day in seconds (e.g. from timetable picker). */
  departureTimeSec?: number
  /** Optional GTFS service date string `YYYYMMDD` in city timezone. */
  serviceDateStr?: string
  maxTransfers?: number
  maxWalkMeters?: number
  maxAlternatives?: number
  signal?: AbortSignal
  requestEpoch?: number
  getCurrentEpoch?: () => number
}

export type JourneySearchStatus =
  | 'ok'
  | 'invalid_input'
  | 'no_route'
  | 'no_service'
  | 'disconnected_waypoint'
  | 'aborted'

export interface JourneySearchResult {
  status: JourneySearchStatus
  cityId: CityId
  datasetVersion: string
  message?: string
  options: JourneyCandidate[]
  waypointResolutions: JourneyWaypointResolution[]
  limitations: string[]
  computedAtMs: number
}

export interface JourneyGraphStats {
  cityId: CityId
  datasetVersion: string
  nodeCount: number
  routeCount: number
  patternCount: number
  walkEdgeCount: number
  modes: TransitMode[]
  builtAtMs: number
  buildMs: number
}

/** Walking speed used for transfer & access walking estimates (~4.5 km/h = 1.25 m/s). */
export const WALK_SPEED_MPS = 1.25
/** Default maximum walking distance to access/egress a stop or transfer between modes (metres). */
export const DEFAULT_MAX_WALK_METERS = 700
/** Maximum walking transfer distance specifically between stops/stations (metres). */
export const DEFAULT_TRANSFER_WALK_METERS = 550
/** Road-curve adjustment when route geometry is stop-sequence chords only (not verified shapes). */
export const STOP_SEQUENCE_ROAD_FACTOR = 1.22
