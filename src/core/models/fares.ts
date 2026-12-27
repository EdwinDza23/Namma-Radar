import type { CityId, OperatorId, ProviderMetadata, TransitMode } from './city.ts'

export type FareProductCategory =
  'TOKEN' | 'QR' | 'SMART_CARD' | 'GROUP' | 'DAY_PASS' | 'STAGE_BASED' | 'OTHER'

export type FareCalculationType =
  | 'STATION_TO_STATION'
  | 'DISCOUNTED_BASE_FARE'
  | 'FIXED_PRICE'
  | 'GROUP_PRICING'
  | 'STAGE_TABLE'
  | 'UNAVAILABLE'

export interface FareVersionInfo {
  id: string
  version: string
  source: string
  sourceUrl?: string
  effectiveFrom: string
  effectiveTo?: string
  retrievedAt: string
  verifiedAt?: string
  staleAfterDays?: number
  status: 'ACTIVE' | 'SCHEDULED' | 'SUPERSEDED' | 'DRAFT' | 'PENDING_VERIFICATION'
}

export interface FareProductConfig {
  id: string
  code: string
  name: string
  category: FareProductCategory
  calculationType: FareCalculationType
  isActive: boolean
  effectiveFrom: string
  effectiveTo?: string
  description?: string
}

export interface FareConfiguration {
  cityId: CityId
  operatorId: OperatorId
  mode: TransitMode
  currency: 'INR'
  activeVersionId: string
  disclaimer: string
  versions: FareVersionInfo[]
  products: FareProductConfig[]
  isAvailable: boolean
  provider: ProviderMetadata
  rulesPayload?: unknown
}
