import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  canTrackLiveBuses,
  getCityOperators,
  getCityProviders,
  getCityStorageKey,
  getDatasetAvailabilityStatus,
  getDatasetPath,
  isModeEnabledForCity,
  resolveCityConfig,
  type ResolvedCityConfig,
} from '../cities/config-service.ts'
import {
  listCities,
  listSelectableCities,
  type City,
  type CityDatasetPaths,
  type CityId,
  type DataProvider,
  type TransitMode,
  type TransitOperator,
} from '../cities/index.ts'
import {
  CITY_QUERY_PARAM,
  buildCitySearch,
  resolveCityFromSearch,
  type CityUrlSyncResult,
} from '../cities/url-sync.ts'
import { cityCacheManager } from '../data/cache.ts'
import { journeyGraphCache } from '../core/transit/journey/graph.ts'
import { clearCityStreetsCache } from '../features/city/city-streets.ts'
import { clearCityTilesCache } from '../features/city/city-tiles.ts'
import type { LocalProjection } from '../core/geo.ts'

export { CITY_QUERY_PARAM, buildCitySearch, resolveCityFromSearch, type CityUrlSyncResult }

export interface CityContextValue {
  resolved: ResolvedCityConfig
  city: City
  cityId: CityId
  cityEpoch: number
  isFallbackCity: boolean
  invalidRequestedCity?: string
  cities: readonly City[]
  selectableCities: readonly City[]
  operators: readonly TransitOperator[]
  providers: readonly DataProvider[]
  projection: LocalProjection
  canTrackLiveBus: boolean
  busAvailability: ReturnType<typeof getDatasetAvailabilityStatus>
  isModeEnabled: (mode: TransitMode) => boolean
  getDatasetUrl: <K extends keyof CityDatasetPaths>(dataset: K) => string | undefined
  getCityAbortSignal: () => AbortSignal
  selectCity: (nextCityId: CityId) => boolean
  readCityPreference: (key: string) => string | null
  writeCityPreference: (key: string, value: string) => void
  dismissFallbackNotice: () => void
}

const CityContext = createContext<CityContextValue | null>(null)

export interface CityProviderProps {
  children: ReactNode
  initialCityId?: CityId
}

export function CityProvider({ children, initialCityId }: CityProviderProps) {
  const initialResolution = useMemo<ResolvedCityConfig>(() => {
    if (initialCityId) return resolveCityConfig(initialCityId)
    if (typeof window === 'undefined') return resolveCityConfig(undefined)
    const params = new URLSearchParams(window.location.search)
    return resolveCityConfig(params.get(CITY_QUERY_PARAM))
  }, [initialCityId])

  const [resolved, setResolved] = useState<ResolvedCityConfig>(initialResolution)
  const [cityEpoch, setCityEpoch] = useState(0)
  const [dismissedFallback, setDismissedFallback] = useState(false)
  const cityAbortRef = useRef<AbortController>(new AbortController())
  const activeCityIdRef = useRef<CityId>(initialResolution.city.id)

  const applyCityTransition = useCallback(
    (nextCityId: CityId, options?: { updateHistory?: 'push' | 'replace' | 'none' }) => {
      const nextResolved = resolveCityConfig(nextCityId)
      const previousCityId = activeCityIdRef.current
      if (nextResolved.city.id === previousCityId) {
        return !nextResolved.isFallback
      }

      // Abort all pending requests for the outgoing city and clear its runtime caches.
      cityAbortRef.current.abort()
      cityAbortRef.current = new AbortController()
      cityCacheManager.clearCity(previousCityId)
      journeyGraphCache.clearCity(previousCityId)
      clearCityStreetsCache(previousCityId)
      clearCityTilesCache(previousCityId)

      activeCityIdRef.current = nextResolved.city.id
      setResolved(nextResolved)
      setCityEpoch((epoch) => epoch + 1)
      setDismissedFallback(false)

      if (typeof window !== 'undefined' && options?.updateHistory !== 'none') {
        const nextSearch = buildCitySearch(window.location.search, nextResolved.city.id)
        const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`
        if (options?.updateHistory === 'push') {
          window.history.pushState({ cityId: nextResolved.city.id }, '', nextUrl)
        } else {
          window.history.replaceState({ cityId: nextResolved.city.id }, '', nextUrl)
        }
      }

      return !nextResolved.isFallback
    },
    [],
  )

  // Clean invalid `?city=` parameter from the address bar on initial mount while keeping notice.
  useEffect(() => {
    if (typeof window === 'undefined' || !initialResolution.isFallback) return
    const nextSearch = buildCitySearch(window.location.search, initialResolution.city.id)
    const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`
    window.history.replaceState({ cityId: initialResolution.city.id }, '', nextUrl)
  }, [initialResolution.city.id, initialResolution.isFallback])

  // Sync with browser back/forward navigation.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const handlePopState = () => {
      const fromUrl = resolveCityFromSearch(window.location.search)
      if (fromUrl.cityId !== activeCityIdRef.current) {
        applyCityTransition(fromUrl.cityId, { updateHistory: 'none' })
      }
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [applyCityTransition])

  // Persist last selected operational city and sync document title for assistive tech & tabs.
  useEffect(() => {
    if (typeof window === 'undefined') return
    if (typeof document !== 'undefined') {
      document.title = `${resolved.city.branding.appName} — ${resolved.city.name}`
    }
    try {
      window.localStorage.setItem('namma-radar:v1:last-city', resolved.city.id)
    } catch {
      // Ignore storage quota/privacy failures.
    }
  }, [resolved.city.branding.appName, resolved.city.id, resolved.city.name])

  // Abort active requests when provider unmounts.
  useEffect(() => {
    return () => {
      cityAbortRef.current.abort()
    }
  }, [])

  const selectCity = useCallback(
    (nextCityId: CityId): boolean => applyCityTransition(nextCityId, { updateHistory: 'push' }),
    [applyCityTransition],
  )

  const getCityAbortSignal = useCallback(() => cityAbortRef.current.signal, [])

  const readCityPreference = useCallback(
    (key: string): string | null => {
      if (typeof window === 'undefined') return null
      try {
        return window.localStorage.getItem(getCityStorageKey(resolved.city.id, key))
      } catch {
        return null
      }
    },
    [resolved.city.id],
  )

  const writeCityPreference = useCallback(
    (key: string, value: string): void => {
      if (typeof window === 'undefined') return
      try {
        window.localStorage.setItem(getCityStorageKey(resolved.city.id, key), value)
      } catch {
        // Ignore storage failures.
      }
    },
    [resolved.city.id],
  )

  const value = useMemo<CityContextValue>(
    () => ({
      resolved,
      city: resolved.city,
      cityId: resolved.city.id,
      cityEpoch,
      isFallbackCity: resolved.isFallback && !dismissedFallback,
      invalidRequestedCity: resolved.isFallback ? resolved.requestedCityId : undefined,
      cities: listCities(),
      selectableCities: listSelectableCities(),
      operators: getCityOperators(resolved.city.id),
      providers: getCityProviders(resolved.city.id),
      projection: resolved.projection,
      canTrackLiveBus: canTrackLiveBuses(resolved.city),
      busAvailability: getDatasetAvailabilityStatus(resolved.city, 'bus'),
      isModeEnabled: (mode) => isModeEnabledForCity(resolved.city, mode),
      getDatasetUrl: (dataset) => getDatasetPath(resolved.city, dataset),
      getCityAbortSignal,
      selectCity,
      readCityPreference,
      writeCityPreference,
      dismissFallbackNotice: () => setDismissedFallback(true),
    }),
    [
      cityEpoch,
      dismissedFallback,
      getCityAbortSignal,
      readCityPreference,
      resolved,
      selectCity,
      writeCityPreference,
    ],
  )

  return <CityContext.Provider value={value}>{children}</CityContext.Provider>
}

export function useCity(): CityContextValue {
  const context = useContext(CityContext)
  if (!context) {
    throw new Error('useCity must be used within a CityProvider')
  }
  return context
}
