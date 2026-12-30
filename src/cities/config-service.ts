import { createLocalProjection, maxBoundsToGeoBounds, type LocalProjection } from '../core/geo.ts'
import { isCityOperational } from '../core/models/city.ts'
import { getCityBundle, getDefaultCityBundle } from './index.ts'
import type {
  City,
  CityConfigBundle,
  CityDatasetPaths,
  CityId,
  DataProvider,
  GeoBounds,
  TransitMode,
  TransitOperator,
} from './types.ts'

const PROJECTION_CACHE = new Map<CityId, LocalProjection>()

export interface ResolvedCityConfig {
  readonly bundle: CityConfigBundle
  readonly city: City
  readonly isFallback: boolean
  readonly requestedCityId?: string
  readonly projection: LocalProjection
  readonly bounds?: GeoBounds
}

/**
 * Resolves a requested city ID into a strongly typed active city configuration.
 * Safely falls back to Bengaluru for missing, unknown, or non-selectable (planned) IDs.
 */
export function resolveCityConfig(requestedCityId?: string | null): ResolvedCityConfig {
  const normalized = requestedCityId?.trim().toLowerCase()
  const bundle = normalized ? getCityBundle(normalized) : undefined
  const selectable = bundle && isCityOperational(bundle.city) ? bundle : undefined
  const resolved = selectable ?? getDefaultCityBundle()
  const isFallback = Boolean(normalized && !selectable)
  return {
    bundle: resolved,
    city: resolved.city,
    isFallback,
    requestedCityId: requestedCityId ?? undefined,
    projection: getCityProjection(resolved.city),
    bounds: getCityBounds(resolved.city),
  }
}

export function getCityProjection(city: City): LocalProjection {
  let projection = PROJECTION_CACHE.get(city.id)
  if (!projection) {
    projection = createLocalProjection(city.map.projectionAnchor.lat, city.map.projectionAnchor.lon)
    PROJECTION_CACHE.set(city.id, projection)
  }
  return projection
}

export function getCityBounds(city: City): GeoBounds | undefined {
  return city.map.maxBounds ? maxBoundsToGeoBounds(city.map.maxBounds) : undefined
}

export function getEnabledModes(cityId: CityId): readonly TransitMode[] {
  return getCityBundle(cityId)?.city.enabledModes ?? []
}

export function isModeEnabledForCity(city: City, mode: TransitMode): boolean {
  return city.enabledModes.includes(mode)
}

export function getCityOperators(
  cityId: CityId,
  options?: { mode?: TransitMode; verifiedOnly?: boolean },
): readonly TransitOperator[] {
  const bundle = getCityBundle(cityId)
  if (!bundle) return []
  return bundle.operators.filter((op) => {
    if (options?.mode && !op.modes.includes(options.mode)) return false
    if (options?.verifiedOnly && !op.dataVerified) return false
    return true
  })
}

export function getCityProviders(
  cityId: CityId,
  options?: { mode?: TransitMode; enabledOnly?: boolean; liveOnly?: boolean },
): readonly DataProvider[] {
  const bundle = getCityBundle(cityId)
  if (!bundle) return []
  return bundle.providers.filter((provider) => {
    if (options?.mode && !provider.modes.includes(options.mode)) return false
    if (options?.enabledOnly && !provider.enabled) return false
    if (options?.liveOnly && !provider.isLiveSource) return false
    return true
  })
}

export function getLiveBusProviders(cityId: CityId): readonly DataProvider[] {
  return getCityProviders(cityId, { mode: 'bus', enabledOnly: true, liveOnly: true })
}

export function canTrackLiveBuses(city: City): boolean {
  return (
    city.features.hasLiveBusTracking &&
    city.availability.busRealtime === 'live' &&
    getLiveBusProviders(city.id).length > 0
  )
}

export function getDatasetPath<K extends keyof CityDatasetPaths>(
  city: City,
  dataset: K,
): string | undefined {
  if (
    (dataset === 'busRoutes' ||
      dataset === 'busStops' ||
      dataset === 'busShapes' ||
      dataset === 'busPatternsBase' ||
      dataset === 'busTimetableBase' ||
      dataset === 'busManifest' ||
      dataset === 'busSchedules') &&
    city.availability.busStatic !== 'ready'
  ) {
    return undefined
  }
  if (
    (dataset === 'metroNetwork' ||
      dataset === 'metroShapes' ||
      dataset === 'metroSchedules' ||
      dataset === 'metroPlannedNetwork' ||
      dataset === 'metroInfrastructure' ||
      dataset === 'metroFares' ||
      dataset === 'metroGtfsFares' ||
      dataset === 'metroFareMetadata') &&
    (!city.features.hasMetro || city.availability.metroStatic !== 'ready')
  ) {
    return undefined
  }
  if (
    dataset === 'city3DTilesBase' &&
    (!city.features.has3DCityTiles || city.availability.city3DTiles !== 'ready')
  ) {
    return undefined
  }
  return city.datasets[dataset]
}

export function getDatasetAvailabilityStatus(
  city: City,
  mode: TransitMode,
): {
  staticAvailable: boolean
  liveAvailable: boolean
  reason?: string
} {
  if (!isModeEnabledForCity(city, mode)) {
    return {
      staticAvailable: false,
      liveAvailable: false,
      reason: `${mode} is not available in ${city.name}.`,
    }
  }
  if (mode === 'bus') {
    const staticAvailable = city.availability.busStatic === 'ready'
    const liveAvailable = canTrackLiveBuses(city)
    if (!staticAvailable && !liveAvailable) {
      return {
        staticAvailable: false,
        liveAvailable: false,
        reason:
          city.statusNote ??
          `Static bus routes and live tracking are not yet available for ${city.name}.`,
      }
    }
    if (!liveAvailable) {
      return {
        staticAvailable: true,
        liveAvailable: false,
        reason: `Live bus tracking is unavailable for ${city.name}. Showing static route data only.`,
      }
    }
    return { staticAvailable: true, liveAvailable: true }
  }
  if (mode === 'metro') {
    const staticAvailable = city.features.hasMetro && city.availability.metroStatic === 'ready'
    return {
      staticAvailable,
      liveAvailable: false,
      reason: staticAvailable
        ? 'Metro positions are schedule-estimated.'
        : `Metro is not available in ${city.name}.`,
    }
  }
  return {
    staticAvailable: false,
    liveAvailable: false,
    reason: `${mode} is not yet supported in ${city.name}.`,
  }
}

export function getCityMetroLineColors(cityId: CityId): Readonly<Record<string, string>> {
  return getCityBundle(cityId)?.metroLineColors ?? {}
}

export function getCityStorageKey(cityId: CityId, suffix: string, version = 1): string {
  return `namma-radar:v${version}:${cityId}:${suffix}`
}
