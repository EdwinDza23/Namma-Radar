import type {
  CityId,
  OperationalStatus,
  OperatorId,
  ProviderMetadata,
  TransitMode,
} from './city.ts'

export type OperatorType = 'government' | 'municipal' | 'private' | 'ppp' | 'community'

export interface ServiceClassRule {
  id: string
  label: string
  markerIcon: string
  color: string
  /** Declarative matching rules replacing hardcoded regexes in vehicleMarkers.ts. */
  routeNumberPrefixes?: string[]
  keywords?: string[]
}

export interface StopNameNormalizationRule {
  pattern: string
  replacement: string
  flags?: string
}

export interface TransitOperator {
  id: OperatorId
  cityId: CityId
  name: string
  shortName: string
  type: OperatorType
  modes: TransitMode[]
  website?: string
  timezone: string
  brandColor: string
  textColor?: string
  serviceClasses: ServiceClassRule[]
  stopNameRules?: StopNameNormalizationRule[]
  /** Distinguishes verified agencies from community-grouped private operators. */
  isVerifiedAgency: boolean
  /** True only when verified route/stop data exists for this operator in the city. */
  dataVerified: boolean
  notes?: string
}

export interface TransitRoute {
  id: string
  key: string
  cityId: CityId
  operatorId: OperatorId
  mode: TransitMode
  number: string
  name: string
  shortName?: string
  color: string
  textColor?: string
  serviceClassId?: string
  status: OperationalStatus
  isVisible: boolean
  isJourneyEnabled: boolean
  patternCount: number
  patternBucket?: number
  shapeIds?: string[]
  provider: ProviderMetadata
}

export interface TransitStop {
  id: string
  key: string
  cityId: CityId
  operatorIds: OperatorId[]
  modes: TransitMode[]
  name: string
  lat: number
  lon: number
  zoneId?: string
  parentStationId?: string
  platformStopIds?: string[]
  routeIds: string[]
  isInterchange: boolean
  status: OperationalStatus
  isVisible: boolean
  isJourneyEnabled: boolean
  translations?: Record<string, string>
  memberStopIds?: string[]
  nearLabel?: string
  provider: ProviderMetadata
}

export interface TransitFrequencyWindow {
  startSec: number
  endSec: number
  headwaySecs: number
  exactTimes: 0 | 1
}

export interface TransitTrip {
  id: string
  key: string
  cityId: CityId
  operatorId: OperatorId
  mode: TransitMode
  routeId: string
  patternId: string
  serviceId: string
  direction: string
  headsign: string
  shapeId: string
  stopIds: string[]
  stopTimes?: [number | null, number | null][]
  frequencies?: TransitFrequencyWindow[]
  provider: ProviderMetadata
}

export interface ServiceCalendarRule {
  serviceId: string
  days: [boolean, boolean, boolean, boolean, boolean, boolean, boolean]
  startDate: string
  endDate: string
}

export interface ServiceCalendarException {
  serviceId: string
  date: string
  exceptionType: 1 | 2
}

export interface TransitSchedule {
  cityId: CityId
  operatorId: OperatorId
  mode: TransitMode
  timezone: string
  serviceDate?: string
  calendars: ServiceCalendarRule[]
  calendarDates: ServiceCalendarException[]
  trips: TransitTrip[]
  builtAt: string
  sourceChecksum?: string
  provider: ProviderMetadata
}
