import { isCityOperational } from '../core/models/city.ts'
import { BENGALURU_BUNDLE } from './bengaluru/config.ts'
import { MANGALURU_BUNDLE } from './mangaluru/config.ts'
import { MYSURU_BUNDLE } from './mysuru/config.ts'
import type { City, CityConfigBundle, CityId, CityValidationIssue } from './types.ts'
import { validateCityRegistry } from './validation.ts'

export const CITY_BUNDLES: readonly CityConfigBundle[] = [
  BENGALURU_BUNDLE,
  MANGALURU_BUNDLE,
  MYSURU_BUNDLE,
]

const BUNDLE_BY_ID = new Map<CityId, CityConfigBundle>(
  CITY_BUNDLES.map((bundle) => [bundle.city.id, bundle]),
)

const DEFAULT_BUNDLE: CityConfigBundle =
  CITY_BUNDLES.find((bundle) => bundle.city.isDefault) ?? BENGALURU_BUNDLE

const REGISTRY_VALIDATION_ISSUES: readonly CityValidationIssue[] =
  validateCityRegistry(CITY_BUNDLES)

const REGISTRY_ERRORS = REGISTRY_VALIDATION_ISSUES.filter((issue) => issue.severity === 'error')
if (REGISTRY_ERRORS.length > 0 && typeof console !== 'undefined') {
  console.error('City registry validation errors:', REGISTRY_ERRORS)
}

export function getCityRegistryValidationIssues(): readonly CityValidationIssue[] {
  return REGISTRY_VALIDATION_ISSUES
}

export function listCityBundles(): readonly CityConfigBundle[] {
  return CITY_BUNDLES
}

export function listCities(): readonly City[] {
  return CITY_BUNDLES.map((bundle) => bundle.city)
}

/** Cities that users can actively select in the app shell (excludes planned/upcoming cities). */
export function listSelectableCities(): readonly City[] {
  return CITY_BUNDLES.filter((bundle) => isCityOperational(bundle.city)).map(
    (bundle) => bundle.city,
  )
}

export function isCityId(value: unknown): value is CityId {
  return typeof value === 'string' && BUNDLE_BY_ID.has(value)
}

export function isSelectableCityId(value: unknown): value is CityId {
  if (typeof value !== 'string') return false
  const bundle = BUNDLE_BY_ID.get(value)
  return Boolean(bundle && isCityOperational(bundle.city))
}

export function getDefaultCity(): City {
  return DEFAULT_BUNDLE.city
}

export function getDefaultCityBundle(): CityConfigBundle {
  return DEFAULT_BUNDLE
}

export function getCityBundle(cityId: CityId | null | undefined): CityConfigBundle | undefined {
  if (!cityId) return undefined
  return BUNDLE_BY_ID.get(cityId)
}

export function getCity(cityId: CityId | null | undefined): City | undefined {
  return getCityBundle(cityId)?.city
}

export * from './types.ts'
