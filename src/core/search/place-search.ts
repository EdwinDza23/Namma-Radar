/**
 * Unified Google-Maps-style place search & autocomplete service.
 *
 * Architecture:
 * - Reuses existing local BMTC/Metro search helpers (`filterBmtcRoutes`, `filterBmtcStops`,
 *   `searchMetroStations`, `searchMetroLines`) without duplicating matching logic.
 * - Uses Komoot Photon (OpenStreetMap/OpenSearch) for real-time search-as-you-type autocomplete:
 *   supports prefix matching, partial queries, typos, and location bias with zero API key needed.
 * - Falls back to OpenStreetMap Nominatim only on explicit submit (Enter) or when Photon fails,
 *   complying with Nominatim's usage policy.
 * - Exposes a `PlaceGeocodingProvider` interface so a backend-proxied Google Places Autocomplete
 *   provider can be plugged in later without embedding raw secrets in `VITE_*` variables.
 */

export type PlaceSuggestionKind =
  | 'locality'
  | 'address'
  | 'road'
  | 'landmark'
  | 'poi'
  | 'metro_station'
  | 'metro_line'
  | 'bus_stop'
  | 'bus_route'
  | 'recent'

export type PlaceSuggestionSource = 'local' | 'photon' | 'nominatim' | 'recent'

export type PlaceSearchLocationBias = {
  lat: number
  lon: number
  cityName?: string
  stateName?: string
  countryCode?: string
}

export type PlaceSuggestion = {
  id: string
  kind: PlaceSuggestionKind
  source: PlaceSuggestionSource
  /** Primary display title (e.g. "JP Nagar 6th Phase"). */
  primaryText: string
  /** Secondary address / locality / context (e.g. "Bengaluru, Karnataka"). */
  secondaryText: string
  /** Geographic coordinates when selecting this result moves the map. */
  lat?: number
  lon?: number
  /** Suggested MapLibre zoom level when focusing this place. */
  zoom?: number
  /** Optional bounding box [south, north, west, east]. */
  bounds?: [number, number, number, number]
  /** Optional local entity references so selection can reuse existing app handlers. */
  routeId?: string
  stopId?: string
  metroStationId?: string
  metroLineId?: string
  /** Route/line badge text (e.g. "500D" or "Purple Line"). */
  badge?: string
  /** Optional hex accent color for metro lines / badges. */
  color?: string
  /** Optional live count or metadata note (e.g. "12 live"). */
  meta?: string
  /** Whether the place is within the active city bias area (e.g. Bengaluru). */
  inActiveCity?: boolean
  /** Straight-line distance in meters from the active city center (used for ranking). */
  distanceMeters?: number
  /** Internal ranking score (lower is better). */
  rankScore?: number
}

export type PlaceGeocodingResult = {
  suggestions: PlaceSuggestion[]
  provider: 'photon' | 'nominatim' | 'cache'
  attribution: string
}

export interface PlaceGeocodingProvider {
  readonly id: string
  readonly attribution: string
  autocomplete(
    query: string,
    bias: PlaceSearchLocationBias,
    options?: { signal?: AbortSignal; limit?: number },
  ): Promise<PlaceGeocodingResult>
}

export type SelectedPlaceMarker = {
  id: string
  name: string
  subtitle: string
  lat: number
  lon: number
  zoom: number
  kind: PlaceSuggestionKind
}

export type RecentSearchEntry = {
  id: string
  kind: PlaceSuggestionKind
  primaryText: string
  secondaryText: string
  lat?: number
  lon?: number
  zoom?: number
  routeId?: string
  stopId?: string
  metroStationId?: string
  metroLineId?: string
  badge?: string
  color?: string
  savedAt: number
}

export const DEFAULT_BENGALURU_BIAS: PlaceSearchLocationBias = {
  lat: 12.9716,
  lon: 77.5946,
  cityName: 'Bengaluru',
  stateName: 'Karnataka',
  countryCode: 'IN',
}

export const OSM_PLACE_ATTRIBUTION = 'Search © OpenStreetMap contributors · Photon'
const PHOTON_API_URL = 'https://photon.komoot.io/api/'
const NOMINATIM_API_URL = 'https://nominatim.openstreetmap.org/search'
const RECENT_SEARCHES_KEY = 'namma-radar-recent-searches-v1'
const MAX_RECENT_SEARCHES = 6
const CACHE_TTL_MS = 5 * 60_000
const MAX_CACHE_ENTRIES = 64

/** Rough India bounding box [minLon, minLat, maxLon, maxLat]. */
const INDIA_BBOX = {
  minLon: 68.1,
  minLat: 6.5,
  maxLon: 97.4,
  maxLat: 35.8,
}

/** Bengaluru metropolitan bounds for priority boosting. */
const BENGALURU_METRO_RADIUS_METERS = 38_000

const BENGALURU_ALIASES = ['bengaluru', 'bangalore', 'blr', 'bengaluru urban']

type PhotonFeature = {
  geometry?: { coordinates?: [number, number] }
  properties?: {
    osm_id?: number
    osm_type?: string
    osm_key?: string
    osm_value?: string
    type?: string
    name?: string
    street?: string
    housenumber?: string
    district?: string
    locality?: string
    suburb?: string
    neighbourhood?: string
    city?: string
    town?: string
    village?: string
    county?: string
    state?: string
    postcode?: string
    country?: string
    countrycode?: string
    extent?: [number, number, number, number] // [west, north, east, south]
  }
}

type PhotonResponse = {
  features?: PhotonFeature[]
}

type NominatimItem = {
  place_id?: number
  osm_type?: string
  osm_id?: number
  lat?: string
  lon?: string
  name?: string
  display_name?: string
  category?: string
  type?: string
  class?: string
  boundingbox?: [string, string, string, string] // [south, north, west, east]
  address?: {
    road?: string
    house_number?: string
    neighbourhood?: string
    suburb?: string
    city_district?: string
    city?: string
    town?: string
    village?: string
    county?: string
    state?: string
    postcode?: string
    country?: string
    country_code?: string
  }
}

function approxDistanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180
  const dLat = (lat2 - lat1) * rad
  const dLon = (lon2 - lon1) * rad
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

export function normalizePlaceSearchKey(text: string): string {
  return text
    .toLocaleLowerCase()
    .replace(/\b(bangalore|bengaluru urban)\b/g, 'bengaluru')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function isInIndia(lat: number, lon: number, countryCode?: string): boolean {
  if (countryCode) return countryCode.toUpperCase() === 'IN'
  return (
    lat >= INDIA_BBOX.minLat &&
    lat <= INDIA_BBOX.maxLat &&
    lon >= INDIA_BBOX.minLon &&
    lon <= INDIA_BBOX.maxLon
  )
}

function isCityMatch(text: string | undefined, bias: PlaceSearchLocationBias): boolean {
  if (!text) return false
  const lower = text.toLocaleLowerCase()
  const biasCity = bias.cityName?.toLocaleLowerCase()
  if (biasCity && lower.includes(biasCity)) return true
  if (!biasCity || biasCity === 'bengaluru') {
    return BENGALURU_ALIASES.some((alias) => lower.includes(alias))
  }
  return false
}

function classifyOsmPlace(
  osmKey?: string,
  osmValue?: string,
  photonType?: string,
  name?: string,
): { kind: PlaceSuggestionKind; zoom: number } {
  const key = (osmKey ?? '').toLowerCase()
  const val = (osmValue ?? '').toLowerCase()
  const type = (photonType ?? '').toLowerCase()
  const lowerName = (name ?? '').toLowerCase()

  if (
    val === 'subway_entrance' ||
    val === 'station' ||
    val === 'halt' ||
    val === 'railway' ||
    lowerName.includes('metro station') ||
    lowerName.endsWith(' metro')
  ) {
    if (key === 'railway' || key === 'public_transport' || lowerName.includes('metro')) {
      return { kind: 'metro_station', zoom: 16 }
    }
  }

  if (
    val === 'bus_stop' ||
    val === 'bus_station' ||
    lowerName.includes('bus stand') ||
    lowerName.includes('bus station') ||
    lowerName.includes('ttmc')
  ) {
    return { kind: 'bus_stop', zoom: 16 }
  }

  if (
    key === 'place' ||
    type === 'district' ||
    type === 'city' ||
    type === 'locality' ||
    type === 'state' ||
    type === 'country'
  ) {
    if (val === 'country' || type === 'country') return { kind: 'locality', zoom: 5.5 }
    if (val === 'state' || type === 'state') return { kind: 'locality', zoom: 7 }
    if (val === 'city' || type === 'city') return { kind: 'locality', zoom: 11.5 }
    if (val === 'town') return { kind: 'locality', zoom: 12.5 }
    if (val === 'suburb' || val === 'city_district' || type === 'district') {
      return { kind: 'locality', zoom: 14 }
    }
    return { kind: 'locality', zoom: 14.5 }
  }

  if (key === 'highway' || type === 'street') {
    return { kind: 'road', zoom: 15.8 }
  }

  if (type === 'house' || val === 'house' || key === 'building') {
    return { kind: 'address', zoom: 17 }
  }

  if (
    key === 'tourism' ||
    key === 'historic' ||
    key === 'leisure' ||
    key === 'natural' ||
    key === 'waterway'
  ) {
    return { kind: 'landmark', zoom: 15.5 }
  }

  if (
    key === 'amenity' ||
    key === 'shop' ||
    key === 'office' ||
    key === 'healthcare' ||
    key === 'education'
  ) {
    return { kind: 'poi', zoom: 16.5 }
  }

  return { kind: 'landmark', zoom: 15 }
}

function dedupeParts(parts: (string | undefined)[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of parts) {
    const clean = raw?.trim()
    if (!clean) continue
    const key = normalizePlaceSearchKey(clean)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(clean)
  }
  return out
}

function buildSecondaryText(
  primary: string,
  parts: (string | undefined)[],
  fallback = 'India',
): string {
  const primaryKey = normalizePlaceSearchKey(primary)
  const unique = dedupeParts(parts).filter((part) => {
    const key = normalizePlaceSearchKey(part)
    return key && key !== primaryKey
  })
  return unique.slice(0, 3).join(', ') || fallback
}

function scorePlaceMatch(
  primary: string,
  secondary: string,
  query: string,
  kind: PlaceSuggestionKind,
  inActiveCity: boolean,
  distanceMeters: number | undefined,
): number {
  const q = normalizePlaceSearchKey(query)
  const p = normalizePlaceSearchKey(primary)
  const s = normalizePlaceSearchKey(secondary)
  const qTokens = q.split(' ').filter(Boolean)

  let score = 0

  // Text match quality
  if (p === q) score += 0
  else if (p.startsWith(q)) score += 12
  else if (qTokens.length > 0 && qTokens.every((t) => p.includes(t))) score += 26
  else if (p.includes(q)) score += 32
  else if (qTokens.length > 0 && qTokens.every((t) => `${p} ${s}`.includes(t))) score += 48
  else score += 70

  // City priority: Bengaluru / active city results lead cleanly
  if (inActiveCity) {
    score -= 22
  } else if (distanceMeters !== undefined && distanceMeters < 180_000) {
    score -= 4
  }

  // Slight preference for localities and transit stations on ambiguous area queries
  if (kind === 'locality') score -= 4
  else if (kind === 'metro_station') score -= 3
  else if (kind === 'bus_stop') score -= 2
  else if (kind === 'landmark') score -= 1

  // Tie-break with proximity when inside the active city
  if (distanceMeters !== undefined && Number.isFinite(distanceMeters)) {
    score += Math.min(18, distanceMeters / 50_000)
  }

  return score
}

export function mapPhotonFeatureToSuggestion(
  feature: PhotonFeature,
  query: string,
  bias: PlaceSearchLocationBias,
): PlaceSuggestion | null {
  const coords = feature.geometry?.coordinates
  const props = feature.properties
  if (!coords || coords.length < 2 || !props) return null
  const [lon, lat] = coords
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  if (!isInIndia(lat, lon, props.countrycode)) return null

  const primaryText =
    props.name?.trim() ||
    (props.housenumber && props.street
      ? `${props.housenumber} ${props.street}`
      : props.street?.trim()) ||
    props.suburb?.trim() ||
    props.locality?.trim() ||
    props.district?.trim() ||
    props.city?.trim()
  if (!primaryText) return null

  const cityLabel = props.city || props.town || props.village || props.county
  const secondaryText = buildSecondaryText(primaryText, [
    props.neighbourhood,
    props.suburb,
    props.locality,
    props.district && props.district !== cityLabel ? props.district : undefined,
    cityLabel,
    props.state,
  ])

  const { kind, zoom } = classifyOsmPlace(props.osm_key, props.osm_value, props.type, primaryText)
  const distanceMeters = approxDistanceMeters(bias.lat, bias.lon, lat, lon)
  const inActiveCity =
    distanceMeters <= BENGALURU_METRO_RADIUS_METERS ||
    isCityMatch(cityLabel, bias) ||
    isCityMatch(props.district, bias)

  const id = `photon:${props.osm_type ?? 'n'}:${props.osm_id ?? `${lat.toFixed(5)},${lon.toFixed(5)}`}`
  const bounds: [number, number, number, number] | undefined =
    props.extent && props.extent.length === 4
      ? [props.extent[3], props.extent[1], props.extent[0], props.extent[2]]
      : undefined

  return {
    id,
    kind,
    source: 'photon',
    primaryText,
    secondaryText,
    lat,
    lon,
    zoom,
    bounds,
    inActiveCity,
    distanceMeters,
    rankScore: scorePlaceMatch(primaryText, secondaryText, query, kind, inActiveCity, distanceMeters),
  }
}

export function mapNominatimItemToSuggestion(
  item: NominatimItem,
  query: string,
  bias: PlaceSearchLocationBias,
): PlaceSuggestion | null {
  const lat = Number(item.lat)
  const lon = Number(item.lon)
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  if (!isInIndia(lat, lon, item.address?.country_code)) return null

  const parts = (item.display_name ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
  const primaryText = item.name?.trim() || parts[0]
  if (!primaryText) return null

  const addr = item.address
  const cityLabel = addr?.city || addr?.town || addr?.village || addr?.county
  const secondaryText = buildSecondaryText(
    primaryText,
    addr
      ? [addr.neighbourhood, addr.suburb, addr.city_district, cityLabel, addr.state]
      : parts.slice(1, 4),
  )

  const { kind, zoom } = classifyOsmPlace(
    item.category ?? item.class,
    item.type,
    item.type,
    primaryText,
  )
  const distanceMeters = approxDistanceMeters(bias.lat, bias.lon, lat, lon)
  const inActiveCity =
    distanceMeters <= BENGALURU_METRO_RADIUS_METERS ||
    isCityMatch(cityLabel, bias) ||
    isCityMatch(item.display_name, bias)

  const bbox = item.boundingbox
  const bounds: [number, number, number, number] | undefined =
    bbox && bbox.length === 4
      ? [Number(bbox[0]), Number(bbox[1]), Number(bbox[2]), Number(bbox[3])]
      : undefined

  return {
    id: `nominatim:${item.osm_type ?? 'n'}:${item.osm_id ?? item.place_id ?? `${lat.toFixed(5)},${lon.toFixed(5)}`}`,
    kind,
    source: 'nominatim',
    primaryText,
    secondaryText,
    lat,
    lon,
    zoom,
    bounds,
    inActiveCity,
    distanceMeters,
    rankScore: scorePlaceMatch(primaryText, secondaryText, query, kind, inActiveCity, distanceMeters),
  }
}

/**
 * Deduplicates suggestions that represent the same real-world place (e.g. a local Namma Metro
 * station and a Photon copy within 350m with a matching normalized name) and sorts by rank.
 */
export function mergeAndRankSuggestions(
  groups: readonly (readonly PlaceSuggestion[])[],
  limit = 14,
): PlaceSuggestion[] {
  const flat = groups.flat()
  const kept: PlaceSuggestion[] = []

  for (const candidate of flat) {
    const cKey = normalizePlaceSearchKey(candidate.primaryText)
    const duplicateIndex = kept.findIndex((existing) => {
      if (existing.id === candidate.id) return true
      // Keep distinct routes/lines separate from physical places
      if (existing.kind === 'bus_route' || candidate.kind === 'bus_route') return false
      if (existing.kind === 'metro_line' || candidate.kind === 'metro_line') return false
      const eKey = normalizePlaceSearchKey(existing.primaryText)
      const sameName =
        eKey === cKey ||
        eKey.replace(/\b(metro station|station|bus stand|bus stop)\b/g, '').trim() ===
          cKey.replace(/\b(metro station|station|bus stand|bus stop)\b/g, '').trim()
      if (!sameName) return false
      if (
        existing.lat !== undefined &&
        existing.lon !== undefined &&
        candidate.lat !== undefined &&
        candidate.lon !== undefined
      ) {
        return approxDistanceMeters(existing.lat, existing.lon, candidate.lat, candidate.lon) < 350
      }
      return existing.secondaryText === candidate.secondaryText
    })

    if (duplicateIndex === -1) {
      kept.push(candidate)
    } else {
      const existing = kept[duplicateIndex]!
      // Prefer local transit data over remote geocoding copies when duplicated
      if (existing.source !== 'local' && candidate.source === 'local') {
        kept[duplicateIndex] = candidate
      }
    }
  }

  return kept
    .sort((a, b) => {
      const ra = a.rankScore ?? 50
      const rb = b.rankScore ?? 50
      if (ra !== rb) return ra - rb
      return (a.distanceMeters ?? Infinity) - (b.distanceMeters ?? Infinity)
    })
    .slice(0, limit)
}

type CacheEntry = { expiresAt: number; result: PlaceGeocodingResult }
const searchCache = new Map<string, CacheEntry>()

function readCache(key: string): PlaceGeocodingResult | undefined {
  const entry = searchCache.get(key)
  if (!entry) return undefined
  if (Date.now() > entry.expiresAt) {
    searchCache.delete(key)
    return undefined
  }
  // Refresh LRU order
  searchCache.delete(key)
  searchCache.set(key, entry)
  return { ...entry.result, provider: 'cache' }
}

function writeCache(key: string, result: PlaceGeocodingResult): void {
  if (searchCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = searchCache.keys().next().value
    if (oldest) searchCache.delete(oldest)
  }
  searchCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, result })
}

export function clearPlaceSearchCache(): void {
  searchCache.clear()
}

export const photonGeocodingProvider: PlaceGeocodingProvider = {
  id: 'photon',
  attribution: OSM_PLACE_ATTRIBUTION,
  async autocomplete(query, bias = DEFAULT_BENGALURU_BIAS, options) {
    const trimmed = query.trim()
    if (trimmed.length < 2) {
      return { suggestions: [], provider: 'photon', attribution: OSM_PLACE_ATTRIBUTION }
    }
    const limit = options?.limit ?? 12
    const cacheKey = `photon:${bias.lat.toFixed(2)}:${bias.lon.toFixed(2)}:${trimmed.toLowerCase()}`
    const cached = readCache(cacheKey)
    if (cached) return cached

    const params = new URLSearchParams({
      q: trimmed,
      lat: String(bias.lat),
      lon: String(bias.lon),
      limit: String(Math.max(limit * 2, 16)),
      lang: 'en',
      location_bias_scale: '0.35',
    })

    const response = await fetch(`${PHOTON_API_URL}?${params.toString()}`, {
      signal: options?.signal,
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) {
      throw new Error(`Place search request failed (${response.status})`)
    }
    const data = (await response.json()) as PhotonResponse
    const rawSuggestions = (data.features ?? [])
      .map((feature) => mapPhotonFeatureToSuggestion(feature, trimmed, bias))
      .filter((item): item is PlaceSuggestion => Boolean(item))

    const suggestions = mergeAndRankSuggestions([rawSuggestions], limit)
    const result: PlaceGeocodingResult = {
      suggestions,
      provider: 'photon',
      attribution: OSM_PLACE_ATTRIBUTION,
    }
    writeCache(cacheKey, result)
    return result
  },
}

/**
 * Fallback geocoding request via OSM Nominatim.
 * Only call on explicit Enter submit or when Photon fails — never on every keystroke.
 */
export async function fallbackNominatimSearch(
  query: string,
  bias: PlaceSearchLocationBias = DEFAULT_BENGALURU_BIAS,
  options?: { signal?: AbortSignal; limit?: number },
): Promise<PlaceGeocodingResult> {
  const trimmed = query.trim()
  if (trimmed.length < 2) {
    return {
      suggestions: [],
      provider: 'nominatim',
      attribution: 'Search © OpenStreetMap contributors · Nominatim',
    }
  }
  const limit = options?.limit ?? 8
  const cacheKey = `nominatim:${bias.lat.toFixed(2)}:${bias.lon.toFixed(2)}:${trimmed.toLowerCase()}`
  const cached = readCache(cacheKey)
  if (cached) return cached

  const params = new URLSearchParams({
    q: trimmed,
    format: 'jsonv2',
    addressdetails: '1',
    countrycodes: 'in',
    limit: String(limit),
    viewbox: `${bias.lon - 0.4},${bias.lat + 0.35},${bias.lon + 0.4},${bias.lat - 0.35}`,
    bounded: '0',
    'accept-language': 'en',
  })

  const response = await fetch(`${NOMINATIM_API_URL}?${params.toString()}`, {
    signal: options?.signal,
    headers: { Accept: 'application/json' },
  })
  if (!response.ok) {
    throw new Error(`Fallback search failed (${response.status})`)
  }
  const data = (await response.json()) as NominatimItem[]
  const raw = data
    .map((item) => mapNominatimItemToSuggestion(item, trimmed, bias))
    .filter((item): item is PlaceSuggestion => Boolean(item))

  const result: PlaceGeocodingResult = {
    suggestions: mergeAndRankSuggestions([raw], limit),
    provider: 'nominatim',
    attribution: 'Search © OpenStreetMap contributors · Nominatim',
  }
  writeCache(cacheKey, result)
  return result
}

/** Convenience helper returning Bengaluru-prioritized real-time suggestions with fallback. */
export async function searchPlaces(
  query: string,
  bias: PlaceSearchLocationBias = DEFAULT_BENGALURU_BIAS,
  options?: {
    signal?: AbortSignal
    limit?: number
    provider?: PlaceGeocodingProvider
    allowFallback?: boolean
  },
): Promise<PlaceGeocodingResult> {
  const provider = options?.provider ?? photonGeocodingProvider
  try {
    const primary = await provider.autocomplete(query, bias, options)
    if (primary.suggestions.length > 0 || !options?.allowFallback) return primary
    return await fallbackNominatimSearch(query, bias, options)
  } catch (error) {
    if (options?.signal?.aborted) throw error
    if (options?.allowFallback) {
      return await fallbackNominatimSearch(query, bias, options)
    }
    throw error
  }
}

/** Routes and stops exist in one city only. Bengaluru keeps the key it had before other cities. */
function recentSearchesKey(cityName = DEFAULT_BENGALURU_BIAS.cityName): string {
  return cityName === DEFAULT_BENGALURU_BIAS.cityName
    ? RECENT_SEARCHES_KEY
    : `${RECENT_SEARCHES_KEY}:${cityName?.toLowerCase()}`
}

export function loadRecentSearches(cityName?: string): RecentSearchEntry[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(recentSearchesKey(cityName))
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (item): item is RecentSearchEntry =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as RecentSearchEntry).id === 'string' &&
          typeof (item as RecentSearchEntry).primaryText === 'string',
      )
      .slice(0, MAX_RECENT_SEARCHES)
  } catch {
    return []
  }
}

export function saveRecentSearch(
  suggestion: PlaceSuggestion,
  cityName?: string,
): RecentSearchEntry[] {
  if (typeof window === 'undefined') return []
  const entry: RecentSearchEntry = {
    id: suggestion.id,
    kind: suggestion.kind === 'recent' ? 'landmark' : suggestion.kind,
    primaryText: suggestion.primaryText,
    secondaryText: suggestion.secondaryText,
    lat: suggestion.lat,
    lon: suggestion.lon,
    zoom: suggestion.zoom,
    routeId: suggestion.routeId,
    stopId: suggestion.stopId,
    metroStationId: suggestion.metroStationId,
    metroLineId: suggestion.metroLineId,
    badge: suggestion.badge,
    color: suggestion.color,
    savedAt: Date.now(),
  }
  const existing = loadRecentSearches(cityName).filter((item) => item.id !== entry.id)
  const next = [entry, ...existing].slice(0, MAX_RECENT_SEARCHES)
  try {
    window.localStorage.setItem(recentSearchesKey(cityName), JSON.stringify(next))
  } catch {
    // Ignore storage quota / privacy mode errors
  }
  return next
}

export function removeRecentSearch(id: string, cityName?: string): RecentSearchEntry[] {
  if (typeof window === 'undefined') return []
  const next = loadRecentSearches(cityName).filter((item) => item.id !== id)
  try {
    window.localStorage.setItem(recentSearchesKey(cityName), JSON.stringify(next))
  } catch {
    // Ignore storage errors
  }
  return next
}

export function clearRecentSearches(cityName?: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(recentSearchesKey(cityName))
  } catch {
    // Ignore storage errors
  }
}

export function recentEntryToSuggestion(entry: RecentSearchEntry): PlaceSuggestion {
  return {
    id: entry.id,
    kind: entry.kind,
    source: 'recent',
    primaryText: entry.primaryText,
    secondaryText: entry.secondaryText,
    lat: entry.lat,
    lon: entry.lon,
    zoom: entry.zoom,
    routeId: entry.routeId,
    stopId: entry.stopId,
    metroStationId: entry.metroStationId,
    metroLineId: entry.metroLineId,
    badge: entry.badge,
    color: entry.color,
  }
}

/**
 * Splits `text` into normal and matched segments for clean bold highlighting
 * of the user's query (Google Maps autocomplete style).
 */
export function splitHighlightParts(
  text: string,
  query: string,
): { text: string; match: boolean }[] {
  const q = query.trim()
  if (!q) return [{ text, match: false }]
  const lowerText = text.toLocaleLowerCase()
  const lowerQuery = q.toLocaleLowerCase()
  const index = lowerText.indexOf(lowerQuery)
  if (index === -1) return [{ text, match: false }]
  const parts: { text: string; match: boolean }[] = []
  if (index > 0) parts.push({ text: text.slice(0, index), match: false })
  parts.push({ text: text.slice(index, index + q.length), match: true })
  if (index + q.length < text.length) {
    parts.push({ text: text.slice(index + q.length), match: false })
  }
  return parts
}
