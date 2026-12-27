import { isValidGeoPoint } from '../core/geo.ts'
import type { CityConfigBundle, CityValidationIssue } from './types.ts'

const CITY_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Validates a single city configuration bundle for structural & safety invariants. */
export function validateCityBundle(bundle: CityConfigBundle): CityValidationIssue[] {
  const issues: CityValidationIssue[] = []
  const { city, operators, providers } = bundle
  const push = (severity: 'error' | 'warning', field: string, message: string) => {
    issues.push({ cityId: city.id, severity, field, message })
  }

  if (!CITY_ID_PATTERN.test(city.id)) {
    push('error', 'city.id', `City ID "${city.id}" must be lowercase kebab-case.`)
  }
  if (!city.name.trim()) {
    push('error', 'city.name', 'City name must not be empty.')
  }
  if (city.enabledModes.length === 0) {
    push('error', 'city.enabledModes', 'City must declare at least one enabled transport mode.')
  }
  if (!city.enabledModes.includes(city.defaultMode)) {
    push(
      'error',
      'city.defaultMode',
      `Default mode "${city.defaultMode}" must be included in enabledModes.`,
    )
  }
  if (!isValidGeoPoint(city.map.center)) {
    push('error', 'city.map.center', 'Map center must be a valid finite WGS84 coordinate.')
  }
  if (!isValidGeoPoint(city.map.projectionAnchor)) {
    push(
      'error',
      'city.map.projectionAnchor',
      'Projection anchor must be a valid finite WGS84 coordinate.',
    )
  }
  if (city.map.minZoom > city.map.defaultZoom || city.map.defaultZoom > city.map.maxZoom) {
    push('error', 'city.map.zoom', 'Zoom levels must satisfy minZoom <= defaultZoom <= maxZoom.')
  }
  if (city.map.maxBounds) {
    const [[west, south], [east, north]] = city.map.maxBounds
    if (
      !isValidGeoPoint({ lat: south, lon: west }) ||
      !isValidGeoPoint({ lat: north, lon: east }) ||
      west >= east ||
      south >= north
    ) {
      push('error', 'city.map.maxBounds', 'maxBounds must satisfy west < east and south < north.')
    }
  }
  if (city.features.hasMetro && !city.enabledModes.includes('metro')) {
    push('error', 'city.features.hasMetro', 'hasMetro cannot be true when metro mode is disabled.')
  }
  if (!city.features.hasMetro && city.enabledModes.includes('metro')) {
    push('error', 'city.enabledModes', 'metro mode cannot be enabled when hasMetro is false.')
  }
  if (city.features.hasLiveBusTracking && city.availability.busRealtime !== 'live') {
    push(
      'error',
      'city.features.hasLiveBusTracking',
      'hasLiveBusTracking requires availability.busRealtime === "live".',
    )
  }
  if (city.features.hasLiveBusTracking) {
    const hasLiveProvider = providers.some(
      (provider) =>
        provider.enabled &&
        provider.isLiveSource &&
        provider.modes.includes('bus') &&
        provider.cityId === city.id,
    )
    if (!hasLiveProvider) {
      push(
        'error',
        'providers',
        'hasLiveBusTracking is true, but no enabled live bus DataProvider is configured.',
      )
    }
  }
  if (city.features.has3DCityTiles && city.availability.city3DTiles !== 'ready') {
    push(
      'error',
      'city.features.has3DCityTiles',
      'has3DCityTiles requires availability.city3DTiles === "ready".',
    )
  }
  if (city.status === 'planned') {
    if (
      city.features.hasLiveBusTracking ||
      city.features.hasMetro ||
      city.features.has3DCityTiles
    ) {
      push(
        'error',
        'city.features',
        'Planned cities must not enable live tracking, metro, or 3D city tiles.',
      )
    }
  }

  const operatorIds = new Set<string>()
  for (const op of operators) {
    if (operatorIds.has(op.id)) {
      push('error', 'operators', `Duplicate operator ID "${op.id}".`)
    }
    operatorIds.add(op.id)
    if (op.cityId !== city.id) {
      push(
        'error',
        `operators.${op.id}`,
        `Operator cityId "${op.cityId}" does not match "${city.id}".`,
      )
    }
  }
  for (const id of city.operatorIds) {
    if (!operatorIds.has(id)) {
      push(
        'error',
        'city.operatorIds',
        `Listed operator ID "${id}" is missing from operators array.`,
      )
    }
  }

  const providerIds = new Set<string>()
  for (const provider of providers) {
    if (providerIds.has(provider.id)) {
      push('error', 'providers', `Duplicate provider ID "${provider.id}".`)
    }
    providerIds.add(provider.id)
    if (provider.cityId !== city.id) {
      push(
        'error',
        `providers.${provider.id}`,
        `Provider cityId "${provider.cityId}" does not match "${city.id}".`,
      )
    }
    for (const opId of provider.operatorIds) {
      if (!operatorIds.has(opId)) {
        push(
          'error',
          `providers.${provider.id}`,
          `Provider references unknown operator ID "${opId}".`,
        )
      }
    }
  }
  for (const id of city.providerIds) {
    if (!providerIds.has(id)) {
      push(
        'error',
        'city.providerIds',
        `Listed provider ID "${id}" is missing from providers array.`,
      )
    }
  }

  return issues
}

/** Validates an entire city registry, including uniqueness and default-city checks. */
export function validateCityRegistry(bundles: readonly CityConfigBundle[]): CityValidationIssue[] {
  const issues: CityValidationIssue[] = []
  const seenIds = new Set<string>()
  let defaultCount = 0

  for (const bundle of bundles) {
    if (seenIds.has(bundle.city.id)) {
      issues.push({
        cityId: bundle.city.id,
        severity: 'error',
        field: 'registry',
        message: `Duplicate city ID "${bundle.city.id}" in registry.`,
      })
    }
    seenIds.add(bundle.city.id)
    if (bundle.city.isDefault) defaultCount += 1
    issues.push(...validateCityBundle(bundle))
  }

  if (defaultCount !== 1) {
    issues.push({
      cityId: 'registry',
      severity: 'error',
      field: 'isDefault',
      message: `Registry must define exactly one default city (found ${defaultCount}).`,
    })
  }

  return issues
}
