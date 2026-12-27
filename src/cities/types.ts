import type {
  City,
  CityBranding,
  CityDatasetAvailability,
  CityDatasetPaths,
  CityFeatureFlags,
  CityId,
  CityMapConfig,
  CityStatus,
  DataProvider,
  DataProviderHealth,
  GeoBounds,
  GeoPoint,
  OperatorId,
  ProviderId,
  ServiceClassRule,
  StopNameNormalizationRule,
  TransitMode,
  TransitOperator,
} from '../core/models/index.ts'

export type {
  City,
  CityBranding,
  CityDatasetAvailability,
  CityDatasetPaths,
  CityFeatureFlags,
  CityId,
  CityMapConfig,
  CityStatus,
  DataProvider,
  DataProviderHealth,
  GeoBounds,
  GeoPoint,
  OperatorId,
  ProviderId,
  ServiceClassRule,
  StopNameNormalizationRule,
  TransitMode,
  TransitOperator,
}

/** Complete configuration bundle registered for a single city. */
export interface CityConfigBundle {
  city: City
  operators: readonly TransitOperator[]
  providers: readonly DataProvider[]
  /** Optional fallback color lookup for Metro/rail line IDs in 3D renderers. */
  metroLineColors?: Readonly<Record<string, string>>
}

export interface CityValidationIssue {
  cityId: CityId
  severity: 'error' | 'warning'
  field: string
  message: string
}
