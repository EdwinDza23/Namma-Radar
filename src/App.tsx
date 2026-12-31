import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  ArrowRightLeft,
  BusFront,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Clock3,
  LocateFixed,
  MapPin,
  Monitor,
  Moon,
  Pause,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Route as RouteIcon,
  SlidersHorizontal,
  Sun,
  TrainFront,
  X,
} from 'lucide-react'
import type { RideCamera, RideLightingMode, WindowSide } from './RidePanel'
import { closestPattern, computeBusTripProgress, nextStopAlongRoute } from './routeProgress'
import {
  formatIsoDateCompact,
  isMangaluruTimetableVehicleKey,
  loadMangaluruTimetableRuntime,
  type MangaluruTimetableRuntime,
} from './features/mangaluru-timetable/index.ts'
import { useCityTracking } from './app/useCityTracking'
import { ProviderHealthPopover } from './components/ProviderHealthPopover'
import { AppErrorBoundary } from './components/AppErrorBoundary'
import { createEmptyTrackingStateCounts } from './core/models/index.ts'
import { getVehicleKey, type Pattern, type Route, type Stop, type Vehicle } from './types'
import {
  getServiceTypesForOperators,
  serviceTypeFor,
  type ServiceType,
} from './vehicleMarkers'
import { ago, formatIstDate, formatIstTime, istDayStart } from './core/time'
import {
  isCityAndModeResponseCurrent,
  isModeResponseCurrent,
  isTransportMode,
  transitModeToShellMode,
  type TransportMode,
} from './core/transport-mode'
import {
  journeyGraphCache,
  planMultiCityJourney,
  resolveRouteOperator,
  type JourneyCandidate,
  type JourneyGraph,
  type JourneySearchResult,
  type JourneyWaypointInput,
} from './core/transit/index.ts'
import type { TransitMode } from './core/models/index.ts'
import { buildCityJourneyNetworkInput } from './app/journey-adapter.ts'
import { useCity } from './app/CityProvider.tsx'
import { CitySwitcher } from './app/CitySwitcher.tsx'
import {
  commonBmtcRouteIds,
  computeJourneyMetrics,
  distanceMeters,
  filterBmtcRoutes,
  filterBmtcStops,
  findNearestStopPlace,
  formatDistanceLabel,
  matchDirectBmtcJourneys,
  matchNearbyBmtcJourneys,
  matchOneChangeBmtcJourneys,
  routeDirection,
  vehiclesAtTime,
  walkableStops,
  type JourneyOption,
  type VehicleSnapshot,
  type StopPlace,
} from './features/bmtc/bmtc-helpers'
import { BusDetailsPanel } from './features/bmtc/components/BusDetailsPanel'
import type { BusPose } from './features/bmtc/bus-motion'
import {
  loadBusManifest,
  loadBusPatternBucket,
  loadBusRoutes,
  loadBusStops,
  type BusNetworkManifest,
  type BusRoutes,
  type BusStops,
} from './features/bmtc/bus-network'
import { loadRouteShapes } from './features/bmtc/bus-roads'
import {
  DEFAULT_METRO_FILTERS,
  buildMetroDisplayLines,
  loadMetroInfrastructure,
  loadMetroNetwork,
  loadMetroPlannedNetwork,
  loadMetroSchedules,
  loadMetroShapes,
  searchMetroStations,
} from './features/metro/metro-network'
import type { MetroInfrastructureSnapshot } from './features/metro/metro-infrastructure.types'
import {
  clearMetroFareCache,
  loadMetroFareCatalog,
  loadMetroFareMetadata,
  loadMetroGtfsFares,
} from './features/metro/metro-fares'
import type {
  FareCatalogMetadata,
  GtfsFaresSnapshot,
  MetroFareCatalog,
} from './features/metro/metro-fare.types'
import {
  formatSecondsOfDay,
  getIstDateAndTimeSec,
  type MetroJourneyOption,
} from './features/metro/metro-routing'
import {
  createMetroPositionEstimator,
  createMetroTimeline,
  getMetroTimelineSeconds,
  pauseMetroTimeline,
  resumeMetroTimeline,
  seekMetroTimeline,
  setMetroTimelineSpeed,
  type MetroTimelineState,
  type MetroTrackingState,
} from './features/metro/metro-tracking'
import { isWebGLAvailable } from './core/tracking'
import { warmMapShaders } from './map-shaders'
import type {
  MetroNetworkFilterCategory,
  MetroNetworkSnapshot,
  MetroPlannedNetworkSnapshot,
  MetroScheduleSnapshot,
  MetroShapesMap,
} from './features/metro/metro.types'
import {
  createMetroLiveFleet,
  type MetroLiveFleet,
  type MetroLiveFleetSnapshot,
  type MetroLiveTrainRecord,
  type MetroTrainFeedProvider,
  type MetroTrainFeedResult,
} from './features/metro/metro-live'
import { buildMetroNetworkTrackGeometries } from './features/metro/metro-fleet-motion'
import { loadMetroScheduleProvider } from './features/metro/metro-schedule-provider'
import { MetroFleetTrainCard } from './features/metro/components/metro-fleet-panel'
import { MetroNetworkFilters } from './features/metro/components/metro-network-filters'
import { EventControls } from './events/shared/event-controls'
import { getEventButtonSelector, useEventStudio } from './events/shared/use-event-studio'
import { EventsAdminErrorBoundary } from './events/admin/components/EventsAdminErrorBoundary'
import { decodePolyline } from './core/polyline'
import { PlaceSearchBox } from './components/PlaceSearchBox'
import type {
  PlaceSearchLocationBias,
  PlaceSuggestion,
  SelectedPlaceMarker,
} from './core/search/place-search'
import type { MapBounds } from './MapCanvas'
import { Button } from './components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './components/ui/dialog'
import { Slider } from './components/ui/slider'
import { ToggleGroup, ToggleGroupItem } from './components/ui/toggle-group'

// The map library is by far the largest script, so the panel does not wait for it
const mapCanvasModule = Promise.all([import('./MapCanvas'), warmMapShaders()]).then(
  ([module]) => module,
  (error: unknown) => {
    console.error('The map could not be loaded:', error)
    return { default: MapUnavailable }
  },
)
const MapCanvas = lazy(() => mapCanvasModule)

// Loaded on first use, so Motion costs nothing while seasonal events stay off
const EventGreeting = lazy(() => import('./events/shared/event-greeting'))

// Loaded on first use, keeping the Events Studio admin dashboard out of the initial map bundle
const EventsAdminDashboard = lazy(() => import('./events/admin/pages/EventsAdminDashboard'))

// Loaded on first use to keep initial bundle lean for the default map & bus explorer view
const RidePanel = lazy(() => import('./RidePanel').then((m) => ({ default: m.RidePanel })))
const UnifiedJourneyPlanner = lazy(() =>
  import('./features/journey/UnifiedJourneyPlanner.tsx').then((m) => ({
    default: m.UnifiedJourneyPlanner,
  })),
)
const MetroSidebar = lazy(() =>
  import('./features/metro/components/metro-sidebar').then((m) => ({
    default: m.MetroSidebar,
  })),
)

type ThemeMode = 'light' | 'dark' | 'system'

function MapUnavailable() {
  return (
    <div className="map-canvas">
      <div className="ride-model-status" role="status">
        The map could not load. Reload the page to try again.
      </div>
    </div>
  )
}

const NO_ROUTES: Route[] = []
const NO_STOPS: BusStops = {
  stops: [],
  stopMap: new Map(),
  places: [],
  placeByStopId: new Map(),
}
const LANDING_ROUTE_ROWS = 7

function formatMetroServiceEndLabel(secondsOfDay: number): string {
  return secondsOfDay >= 86_400
    ? `${formatSecondsOfDay(secondsOfDay)} next day`
    : formatSecondsOfDay(secondsOfDay)
}

function normalizeHexColor(color: string | undefined, fallback = '158263'): string {
  const cleaned = (color || fallback).trim().replace(/^#/, '')
  return `#${cleaned || fallback}`
}

function RouteBadge({ route }: { route: Route }) {
  const color = normalizeHexColor(route.color)
  return (
    <span
      className="route-badge"
      title={route.number}
      style={{ '--route-color': color } as CSSProperties}
    >
      {route.number}
    </span>
  )
}

const NO_JOURNEY_MESSAGE =
  'No bus trip was found between these stops, even with a short walk and one change of bus.'

function liveBusLabel(count: number): string {
  return `${count} live ${count === 1 ? 'bus' : 'buses'}`
}

function estimatedBusLabel(count: number): string {
  return `${count} estimated ${count === 1 ? 'bus' : 'buses'}`
}

function RouteRow({
  route,
  liveCount,
  estimatedCount,
  defaultSubtitle = 'BMTC route',
  onClick,
}: {
  route: Route
  /** Left out until the live feed has connected. */
  liveCount?: number
  /** Count of timetable-estimated buses on this route (non-live GPS). */
  estimatedCount?: number
  defaultSubtitle?: string
  onClick: () => void
}) {
  return (
    <button className="result-row route-result" onClick={onClick}>
      <RouteBadge route={route} />
      <span className="result-copy">
        <strong>{route.name || defaultSubtitle}</strong>
        {liveCount ? (
          <small className="live-count">
            <span className="live-dot" /> {liveBusLabel(liveCount)}
          </small>
        ) : estimatedCount ? (
          <small className="estimated-count">
            <span className="estimated-dot" /> {estimatedBusLabel(estimatedCount)}
          </small>
        ) : (
          <small>
            {liveCount === 0
              ? 'No live bus right now'
              : estimatedCount === 0
                ? 'No scheduled bus right now'
                : defaultSubtitle}
          </small>
        )}
      </span>
      <ArrowUpRight size={16} />
    </button>
  )
}

/** Holds the place of a route row until the route list has loaded. */
function RouteRowPlaceholder() {
  return (
    <div className="result-row route-result is-loading" aria-hidden="true">
      <span className="route-badge" />
      <span className="result-copy">
        <strong>&nbsp;</strong>
        <small>&nbsp;</small>
      </span>
    </div>
  )
}

function stopPlaceDetail(place: StopPlace): string {
  const routes = `${place.routes.length} ${place.routes.length === 1 ? 'route' : 'routes'}`
  return place.near ? `${routes} · near ${place.near}` : routes
}

function formatWalk(meters: number): string {
  return meters < 25 ? '' : ` (about ${Math.max(50, Math.round(meters / 50) * 50)} m away)`
}

function JourneyTrip({
  legs,
  stopMap,
  liveBusCounts,
  isSelected,
  onPreview,
  onOpenRoute,
}: {
  legs: JourneyOption[]
  stopMap: Map<string, Stop>
  liveBusCounts: Map<string, number>
  isSelected: boolean
  onPreview: () => void
  onOpenRoute: (route: Route, patternId: string) => void
}) {
  const metrics = useMemo(() => computeJourneyMetrics(legs, stopMap), [legs, stopMap])
  const changeStopId = legs[1]?.walk?.boardStopId
  const changeName = changeStopId ? stopMap.get(changeStopId)?.name : undefined
  const summaryLabel = `${formatDistanceLabel(metrics.totalDistanceMeters)} · ~${metrics.estMinMinutes}–${metrics.estMaxMinutes} min est. · ${
    metrics.transfers === 0 ? 'Direct' : `${metrics.transfers} change`
  }`

  return (
    <div
      className={`journey-trip${isSelected ? ' is-selected' : ''}`}
      role="group"
      aria-label={changeName ? `Change at ${changeName}` : `Direct route ${legs[0]?.route.number ?? ''}`}
    >
      <div className="journey-trip-summary" onClick={onPreview} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPreview() } }}>
        <span className="journey-trip-meta">
          <strong>{metrics.totalStops} stops</strong>
          <span aria-hidden="true">·</span>
          <span>{summaryLabel}</span>
        </span>
        {changeName && <small className="journey-change-note">Change at {changeName}</small>}
      </div>
      {legs.map(({ route, pattern, stopCount, walk }) => (
        <button key={pattern.id} type="button" onClick={() => onOpenRoute(route, pattern.id)}>
          <RouteBadge route={route} />
          <span>
            <strong>{route.name || `Route ${route.number}`}</strong>
            <small>
              {stopCount} {stopCount === 1 ? 'stop' : 'stops'} · {routeDirection(pattern, stopMap)}
            </small>
            {Boolean(liveBusCounts.get(route.id)) && (
              <small className="live-count">
                <span className="live-dot" /> {liveBusLabel(liveBusCounts.get(route.id)!)} on this route
              </small>
            )}
            {walk && (
              <small className="journey-walk">
                Board at {stopMap.get(walk.boardStopId)?.name}
                {formatWalk(walk.boardMeters)}. Get off at {stopMap.get(walk.alightStopId)?.name}
                {formatWalk(walk.alightMeters)}.
              </small>
            )}
          </span>
          <ArrowUpRight size={15} />
        </button>
      ))}
    </div>
  )
}

function StopPicker({
  label,
  placeholder,
  value,
  suggestions,
  loading,
  open,
  onFocus,
  onBlurOutside,
  onChange,
  onSelect,
  onClear,
}: {
  label: string
  placeholder: string
  value: string
  suggestions: StopPlace[]
  /** The stop list is still on its way. */
  loading: boolean
  open: boolean
  onFocus: () => void
  onBlurOutside: () => void
  onChange: (value: string) => void
  onSelect: (stop: StopPlace) => void
  onClear: () => void
}) {
  const inputId = useId()
  const listboxId = useId()
  const wrapRef = useRef<HTMLDivElement>(null)
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const showDropdown = Boolean(open && value.trim())

  useEffect(() => {
    setHighlightedIndex(0)
  }, [value, open])

  useEffect(() => {
    if (!showDropdown) return
    const handlePointer = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        onBlurOutside()
      }
    }
    window.addEventListener('pointerdown', handlePointer)
    return () => window.removeEventListener('pointerdown', handlePointer)
  }, [onBlurOutside, showDropdown])

  return (
    <div ref={wrapRef} className="journey-field">
      <label htmlFor={inputId}>{label}</label>
      <span className="journey-input-wrap">
        <MapPin size={16} aria-hidden="true" />
        <input
          id={inputId}
          role="combobox"
          aria-expanded={showDropdown}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={
            showDropdown && suggestions[highlightedIndex]
              ? `${listboxId}-opt-${highlightedIndex}`
              : undefined
          }
          value={value}
          placeholder={placeholder}
          onFocus={onFocus}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (!showDropdown) return
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setHighlightedIndex((idx) => Math.min(suggestions.length - 1, idx + 1))
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              setHighlightedIndex((idx) => Math.max(0, idx - 1))
            } else if (event.key === 'Enter' && suggestions[highlightedIndex]) {
              event.preventDefault()
              onSelect(suggestions[highlightedIndex]!)
            } else if (event.key === 'Escape') {
              onBlurOutside()
            }
          }}
          autoComplete="off"
        />
        {value && (
          <button
            type="button"
            className="metro-field-clear"
            onClick={onClear}
            aria-label={`Clear ${label} stop`}
          >
            <X size={14} />
          </button>
        )}
      </span>
      {showDropdown && (
        <span id={listboxId} role="listbox" className="journey-suggestions">
          {suggestions.map((stop, idx) => (
            <button
              key={stop.id}
              id={`${listboxId}-opt-${idx}`}
              type="button"
              role="option"
              aria-selected={idx === highlightedIndex}
              className={idx === highlightedIndex ? 'is-highlighted' : ''}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onSelect(stop)}
            >
              <MapPin size={14} aria-hidden="true" />
              <span>
                <strong>{stop.name}</strong>
                <small>{stopPlaceDetail(stop)}</small>
              </span>
            </button>
          ))}
          {!suggestions.length && (
            <small className="journey-no-results">
              {loading ? 'Loading stops…' : 'No matching stops'}
            </small>
          )}
        </span>
      )}
    </div>
  )
}

function App() {
  const {
    city,
    cityId,
    cityEpoch,
    isFallbackCity,
    invalidRequestedCity,
    dismissFallbackNotice,
    operators: cityOperators,
    providers: cityProviders,
    canTrackLiveBus,
    isModeEnabled,
    getDatasetUrl,
    getCityAbortSignal,
  } = useCity()
  const hasMetro = isModeEnabled('metro')
  const hasBus3DRide = Boolean(city.features.hasBus3DRide)
  const busStaticReady = city.availability.busStatic === 'ready'
  const busOperators = useMemo(
    () => cityOperators.filter((op) => op.modes.includes('bus')),
    [cityOperators],
  )
  const busStaticProvider = useMemo(
    () => cityProviders.find((p) => p.modes.includes('bus') && p.enabled && p.kind === 'gtfs_static'),
    [cityProviders],
  )
  const busTimetableProvider = useMemo(
    () =>
      cityProviders.find(
        (p) =>
          p.modes.includes('bus') &&
          p.enabled &&
          p.kind === 'schedule_estimator' &&
          !p.isLiveSource &&
          p.cityId === cityId,
      ),
    [cityId, cityProviders],
  )
  const primaryBusOperator = useMemo(
    () =>
      resolveRouteOperator(busOperators, {}, {
        mode: 'bus',
        providerOperatorIds: busStaticProvider?.operatorIds,
      }),
    [busOperators, busStaticProvider],
  )
  const busLabel = primaryBusOperator?.shortName || `${city.name} Bus`
  const routeRowSubtitle = canTrackLiveBus
    ? `${busLabel} route`
    : `${primaryBusOperator?.shortName ?? city.name} · static route`
  const hasBusSchedules = Boolean(getDatasetUrl('busSchedules'))
  const cityPatternsBase = getDatasetUrl('busPatternsBase')
  const cityServiceTypes = useMemo(
    () => getServiceTypesForOperators(cityOperators),
    [cityOperators],
  )
  const initialMode = transitModeToShellMode(city.defaultMode)
  const [transportMode, setTransportMode] = useState<TransportMode>(initialMode)
  const eventStudio = useEventStudio()
  const christmasMode = eventStudio.christmasMode
  const [eventsAdminOpen, setEventsAdminOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false
    const params = new URLSearchParams(window.location.search)
    return params.get('admin') === 'events' || params.get('studio') === '1'
  })
  const closeEventsAdmin = useCallback(() => {
    setEventsAdminOpen(false)
    if (typeof window === 'undefined') return
    const url = new URL(window.location.href)
    let changed = false
    if (url.searchParams.has('admin')) {
      url.searchParams.delete('admin')
      changed = true
    }
    if (url.searchParams.has('studio')) {
      url.searchParams.delete('studio')
      changed = true
    }
    if (changed) {
      window.history.replaceState(window.history.state, '', url)
    }
  }, [])
  const themeControlsRef = useRef<HTMLDivElement>(null)
  const activeModeRef = useRef<TransportMode>(initialMode)
  const modeEpochRef = useRef(0)
  const activeCityIdRef = useRef(cityId)
  const cityEpochRef = useRef(cityEpoch)
  activeCityIdRef.current = cityId
  cityEpochRef.current = cityEpoch
  const previousCityEpochRef = useRef(cityEpoch)
  const bmtcAsyncAbortRef = useRef<AbortController | undefined>(undefined)
  const metroAbortRef = useRef<AbortController | undefined>(undefined)
  const [metroNetwork, setMetroNetwork] = useState<MetroNetworkSnapshot>()
  const [metroPlanned, setMetroPlanned] = useState<MetroPlannedNetworkSnapshot>()
  const [metroInfrastructure, setMetroInfrastructure] = useState<MetroInfrastructureSnapshot>()
  const [metroShapes, setMetroShapes] = useState<MetroShapesMap>({})
  const [metroSchedules, setMetroSchedules] = useState<MetroScheduleSnapshot>()
  const [metroSchedulesLoading, setMetroSchedulesLoading] = useState(false)
  const [metroSchedulesError, setMetroSchedulesError] = useState('')
  const [metroSchedulesRetryCount, setMetroSchedulesRetryCount] = useState(0)
  const [metroFareCatalog, setMetroFareCatalog] = useState<MetroFareCatalog>()
  const [metroGtfsFares, setMetroGtfsFares] = useState<GtfsFaresSnapshot>()
  const [metroFareMetadata, setMetroFareMetadata] = useState<FareCatalogMetadata>()
  const [metroFaresLoading, setMetroFaresLoading] = useState(false)
  const [metroFaresError, setMetroFaresError] = useState('')
  const [metroFaresRetryCount, setMetroFaresRetryCount] = useState(0)
  const [metroLoading, setMetroLoading] = useState(false)
  const [metroError, setMetroError] = useState('')
  const [metroRetryCount, setMetroRetryCount] = useState(0)
  const [metroQuery, setMetroQuery] = useState('')
  const [metroSearchTab, setMetroSearchTab] = useState<'lines' | 'stations'>('lines')
  const [metroShowResults, setMetroShowResults] = useState(false)
  const [selectedMetroLineId, setSelectedMetroLineId] = useState('')
  const [selectedMetroDirection, setSelectedMetroDirection] = useState('')
  const [selectedMetroStationId, setSelectedMetroStationId] = useState('')
  const [metroOriginStationId, setMetroOriginStationId] = useState('')
  const [metroDestinationStationId, setMetroDestinationStationId] = useState('')
  const [metroSelectedJourney, setMetroSelectedJourney] = useState<MetroJourneyOption | undefined>()
  const [metroDepartureTimeSec, setMetroDepartureTimeSec] = useState<number | null>(null)
  const [metroFareCategory, setMetroFareCategory] = useState('SMART_CARD')
  const [metroPassengerCount, setMetroPassengerCount] = useState(25)
  const [metroFilters, setMetroFilters] =
    useState<MetroNetworkFilterCategory[]>(DEFAULT_METRO_FILTERS)
  const [metroFollowActive, setMetroFollowActive] = useState(false)
  const [metroRideActive, setMetroRideActive] = useState(false)
  const [metroRideCamera, setMetroRideCamera] = useState<RideCamera>('chase')
  const [metroRideControlsVisible, setMetroRideControlsVisible] = useState(true)
  const [metroPlaybackPaused, setMetroPlaybackPaused] = useState(false)
  const [metroPlaybackSpeed, setMetroPlaybackSpeed] = useState<1 | 2 | 4>(1)
  const [metroWebglFallbackNotice, setMetroWebglFallbackNotice] = useState('')
  const [metroTrackingSnapshot, setMetroTrackingSnapshot] = useState<MetroTrackingState>()
  const metroTimelineRef = useRef<MetroTimelineState | undefined>(undefined)
  const metroFleetRef = useRef<MetroLiveFleet | undefined>(undefined)
  const metroFleetProviderRef = useRef<MetroTrainFeedProvider | undefined>(undefined)
  const [metroFleetSnapshot, setMetroFleetSnapshot] = useState<MetroLiveFleetSnapshot>()
  const [liveSelectedMetroTrain, setLiveSelectedMetroTrain] = useState<MetroLiveTrainRecord>()
  const [metroFleetLoading, setMetroFleetLoading] = useState(false)
  const [metroFleetError, setMetroFleetError] = useState('')
  const [metroFleetRetryCount, setMetroFleetRetryCount] = useState(0)
  const [selectedMetroTrainId, setSelectedMetroTrainId] = useState('')
  const [followMetroTrainId, setFollowMetroTrainId] = useState('')
  const [metroFleetRideActive, setMetroFleetRideActive] = useState(false)
  const [metroCameraResetCount, setMetroCameraResetCount] = useState(0)
  const [metroFleetWebglNotice, setMetroFleetWebglNotice] = useState('')
  const [metroFleetStale, setMetroFleetStale] = useState(false)

  const [busRoutes, setBusRoutes] = useState<BusRoutes>()
  const [busStops, setBusStops] = useState<BusStops>()
  const [busManifest, setBusManifest] = useState<BusNetworkManifest>()
  const [activeOperatorId, setActiveOperatorId] = useState('')
  const [showUnmappedStops, setShowUnmappedStops] = useState(false)
  const [unmappedStopQuery, setUnmappedStopQuery] = useState('')
  const [networkError, setNetworkError] = useState('')
  const [patternShards, setPatternShards] = useState<Record<number, Pattern[]>>({})
  const [patternErrors, setPatternErrors] = useState<Record<number, string>>({})
  const patternRequests = useRef(new Set<number>())
  const [shapeMap, setShapeMap] = useState<Record<string, string>>()
  const [shapeError, setShapeError] = useState('')
  const [vehicles, setVehicles] = useState<Vehicle[]>([])
  const historyRef = useRef<VehicleSnapshot[]>([])
  const [feedTimestamp, setFeedTimestamp] = useState(0)
  const [feedError, setFeedError] = useState('')
  const [mangaluruTimetable, setMangaluruTimetable] = useState<MangaluruTimetableRuntime>()
  const [mangaluruTimetableLoading, setMangaluruTimetableLoading] = useState(false)
  const [healthPopoverOpen, setHealthPopoverOpen] = useState(false)
  const requestRef = useRef<AbortController | undefined>(undefined)
  const [query, setQuery] = useState('')
  const [selectedPlace, setSelectedPlace] = useState<SelectedPlaceMarker | undefined>(undefined)
  const [selectedRouteId, setSelectedRouteId] = useState('')
  const [selectedPatternId, setSelectedPatternId] = useState('')
  const [selectedStopId, setSelectedStopId] = useState('')
  const [selectedVehicleId, setSelectedVehicleId] = useState('')
  const [followVehicleId, setFollowVehicleId] = useState('')
  const [rideVehicleId, setRideVehicleId] = useState('')
  const [rideBusPose, setRideBusPose] = useState<BusPose & { vehicleId: string }>()
  const [rideCamera, setRideCamera] = useState<RideCamera>('chase')
  const [rideWindowSide, setRideWindowSide] = useState<WindowSide>('right')
  const [rideLightingOverride, setRideLightingOverride] = useState<RideLightingMode | undefined>(
    undefined,
  )
  const [rideControlsVisible, setRideControlsVisible] = useState(true)
  const [ridePlaybackSpeed, setRidePlaybackSpeed] = useState<1 | 2 | 4>(1)
  const [location, setLocation] = useState<{ lat: number; lon: number }>()
  const [locationError, setLocationError] = useState('')
  const [showAllStopRoutes, setShowAllStopRoutes] = useState(false)
  const [locateRequest, setLocateRequest] = useState(0)
  const [locating, setLocating] = useState(false)
  const bmtcSearchInputRef = useRef<HTMLInputElement>(null)
  const [clock, setClock] = useState(() => Date.now())
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem('bmtcradar-theme')
      return saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'system'
    } catch {
      return 'system'
    }
  })
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false,
  )
  const [mapTime, setMapTime] = useState<number | null>(null)
  const [playbackRate, setPlaybackRate] = useState(0)
  const [timeDialogOpen, setTimeDialogOpen] = useState(false)
  const [activeServices, setActiveServices] = useState<ServiceType[]>([])
  const [mapBounds, setMapBounds] = useState<MapBounds | undefined>(undefined)
  const [showResults, setShowResults] = useState(false)
  const bmtcSearchWrapRef = useRef<HTMLDivElement>(null)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [originQuery, setOriginQuery] = useState('')
  const [destinationQuery, setDestinationQuery] = useState('')
  const [originStopId, setOriginStopId] = useState('')
  const [destinationStopId, setDestinationStopId] = useState('')
  const [activeJourneyField, setActiveJourneyField] = useState<'origin' | 'destination' | ''>('')
  const [journeyResults, setJourneyResults] = useState<JourneyOption[][]>([])
  const [selectedJourneyKey, setSelectedJourneyKey] = useState('')
  const [pickTarget, setPickTarget] = useState<'origin' | 'destination' | ''>('')
  const pendingOriginFromGpsRef = useRef(false)
  const [journeyLoading, setJourneyLoading] = useState(false)
  const [journeyError, setJourneyError] = useState('')

  // Phase 7 — Unified Multi-City Journey Planner state
  const [ujpOpen, setUjpOpen] = useState(false)
  const [ujpOrigin, setUjpOrigin] = useState<JourneyWaypointInput | undefined>(undefined)
  const [ujpDestination, setUjpDestination] = useState<JourneyWaypointInput | undefined>(undefined)
  const [ujpWaypoints, setUjpWaypoints] = useState<JourneyWaypointInput[]>([])
  const [ujpAllowedModes, setUjpAllowedModes] = useState<TransitMode[]>(() => [...city.enabledModes])
  const [ujpDepartureTimeSec, setUjpDepartureTimeSec] = useState<number | null>(null)
  const [ujpResult, setUjpResult] = useState<JourneySearchResult | undefined>(undefined)
  const [ujpSelectedJourney, setUjpSelectedJourney] = useState<JourneyCandidate | undefined>(undefined)
  const [ujpSearching, setUjpSearching] = useState(false)
  const [ujpLoadingText, setUjpLoadingText] = useState('')
  const [ujpFollowActive, setUjpFollowActive] = useState(false)
  const [ujpFocusCount, setUjpFocusCount] = useState(0)
  const [ujpMetroLoading, setUjpMetroLoading] = useState(false)
  const ujpAbortRef = useRef<AbortController | undefined>(undefined)
  const ujpSearchGraphRef = useRef<JourneyGraph | undefined>(undefined)

  useEffect(() => {
    if (!busStaticReady) {
      setBusRoutes(undefined)
      setBusStops(undefined)
      setBusManifest(undefined)
      setNetworkError('')
      return
    }
    const controller = new AbortController()
    const requestCityId = cityId
    const requestCityEpoch = cityEpoch
    const citySignal = getCityAbortSignal()
    const onCityAbort = () => controller.abort()
    citySignal.addEventListener('abort', onCityAbort, { once: true })
    const loaderOpts = {
      city,
      cityEpoch: requestCityEpoch,
      getCurrentEpoch: () => cityEpochRef.current,
    }
    // Load manifest in parallel without blocking routes/stops rendering (zero requests if absent).
    void loadBusManifest(controller.signal, loaderOpts).then(
      (manifest) => {
        if (
          !manifest ||
          controller.signal.aborted ||
          activeCityIdRef.current !== requestCityId ||
          cityEpochRef.current !== requestCityEpoch
        ) {
          return
        }
        setBusManifest(manifest)
      },
      () => undefined,
    )
    loadBusRoutes(controller.signal, loaderOpts)
      .then((routes) => {
        if (
          controller.signal.aborted ||
          activeCityIdRef.current !== requestCityId ||
          cityEpochRef.current !== requestCityEpoch
        ) {
          return undefined
        }
        setBusRoutes(routes)
        return loadBusStops(routes, controller.signal, loaderOpts)
      })
      .then((stops) => {
        if (
          !stops ||
          controller.signal.aborted ||
          activeCityIdRef.current !== requestCityId ||
          cityEpochRef.current !== requestCityEpoch
        ) {
          return
        }
        setBusStops(stops)
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        if (activeCityIdRef.current !== requestCityId || cityEpochRef.current !== requestCityEpoch) {
          return
        }
        setNetworkError(error instanceof Error ? error.message : 'Could not load the bus network')
      })
    return () => {
      citySignal.removeEventListener('abort', onCityAbort)
      controller.abort()
    }
  }, [busStaticReady, city, cityEpoch, cityId, getCityAbortSignal])

  const handleTrackingSnapshot = useCallback(
    (snapshot: import('./data/providers/index.ts').AggregatedTrackingSnapshot) => {
      if (snapshot.cityId !== activeCityIdRef.current || activeModeRef.current !== 'bmtc') return
      const currentVehicles = snapshot.legacyVehicles
      const timestamp = snapshot.feedTimestampMs
      if (timestamp > 0 && currentVehicles.length > 0) {
        historyRef.current = [
          ...historyRef.current.filter(
            (item) => item.timestamp > timestamp - 6 * 60 * 60_000,
          ),
          { timestamp, vehicles: currentVehicles },
        ].slice(-1080)
        setFeedTimestamp(Math.round(timestamp / 1000))
      }
      setVehicles(currentVehicles)
      const errors = Object.values(snapshot.healthByProvider)
        .filter((h) => h.status === 'error' && h.errorMessage)
        .map((h) => h.errorMessage!)
      if (errors.length > 0 && currentVehicles.length === 0) {
        setFeedError(errors[0]!)
      } else if (errors.length === 0) {
        setFeedError('')
      }
    },
    [],
  )

  const cityTracking = useCityTracking({
    city,
    cityEpoch,
    enabled: transportMode === 'bmtc' && canTrackLiveBus,
    onSnapshot: handleTrackingSnapshot,
  })
  const hasTimetableEstimates = Boolean(!canTrackLiveBus && mangaluruTimetable)
  useEffect(() => {
    if (
      canTrackLiveBus ||
      transportMode !== 'bmtc' ||
      cityId !== 'mangaluru' ||
      !busTimetableProvider ||
      !busRoutes?.routes.length
    ) {
      setMangaluruTimetableLoading(false)
      if (cityId !== 'mangaluru' || canTrackLiveBus) setMangaluruTimetable(undefined)
      return
    }
    const controller = new AbortController()
    const requestCityId = cityId
    const requestCityEpoch = cityEpoch
    const citySignal = getCityAbortSignal()
    const onCityAbort = () => controller.abort()
    citySignal.addEventListener('abort', onCityAbort, { once: true })
    setMangaluruTimetableLoading(true)
    void loadMangaluruTimetableRuntime({
      staticRoutes: busRoutes.routes,
      indexUrl: busTimetableProvider.endpoint,
      signal: controller.signal,
      cityEpoch: requestCityEpoch,
      getCurrentEpoch: () => cityEpochRef.current,
    })
      .then((runtime) => {
        if (
          activeCityIdRef.current !== requestCityId ||
          cityEpochRef.current !== requestCityEpoch
        ) {
          return
        }
        setMangaluruTimetable(runtime)
        setMangaluruTimetableLoading(false)
        if (runtime) {
          setVehicles(runtime.sampleVehiclesAt(Date.now()))
        }
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        if (
          activeCityIdRef.current !== requestCityId ||
          cityEpochRef.current !== requestCityEpoch
        ) {
          return
        }
        setMangaluruTimetable(undefined)
        setMangaluruTimetableLoading(false)
      })
    return () => {
      citySignal.removeEventListener('abort', onCityAbort)
      controller.abort()
    }
  }, [busRoutes, busTimetableProvider, canTrackLiveBus, cityEpoch, cityId, getCityAbortSignal, transportMode])

  useEffect(() => {
    if (!hasTimetableEstimates || !mangaluruTimetable || transportMode !== 'bmtc') return
    const tick = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
      setVehicles(mangaluruTimetable.sampleVehiclesAt(mapTime ?? Date.now()))
    }
    tick()
    const timer = window.setInterval(tick, 10_000)
    return () => window.clearInterval(timer)
  }, [hasTimetableEstimates, mangaluruTimetable, mapTime, transportMode])
  const refreshing = cityTracking.isRefreshing
  const refresh = useCallback(async () => {
    if (activeModeRef.current !== 'bmtc' || !canTrackLiveBus) return
    await cityTracking.refresh(true)
  }, [canTrackLiveBus, cityTracking])

  useEffect(() => {
    if (!hasMetro || transportMode !== 'metro') {
      metroAbortRef.current?.abort()
      return
    }
    if (metroNetwork && metroPlanned && Object.keys(metroShapes).length > 0) return
    metroAbortRef.current?.abort()
    const controller = new AbortController()
    const epoch = modeEpochRef.current
    const requestCityId = activeCityIdRef.current
    const requestCityEpoch = cityEpochRef.current
    const metroLoaderOpts = {
      city,
      cityEpoch: requestCityEpoch,
      getCurrentEpoch: () => cityEpochRef.current,
    }
    metroAbortRef.current = controller
    setMetroLoading(true)
    setMetroError('')

    Promise.all([
      loadMetroNetwork(controller.signal, metroLoaderOpts),
      loadMetroShapes(controller.signal, metroLoaderOpts),
      loadMetroPlannedNetwork(controller.signal, metroLoaderOpts),
      loadMetroInfrastructure(controller.signal, metroLoaderOpts),
    ])
      .then(([loadedNetwork, loadedShapes, loadedPlanned, loadedInfra]) => {
        if (
          controller.signal.aborted ||
          !isCityAndModeResponseCurrent(
            requestCityId,
            requestCityEpoch,
            'metro',
            epoch,
            activeCityIdRef.current,
            cityEpochRef.current,
            activeModeRef.current,
            modeEpochRef.current,
          )
        ) {
          return
        }
        setMetroNetwork(loadedNetwork)
        setMetroShapes(loadedShapes)
        setMetroPlanned(loadedPlanned)
        setMetroInfrastructure(loadedInfra)
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        if (
          controller.signal.aborted ||
          !isCityAndModeResponseCurrent(
            requestCityId,
            requestCityEpoch,
            'metro',
            epoch,
            activeCityIdRef.current,
            cityEpochRef.current,
            activeModeRef.current,
            modeEpochRef.current,
          )
        ) {
          return
        }
        setMetroError(error instanceof Error ? error.message : 'Could not load the Metro network')
      })
      .finally(() => {
        if (metroAbortRef.current === controller) {
          metroAbortRef.current = undefined
          setMetroLoading(false)
        }
      })

    return () => controller.abort()
  }, [city, cityEpoch, hasMetro, metroNetwork, metroPlanned, metroRetryCount, metroShapes, transportMode])

  useEffect(() => {
    if (!hasMetro || transportMode !== 'metro' || metroSchedules) return
    const controller = new AbortController()
    const epoch = modeEpochRef.current
    const requestCityId = activeCityIdRef.current
    const requestCityEpoch = cityEpochRef.current
    setMetroSchedulesLoading(true)
    setMetroSchedulesError('')
    loadMetroSchedules(controller.signal, {
      city,
      cityEpoch: requestCityEpoch,
      getCurrentEpoch: () => cityEpochRef.current,
    })
      .then((loaded) => {
        if (
          controller.signal.aborted ||
          !isCityAndModeResponseCurrent(
            requestCityId,
            requestCityEpoch,
            'metro',
            epoch,
            activeCityIdRef.current,
            cityEpochRef.current,
            activeModeRef.current,
            modeEpochRef.current,
          )
        ) {
          return
        }
        setMetroSchedules(loaded)
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        if (
          !isCityAndModeResponseCurrent(
            requestCityId,
            requestCityEpoch,
            'metro',
            epoch,
            activeCityIdRef.current,
            cityEpochRef.current,
            activeModeRef.current,
            modeEpochRef.current,
          )
        ) {
          return
        }
        setMetroSchedulesError(
          error instanceof Error ? error.message : 'Could not load Metro schedules',
        )
      })
      .finally(() => {
        if (!controller.signal.aborted) setMetroSchedulesLoading(false)
      })
    return () => controller.abort()
  }, [city, cityEpoch, hasMetro, metroSchedules, metroSchedulesRetryCount, transportMode])

  useEffect(() => {
    if (!hasMetro || transportMode !== 'metro') {
      metroFleetRef.current?.clear()
      metroFleetRef.current = undefined
      metroFleetProviderRef.current = undefined
      setMetroFleetSnapshot(undefined)
      setLiveSelectedMetroTrain(undefined)
      setMetroFleetLoading(false)
      setMetroFleetError('')
      setMetroFleetStale(false)
      setSelectedMetroTrainId('')
      setFollowMetroTrainId('')
      return
    }

    const controller = new AbortController()
    const epoch = modeEpochRef.current
    const requestCityId = activeCityIdRef.current
    const requestCityEpoch = cityEpochRef.current
    let timer: number | undefined
    let disposed = false

    const tickFleet = async () => {
      const fleet = metroFleetRef.current
      if (!fleet || disposed || activeModeRef.current !== 'metro') return
      try {
        const snap = await fleet.update(Date.now())
        if (
          disposed ||
          !isCityAndModeResponseCurrent(
            requestCityId,
            requestCityEpoch,
            'metro',
            epoch,
            activeCityIdRef.current,
            cityEpochRef.current,
            activeModeRef.current,
            modeEpochRef.current,
          )
        ) {
          return
        }
        setMetroFleetSnapshot(snap)
        if (snap.status === 'error') {
          setMetroFleetError(snap.errorMessage ?? 'Scheduled Metro trains are unavailable.')
          setMetroFleetStale(true)
        } else {
          setMetroFleetError('')
          setMetroFleetStale(false)
        }
      } catch (err: unknown) {
        if (disposed) return
        setMetroFleetError(
          err instanceof Error ? err.message : 'Scheduled Metro trains are unavailable.',
        )
        setMetroFleetStale(true)
      }
    }

    setMetroFleetLoading(true)
    setMetroFleetError('')
    loadMetroScheduleProvider(controller.signal, {
      city,
      cityEpoch: requestCityEpoch,
      getCurrentEpoch: () => cityEpochRef.current,
    })
      .then((provider) => {
        if (
          disposed ||
          !isCityAndModeResponseCurrent(
            requestCityId,
            requestCityEpoch,
            'metro',
            epoch,
            activeCityIdRef.current,
            cityEpochRef.current,
            activeModeRef.current,
            modeEpochRef.current,
          )
        ) {
          return
        }
        const fleet = createMetroLiveFleet({ provider })
        metroFleetRef.current = fleet
        metroFleetProviderRef.current = provider
        return tickFleet()
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return
        if (
          disposed ||
          !isCityAndModeResponseCurrent(
            requestCityId,
            requestCityEpoch,
            'metro',
            epoch,
            activeCityIdRef.current,
            cityEpochRef.current,
            activeModeRef.current,
            modeEpochRef.current,
          )
        ) {
          return
        }
        setMetroFleetError(
          err instanceof Error ? err.message : 'Could not load scheduled Metro trains.',
        )
        setMetroFleetStale(false)
      })
      .finally(() => {
        if (!disposed) setMetroFleetLoading(false)
      })

    timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && activeModeRef.current === 'metro') {
        void tickFleet()
      }
    }, 2000)

    return () => {
      disposed = true
      controller.abort()
      if (timer !== undefined) window.clearInterval(timer)
    }
  }, [city, cityEpoch, hasMetro, metroFleetRetryCount, transportMode])

  const metroFleetEvaluator = useCallback(
    (
      nowMs: number,
    ): {
      status: 'ok' | 'error'
      trains: readonly MetroLiveTrainRecord[]
      evaluatedAtMs: number
    } => {
      const provider = metroFleetProviderRef.current
      if (!provider) return { status: 'error', trains: [], evaluatedAtMs: nowMs }
      const result = provider.getTrainsAt(nowMs) as MetroTrainFeedResult
      if (!result || typeof (result as unknown as Promise<unknown>).then === 'function') {
        return { status: 'error', trains: [], evaluatedAtMs: nowMs }
      }
      return {
        status: result.status,
        trains: result.trains,
        evaluatedAtMs: result.evaluatedAtMs,
      }
    },
    [],
  )

  const handleMetroFleetTelemetry = useCallback((record: MetroLiveTrainRecord) => {
    setLiveSelectedMetroTrain((prev) => {
      if (
        prev &&
        prev.id === record.id &&
        prev.status === record.status &&
        prev.direction === record.direction &&
        prev.reversalPhase === record.reversalPhase &&
        prev.currentStationId === record.currentStationId &&
        prev.nextStationId === record.nextStationId &&
        Math.abs(prev.speedKmh - record.speedKmh) < 0.5 &&
        Math.abs(prev.bearing - record.bearing) < 1 &&
        Math.abs(prev.progressPercentage - record.progressPercentage) < 0.2
      ) {
        return prev
      }
      return record
    })
  }, [])

  const selectedMetroTrain = useMemo(() => {
    if (!selectedMetroTrainId) return undefined
    if (liveSelectedMetroTrain?.id === selectedMetroTrainId) return liveSelectedMetroTrain
    return metroFleetSnapshot?.trainsById.get(selectedMetroTrainId)
  }, [liveSelectedMetroTrain, metroFleetSnapshot, selectedMetroTrainId])

  useEffect(() => {
    if (!selectedMetroTrainId) setLiveSelectedMetroTrain(undefined)
  }, [selectedMetroTrainId])

  const selectedMetroTrainIndex = useMemo(() => {
    if (!selectedMetroTrainId || !metroFleetSnapshot?.trains.length) return 0
    const idx = metroFleetSnapshot.trains.findIndex((t) => t.id === selectedMetroTrainId)
    return idx >= 0 ? idx : 0
  }, [metroFleetSnapshot, selectedMetroTrainId])

  useEffect(() => {
    if (
      selectedMetroTrainId &&
      metroFleetSnapshot &&
      !metroFleetSnapshot.trainsById.has(selectedMetroTrainId)
    ) {
      setSelectedMetroTrainId('')
      setFollowMetroTrainId('')
      setMetroFleetRideActive(false)
    }
  }, [metroFleetSnapshot, selectedMetroTrainId])

  useEffect(() => {
    if (!metroFleetSnapshot || metroFleetSnapshot.status === 'error') return
    if (
      metroFleetSnapshot.evaluatedAtMs > 0 &&
      clock - metroFleetSnapshot.evaluatedAtMs > 120_000
    ) {
      setMetroFleetStale(true)
    }
  }, [clock, metroFleetSnapshot])

  const metroBadge = useMemo(() => {
    if (metroError) return { title: 'Namma Metro', detail: 'Metro data unavailable' }
    if (metroLoading && !metroNetwork) {
      return { title: 'Namma Metro', detail: 'Loading network…' }
    }
    if (!metroNetwork) return { title: 'Namma Metro', detail: 'Metro network' }

    const stations = metroNetwork.counts.stations
    const fleet = metroFleetSnapshot
    if (
      !fleet ||
      fleet.status !== 'ok' ||
      metroFleetError ||
      metroFleetStale ||
      (metroFleetLoading && fleet.trainCount === 0 && fleet.evaluatedAtMs === 0)
    ) {
      return {
        title: 'Namma Metro',
        detail: metroFleetLoading && !fleet ? 'Loading trains…' : `${stations} stations`,
      }
    }

    const running = fleet.trainCount
    const startLabel =
      fleet.serviceStartSec !== undefined ? formatSecondsOfDay(fleet.serviceStartSec) : undefined
    const endLabel =
      fleet.serviceEndSec !== undefined
        ? formatMetroServiceEndLabel(fleet.serviceEndSec)
        : undefined
    const windowLabel = startLabel && endLabel ? `${startLabel}\u2013${endLabel} IST` : undefined

    if (running > 0) {
      return {
        title: 'Namma Metro',
        detail: `${running} scheduled${endLabel ? ` · until ${endLabel} IST` : ''}`,
      }
    }

    if (startLabel && fleet.serviceTimeSec < (fleet.serviceStartSec ?? 0)) {
      return {
        title: 'Namma Metro',
        detail: `Service starts ${startLabel} IST · ${stations} stations`,
      }
    }
    if (endLabel && fleet.serviceTimeSec >= (fleet.serviceEndSec ?? Infinity)) {
      return {
        title: 'Namma Metro',
        detail: `Service ended ${endLabel} IST · ${stations} stations`,
      }
    }
    return {
      title: 'Namma Metro',
      detail: windowLabel ? `No trains running · service ${windowLabel}` : `${stations} stations`,
    }
  }, [
    metroError,
    metroFleetError,
    metroFleetLoading,
    metroFleetSnapshot,
    metroFleetStale,
    metroLoading,
    metroNetwork,
  ])

  const handleSelectMetroTrain = useCallback((trainId: string) => {
    setSelectedMetroTrainId(trainId)
    setMetroFleetWebglNotice('')
    setMetroFollowActive(false)
    setMetroRideActive(false)
    setFollowMetroTrainId((current) => (current ? trainId : ''))
  }, [])

  const handleToggleFollowMetroTrain = useCallback(() => {
    if (!selectedMetroTrainId) return
    setMetroFollowActive(false)
    setMetroRideActive(false)
    setMetroFleetWebglNotice('')
    setFollowMetroTrainId((current) =>
      current === selectedMetroTrainId ? '' : selectedMetroTrainId,
    )
  }, [selectedMetroTrainId])

  const handleSwitchMetroTrain = useCallback(
    (delta: -1 | 1) => {
      const trains = metroFleetSnapshot?.trains ?? []
      if (!trains.length) return
      const currentIdx = trains.findIndex((t) => t.id === selectedMetroTrainId)
      const nextIdx = currentIdx === -1 ? 0 : (currentIdx + delta + trains.length) % trains.length
      const nextTrain = trains[nextIdx]
      if (!nextTrain) return
      setSelectedMetroTrainId(nextTrain.id)
      setMetroFleetWebglNotice('')
      if (followMetroTrainId || metroFleetRideActive) {
        setFollowMetroTrainId(nextTrain.id)
      }
    },
    [followMetroTrainId, metroFleetRideActive, metroFleetSnapshot?.trains, selectedMetroTrainId],
  )

  const handleResetMetroCamera = useCallback(() => {
    setMetroCameraResetCount((count) => count + 1)
  }, [])

  const startMetroFleetRide3D = useCallback(() => {
    if (!selectedMetroTrainId) return
    setMetroFollowActive(false)
    setMetroRideActive(false)
    if (!isWebGLAvailable()) {
      setMetroFleetRideActive(false)
      setFollowMetroTrainId(selectedMetroTrainId)
      setMetroFleetWebglNotice(
        '3D view is unavailable in this browser (WebGL unavailable). Showing 2D train follow.',
      )
      return
    }
    setMetroFleetWebglNotice('')
    setFollowMetroTrainId(selectedMetroTrainId)
    setMetroRideControlsVisible(true)
    setRideLightingOverride(undefined)
    setMetroFleetRideActive(true)
  }, [selectedMetroTrainId])

  const exitMetroFleetRide3D = useCallback(() => {
    setMetroFleetRideActive(false)
    setFollowMetroTrainId('')
  }, [])

  const switchMetroFleetRideToFollow = useCallback(() => {
    setMetroFleetRideActive(false)
    if (selectedMetroTrainId) {
      setFollowMetroTrainId(selectedMetroTrainId)
    }
  }, [selectedMetroTrainId])

  const handleCloseMetroTrain = useCallback(() => {
    setSelectedMetroTrainId('')
    setFollowMetroTrainId('')
    setMetroFleetRideActive(false)
    setMetroFleetWebglNotice('')
  }, [])

  useEffect(() => {
    if (
      !hasMetro ||
      transportMode !== 'metro' ||
      (metroFareCatalog && metroGtfsFares && metroFaresRetryCount === 0)
    ) {
      return
    }
    const controller = new AbortController()
    const epoch = modeEpochRef.current
    const requestCityId = activeCityIdRef.current
    const requestCityEpoch = cityEpochRef.current
    const fareLoaderOpts = {
      city,
      cityEpoch: requestCityEpoch,
      getCurrentEpoch: () => cityEpochRef.current,
    }
    setMetroFaresLoading(true)
    setMetroFaresError('')
    Promise.all([
      loadMetroFareCatalog(controller.signal, fareLoaderOpts),
      loadMetroGtfsFares(controller.signal, fareLoaderOpts),
      loadMetroFareMetadata(controller.signal, fareLoaderOpts),
    ])
      .then(([catalog, gtfs, metadata]) => {
        if (
          controller.signal.aborted ||
          !isCityAndModeResponseCurrent(
            requestCityId,
            requestCityEpoch,
            'metro',
            epoch,
            activeCityIdRef.current,
            cityEpochRef.current,
            activeModeRef.current,
            modeEpochRef.current,
          )
        ) {
          return
        }
        // Only replace valid in-memory configuration once the new payload passes validation.
        setMetroFareCatalog(catalog)
        setMetroGtfsFares(gtfs)
        if (metadata) setMetroFareMetadata(metadata)
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        if (
          !isCityAndModeResponseCurrent(
            requestCityId,
            requestCityEpoch,
            'metro',
            epoch,
            activeCityIdRef.current,
            cityEpochRef.current,
            activeModeRef.current,
            modeEpochRef.current,
          )
        ) {
          return
        }
        setMetroFaresError(error instanceof Error ? error.message : 'Could not load Metro fares')
      })
      .finally(() => {
        if (!controller.signal.aborted) setMetroFaresLoading(false)
      })
    return () => controller.abort()
  }, [city, cityEpoch, hasMetro, metroFareCatalog, metroFaresRetryCount, metroGtfsFares, transportMode])

  useEffect(() => {
    document.title =
      hasMetro && transportMode === 'metro'
        ? `${city.branding.appName} — Metro · ${city.name}`
        : city.id === 'bengaluru'
          ? `${city.branding.appName} — ${city.branding.tagline}`
          : `${city.branding.appName} — ${city.name}`
  }, [city.branding.appName, city.branding.tagline, city.id, city.name, hasMetro, transportMode])

  useEffect(() => {
    if (!showResults) return
    const handlePointer = (event: PointerEvent) => {
      if (bmtcSearchWrapRef.current && !bmtcSearchWrapRef.current.contains(event.target as Node)) {
        setShowResults(false)
      }
    }
    window.addEventListener('pointerdown', handlePointer)
    return () => window.removeEventListener('pointerdown', handlePointer)
  }, [showResults])

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const preference = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => setSystemDark(preference.matches)
    preference.addEventListener('change', update)
    return () => preference.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    const dark = themeMode === 'dark' || (themeMode === 'system' && systemDark)
    document.documentElement.classList.toggle('dark', dark)
    try {
      localStorage.setItem('bmtcradar-theme', themeMode)
    } catch {
      // Theme still works for this tab if storage is unavailable.
    }
  }, [systemDark, themeMode])

  useEffect(() => {
    if (mapTime === null || playbackRate === 0) return
    const timer = window.setInterval(
      () =>
        setMapTime((time) => {
          if (time === null) return null
          if (!rideVehicleId) return time + playbackRate * 1000
          const latest = historyRef.current.at(-1)?.timestamp ?? time
          return Math.min(latest, time + playbackRate * 1000)
        }),
      1000,
    )
    return () => window.clearInterval(timer)
  }, [mapTime === null, playbackRate, rideVehicleId])

  // Everything people read or tap uses places; stopMap keeps exact positions for route geometry.
  const { stops, stopMap, places: stopPlaces, placeByStopId } = busStops ?? NO_STOPS
  const staticRoutes = busRoutes?.routes ?? NO_ROUTES
  const routes = useMemo(
    () =>
      hasTimetableEstimates && mangaluruTimetable?.extraRoutes.length
        ? [...staticRoutes, ...mangaluruTimetable.extraRoutes]
        : staticRoutes,
    [hasTimetableEstimates, mangaluruTimetable, staticRoutes],
  )
  const timetableStats = useMemo(
    () => (hasTimetableEstimates ? mangaluruTimetable?.getSummaryStats() : undefined),
    [hasTimetableEstimates, mangaluruTimetable],
  )
  const timetableCalendarExpired = Boolean(
    hasTimetableEstimates && mangaluruTimetable?.isCalendarExpiredAt(mapTime ?? clock),
  )
  const routeMap = useMemo(() => new Map(routes.map((route) => [route.id, route])), [routes])
  const selectedRoute = routeMap.get(selectedRouteId)
  const selectedRouteOperator = useMemo(
    () =>
      selectedRoute
        ? resolveRouteOperator(busOperators, selectedRoute, {
            mode: 'bus',
            providerOperatorIds: busStaticProvider?.operatorIds,
          })
        : undefined,
    [busOperators, busStaticProvider, selectedRoute],
  )
  const routeOperatorCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const operator of busOperators) counts.set(operator.id, 0)
    for (const route of routes) {
      const op = resolveRouteOperator(busOperators, route, {
        mode: 'bus',
        providerOperatorIds: busStaticProvider?.operatorIds,
      })
      if (op) counts.set(op.id, (counts.get(op.id) ?? 0) + 1)
    }
    return counts
  }, [busOperators, busStaticProvider, routes])
  const operatorFilteredRoutes = useMemo(() => {
    if (!activeOperatorId) return routes
    return routes.filter((route) => {
      const op = resolveRouteOperator(busOperators, route, {
        mode: 'bus',
        providerOperatorIds: busStaticProvider?.operatorIds,
      })
      return op?.id === activeOperatorId
    })
  }, [activeOperatorId, busOperators, busStaticProvider, routes])
  const selectedOperatorFilter = busOperators.find((op) => op.id === activeOperatorId)
  const unmappedStopNames = busManifest?.unmatchedStops ?? []
  const matchedUnmappedStops = useMemo(() => {
    const needle = unmappedStopQuery.trim().toLowerCase()
    if (!needle) return unmappedStopNames
    return unmappedStopNames.filter((name) => name.toLowerCase().includes(needle))
  }, [unmappedStopNames, unmappedStopQuery])
  const selectedStop = placeByStopId.get(selectedStopId)
  const resolvedTheme = themeMode === 'system' ? (systemDark ? 'dark' : 'light') : themeMode
  const mapVehicles = useMemo(() => {
    if (mapTime === null) return vehicles
    return vehiclesAtTime(historyRef.current, mapTime)
  }, [mapTime, vehicles])
  const filteredMapVehicles = useMemo(
    () =>
      activeServices.length === 0
        ? mapVehicles
        : mapVehicles.filter((vehicle) =>
            activeServices.includes(
              serviceTypeFor(vehicle, routeMap.get(vehicle.routeId), cityOperators),
            ),
          ),
    [activeServices, cityOperators, mapVehicles, routeMap],
  )
  const visibleMapVehicles = useMemo(() => {
    if (!mapBounds) return mapVehicles
    return mapVehicles.filter(
      (vehicle) =>
        vehicle.lat >= mapBounds.south &&
        vehicle.lat <= mapBounds.north &&
        vehicle.lon >= mapBounds.west &&
        vehicle.lon <= mapBounds.east,
    )
  }, [mapBounds, mapVehicles])
  const visibleFilteredMapVehicles = useMemo(
    () =>
      activeServices.length === 0
        ? visibleMapVehicles
        : visibleMapVehicles.filter((vehicle) =>
            activeServices.includes(
              serviceTypeFor(vehicle, routeMap.get(vehicle.routeId), cityOperators),
            ),
          ),
    [activeServices, cityOperators, routeMap, visibleMapVehicles],
  )
  const trackedMapVehicleId = rideVehicleId || followVehicleId || selectedVehicleId
  const vehiclesForMap = useMemo(() => {
    if (filteredMapVehicles.some((vehicle) => getVehicleKey(vehicle) === trackedMapVehicleId))
      return filteredMapVehicles
    const tracked = mapVehicles.find((vehicle) => getVehicleKey(vehicle) === trackedMapVehicleId)
    return tracked ? [...filteredMapVehicles, tracked] : filteredMapVehicles
  }, [filteredMapVehicles, mapVehicles, trackedMapVehicleId])
  const selectedVehicle = mapVehicles.find((vehicle) => getVehicleKey(vehicle) === selectedVehicleId)
  const rideVehicle = mapVehicles.find((vehicle) => getVehicleKey(vehicle) === rideVehicleId)
  const rideRoute = routeMap.get(rideVehicle?.routeId ?? selectedRouteId)
  const mapDayStart = istDayStart(mapTime ?? clock)
  const selectedMinute = Math.max(
    0,
    Math.min(1439, Math.floor(((mapTime ?? clock) - mapDayStart) / 60_000)),
  )
  const routePatterns = useMemo(() => {
    if (!selectedRoute) return []
    return (patternShards[selectedRoute.patternBucket] ?? []).filter(
      (pattern) => pattern.routeId === selectedRoute.id,
    )
  }, [patternShards, selectedRoute])
  const selectedPattern = routePatterns.find((pattern) => pattern.id === selectedPatternId)

  useEffect(() => {
    const bucket = selectedRoute?.patternBucket
    if (
      !cityPatternsBase ||
      bucket === undefined ||
      bucket < 0 ||
      patternShards[bucket] ||
      patternRequests.current.has(bucket) ||
      patternErrors[bucket]
    )
      return
    const controller = new AbortController()
    const requestCityId = activeCityIdRef.current
    const requestCityEpoch = cityEpochRef.current
    patternRequests.current.add(bucket)
    loadBusPatternBucket(bucket, controller.signal, {
      city,
      provider: busStaticProvider,
      cityEpoch: requestCityEpoch,
      getCurrentEpoch: () => cityEpochRef.current,
    })
      .then((data) => {
        if (activeCityIdRef.current !== requestCityId || cityEpochRef.current !== requestCityEpoch) {
          return
        }
        setPatternShards((current) => ({ ...current, [bucket]: data }))
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        if (activeCityIdRef.current !== requestCityId || cityEpochRef.current !== requestCityEpoch) {
          return
        }
        setPatternErrors((current) => ({
          ...current,
          [bucket]: error instanceof Error ? error.message : 'Route details are unavailable',
        }))
      })
      .finally(() => {
        patternRequests.current.delete(bucket)
      })
    return () => controller.abort()
  }, [busStaticProvider, city, cityPatternsBase, patternErrors, patternShards, selectedRoute?.patternBucket])

  useEffect(() => {
    if (!routePatterns.length || routePatterns.some((pattern) => pattern.id === selectedPatternId))
      return
    const match = selectedVehicle
      ? closestPattern(routePatterns, stopMap, selectedVehicle)
      : undefined
    setSelectedPatternId(match?.id ?? routePatterns[0]!.id)
  }, [routePatterns, selectedPatternId, selectedVehicle, stopMap])

  // Derived, not state: a loading flag in the effect's own dependencies would re-run it and
  // abort the download it had just started.
  const loadingShapes = Boolean(selectedPattern?.shapeId) && !shapeMap && !shapeError
  useEffect(() => {
    if (!loadingShapes) return
    let active = true
    loadRouteShapes({
      city,
      cityEpoch: cityEpochRef.current,
      getCurrentEpoch: () => cityEpochRef.current,
    }).then(
      (data) => active && setShapeMap(data),
      (error: unknown) =>
        active &&
        setShapeError(error instanceof Error ? error.message : 'Route geometry is unavailable'),
    )
    return () => {
      active = false
    }
  }, [loadingShapes])

  const routeLine = useMemo(() => {
    // Wait for the road geometry instead of flashing straight lines between stops.
    if (!selectedPattern || loadingShapes) return undefined
    const encoded = shapeMap?.[selectedPattern.shapeId]
    if (encoded) return decodePolyline(encoded)
    return selectedPattern.stopIds
      .map((stopId) => stopMap.get(stopId))
      .filter((stop): stop is Stop => Boolean(stop))
      .map((stop) => [stop.lon, stop.lat] as [number, number])
  }, [loadingShapes, selectedPattern, shapeMap, stopMap])

  // The panel describes the bus where it is drawn, so the distance counts down as it drives
  const liveSelectedPose =
    rideBusPose && (rideBusPose.vehicleId === rideVehicleId || rideBusPose.vehicleId === selectedVehicleId)
      ? rideBusPose
      : undefined
  const drawnRideBus = rideBusPose?.vehicleId === rideVehicleId ? rideBusPose : undefined
  const selectedVehicleLive = useMemo(
    () =>
      selectedVehicle && liveSelectedPose?.vehicleId === getVehicleKey(selectedVehicle)
        ? { ...selectedVehicle, lat: liveSelectedPose.lat, lon: liveSelectedPose.lon }
        : selectedVehicle,
    [liveSelectedPose, selectedVehicle],
  )
  const selectedBusProgress = useMemo(
    () =>
      selectedVehicleLive
        ? computeBusTripProgress(selectedPattern, routeLine, stopMap, selectedVehicleLive, {
            nowSec: clock / 1000,
            liveSpeedMps: liveSelectedPose?.speedMps,
            liveHeading: liveSelectedPose?.bearing,
          })
        : undefined,
    [clock, liveSelectedPose?.bearing, liveSelectedPose?.speedMps, routeLine, selectedPattern, selectedVehicleLive, stopMap],
  )
  const nextRideStop = useMemo(
    () =>
      nextStopAlongRoute(
        selectedPattern,
        routeLine,
        stopMap,
        rideVehicle && drawnRideBus
          ? { ...rideVehicle, lat: drawnRideBus.lat, lon: drawnRideBus.lon }
          : (rideVehicle ?? selectedVehicle),
      ),
    [drawnRideBus, rideVehicle, routeLine, selectedPattern, selectedVehicle, stopMap],
  )
  const handleBusTelemetry = useCallback(
    (vehicleId: string, pose: BusPose, patternId?: string) => {
      if (vehicleId !== rideVehicleId && vehicleId !== selectedVehicleId) return
      setRideBusPose({ vehicleId, ...pose })
      // The bus may start its return trip during the ride or while tracked
      if (patternId && vehicleId === rideVehicleId) setSelectedPatternId(patternId)
    },
    [rideVehicleId, selectedVehicleId],
  )
  const previewedJourney = useMemo(() => {
    if (!selectedJourneyKey || selectedRouteId || selectedVehicleId) return undefined
    return journeyResults.find(
      (legs) => legs.map(({ pattern }) => pattern.id).join('+') === selectedJourneyKey,
    )
  }, [journeyResults, selectedJourneyKey, selectedRouteId, selectedVehicleId])
  const previewJourneyLine = useMemo(() => {
    if (!previewedJourney?.length) return undefined
    const coords: [number, number][] = []
    for (const leg of previewedJourney) {
      const encoded = shapeMap?.[leg.pattern.shapeId]
      const legLine = encoded
        ? decodePolyline(encoded)
        : leg.pattern.stopIds
            .map((id) => stopMap.get(id))
            .filter((s): s is Stop => Boolean(s))
            .map((s) => [s.lon, s.lat] as [number, number])
      if (leg.walk && legLine.length > 1) {
        const board = stopMap.get(leg.walk.boardStopId)
        const alight = stopMap.get(leg.walk.alightStopId)
        if (board && alight) {
          const nearest = (target: Stop) => {
            let best = 0
            let bestD = Infinity
            legLine.forEach(([lon, lat], i) => {
              const d = (lon - target.lon) ** 2 + (lat - target.lat) ** 2
              if (d < bestD) { bestD = d; best = i }
            })
            return best
          }
          const lo = nearest(board)
          const hi = nearest(alight)
          coords.push(...(lo <= hi ? legLine.slice(lo, hi + 1) : legLine.slice(hi, lo + 1).reverse()))
          continue
        }
      }
      coords.push(...legLine)
    }
    return coords.length >= 2 ? coords : undefined
  }, [previewedJourney, shapeMap, stopMap])
  const selectedScheduledTrip = useMemo(() => {
    if (!hasTimetableEstimates || !mangaluruTimetable || !selectedVehicle) return undefined
    const key = getVehicleKey(selectedVehicle)
    if (!isMangaluruTimetableVehicleKey(key)) return undefined
    return mangaluruTimetable.getTripDetails(key, mapTime ?? clock)
  }, [clock, hasTimetableEstimates, mangaluruTimetable, mapTime, selectedVehicle])
  const selectedRouteDepartures = useMemo(() => {
    if (!hasTimetableEstimates || !mangaluruTimetable || !selectedRoute) return []
    return mangaluruTimetable.getNextDeparturesForRoute(selectedRoute.id, mapTime ?? clock, 6)
  }, [clock, hasTimetableEstimates, mangaluruTimetable, mapTime, selectedRoute])
  const selectedStopArrivals = useMemo(() => {
    if (!hasTimetableEstimates || !mangaluruTimetable || !selectedStop) return []
    return mangaluruTimetable.getNextArrivalsForStop(selectedStop, mapTime ?? clock, 8)
  }, [clock, hasTimetableEstimates, mangaluruTimetable, mapTime, selectedStop])
  const mapTimetableEstimator = useMemo(() => {
    if (!hasTimetableEstimates || !mangaluruTimetable) return undefined
    return {
      sampleAt: (nowMs: number) => mangaluruTimetable.sampleVehiclesAt(nowMs),
      sampleOne: (vehicleKey: string, nowMs: number) => {
        const details = mangaluruTimetable.getTripDetails(vehicleKey, nowMs)
        if (!details) return undefined
        const sampled = mangaluruTimetable
          .sampleVehiclesAt(nowMs)
          .find((v) => getVehicleKey(v) === vehicleKey)
        if (!sampled) return undefined
        return {
          lat: sampled.lat,
          lon: sampled.lon,
          bearing: details.bearing,
          speedMps: details.speedKmh / 3.6,
          movesBy: 'timetable' as const,
        }
      },
      filterVehicle:
        activeServices.length === 0
          ? undefined
          : (vehicle: Vehicle) =>
              activeServices.includes(
                serviceTypeFor(vehicle, routeMap.get(vehicle.routeId), cityOperators),
              ),
    }
  }, [activeServices, cityOperators, hasTimetableEstimates, mangaluruTimetable, routeMap])
  const activeMapLine =
    selectedScheduledTrip && selectedScheduledTrip.routeLine.length >= 2
      ? selectedScheduledTrip.routeLine
      : (routeLine ?? previewJourneyLine)
  const activeRouteStops = useMemo(() => {
    if (selectedScheduledTrip?.stopStates.length) {
      const lastIdx = selectedScheduledTrip.stopStates.length - 1
      return selectedScheduledTrip.stopStates.map(({ stop, index, state }) => ({
        id: `${stop.id}-${index}`,
        name: stop.name,
        lat: stop.lat,
        lon: stop.lon,
        role: (index === 0
          ? 'origin'
          : index === lastIdx
            ? 'destination'
            : state) as 'origin' | 'destination' | 'transfer' | 'completed' | 'next' | 'upcoming',
      }))
    }
    if (selectedVehicle && selectedBusProgress?.stopStates.length) {
      const lastIdx = selectedBusProgress.stopStates.length - 1
      return selectedBusProgress.stopStates.map(({ stop, index, state }) => ({
        id: `${stop.id}-${index}`,
        name: stop.name,
        lat: stop.lat,
        lon: stop.lon,
        role: (index === 0
          ? 'origin'
          : index === lastIdx
            ? 'destination'
            : state) as 'origin' | 'destination' | 'transfer' | 'completed' | 'next' | 'upcoming',
      }))
    }
    if (selectedPattern && selectedRouteId) {
      const valid = selectedPattern.stopIds
        .map((id) => stopMap.get(id))
        .filter((s): s is Stop => Boolean(s))
      const lastIdx = valid.length - 1
      return valid.map((stop, index) => ({
        id: `${stop.id}-${index}`,
        name: stop.name,
        lat: stop.lat,
        lon: stop.lon,
        role: (index === 0 ? 'origin' : index === lastIdx ? 'destination' : 'upcoming') as
          | 'origin'
          | 'destination'
          | 'transfer'
          | 'completed'
          | 'next'
          | 'upcoming',
      }))
    }
    if (previewedJourney?.length) {
      const stopsOut: {
        id: string
        name: string
        lat: number
        lon: number
        role: 'origin' | 'destination' | 'transfer' | 'completed' | 'next' | 'upcoming'
      }[] = []
      const originSet = new Set(placeByStopId.get(originStopId)?.members.map((m) => m.id) ?? [originStopId])
      const destSet = new Set(placeByStopId.get(destinationStopId)?.members.map((m) => m.id) ?? [destinationStopId])
      previewedJourney.forEach((leg, legIdx) => {
        const stopIds = leg.pattern.stopIds
        const startIdx = leg.walk?.boardStopId
          ? stopIds.indexOf(leg.walk.boardStopId)
          : stopIds.findIndex((id) => originSet.has(id))
        let endIdx = -1
        if (leg.walk?.alightStopId) {
          for (let i = Math.max(0, startIdx); i < stopIds.length; i++) {
            if (stopIds[i] === leg.walk.alightStopId) { endIdx = i; break }
          }
        } else {
          for (let i = Math.max(0, startIdx); i < stopIds.length; i++) {
            if (destSet.has(stopIds[i]!)) { endIdx = i; break }
          }
        }
        const slice =
          startIdx >= 0 && endIdx >= startIdx ? stopIds.slice(startIdx, endIdx + 1) : stopIds
        slice.forEach((id, i) => {
          const stop = stopMap.get(id)
          if (!stop) return
          const isStart = legIdx === 0 && i === 0
          const isEnd = legIdx === previewedJourney.length - 1 && i === slice.length - 1
          const isTransfer = legIdx > 0 && i === 0
          stopsOut.push({
            id: `j-${legIdx}-${id}-${i}`,
            name: stop.name,
            lat: stop.lat,
            lon: stop.lon,
            role: isStart ? 'origin' : isEnd ? 'destination' : isTransfer ? 'transfer' : 'upcoming',
          })
        })
      })
      return stopsOut
    }
    return undefined
  }, [
    destinationStopId,
    originStopId,
    placeByStopId,
    previewedJourney,
    selectedBusProgress,
    selectedPattern,
    selectedRouteId,
    selectedScheduledTrip,
    selectedVehicle,
    stopMap,
  ])
  const historyRange = useMemo(() => {
    const first = historyRef.current[0]?.timestamp
    const last = historyRef.current.at(-1)?.timestamp
    return { start: first, end: last }
  }, [feedTimestamp, vehicles])

  useEffect(() => {
    if (!rideVehicleId || mapTime === null || playbackRate === 0) return
    const latest = historyRange.end
    if (latest !== undefined && mapTime >= latest) setPlaybackRate(0)
  }, [historyRange.end, mapTime, playbackRate, rideVehicleId])

  const liveBusCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const { routeId } of vehicles) counts.set(routeId, (counts.get(routeId) ?? 0) + 1)
    return counts
  }, [vehicles])
  const busiestLiveRoutes = useMemo(
    () =>
      [...liveBusCounts]
        .sort((a, b) => b[1] - a[1])
        .flatMap(([routeId]) => routeMap.get(routeId) ?? [])
        .slice(0, LANDING_ROUTE_ROWS),
    [liveBusCounts, routeMap],
  )
  const matchedRoutes = useMemo(
    () => filterBmtcRoutes(operatorFilteredRoutes, query),
    [operatorFilteredRoutes, query],
  )
  const matchedStops = useMemo(() => filterBmtcStops(stopPlaces, query), [query, stopPlaces])

  const placeSearchBias = useMemo<PlaceSearchLocationBias>(
    () => ({
      lat: city.map.center.lat,
      lon: city.map.center.lon,
      cityName: city.name,
      stateName: city.state,
      countryCode: city.country,
    }),
    [city.country, city.map.center.lat, city.map.center.lon, city.name, city.state],
  )

  const bmtcLocalSuggestions = useMemo<PlaceSuggestion[]>(() => {
    const q = query.trim()
    if (!q) return []
    const items: PlaceSuggestion[] = []
    for (const stop of matchedStops.slice(0, 6)) {
      const stopNameLower = stop.name.toLocaleLowerCase()
      const qLower = q.toLocaleLowerCase()
      const rank = stopNameLower === qLower ? -24 : stopNameLower.startsWith(qLower) ? -14 : 6
      items.push({
        id: `local:bus_stop:${stop.id}`,
        kind: 'bus_stop',
        source: 'local',
        primaryText: stop.name,
        secondaryText: `${stop.routes.length} ${busLabel} route${stop.routes.length === 1 ? '' : 's'} · ${city.name}`,
        lat: stop.lat,
        lon: stop.lon,
        zoom: 15.5,
        stopId: stop.id,
        inActiveCity: true,
        rankScore: rank,
      })
    }
    if (metroNetwork) {
      const stations = searchMetroStations(metroNetwork, q, { journeyOnly: false, limit: 4 })
      const linesById = new Map(metroNetwork.lines.map((l) => [l.id, l]))
      for (const station of stations) {
        const lineNames = station.lineIds
          .map((id) => linesById.get(id)?.name ?? id)
          .join(' · ')
        const firstColor = linesById.get(station.lineIds[0] ?? '')?.color
        const nameLower = station.name.toLocaleLowerCase()
        const qLower = q.toLocaleLowerCase()
        const rank = nameLower === qLower ? -26 : nameLower.startsWith(qLower) ? -16 : 4
        items.push({
          id: `local:metro_station:${station.id}`,
          kind: 'metro_station',
          source: 'local',
          primaryText: station.name,
          secondaryText: `${lineNames || 'Namma Metro'} · ${city.name}`,
          lat: station.lat,
          lon: station.lon,
          zoom: 16,
          metroStationId: station.id,
          color: firstColor,
          inActiveCity: true,
          rankScore: rank,
        })
      }
    }
    for (const route of matchedRoutes.slice(0, 5)) {
      const numLower = route.number.toLocaleLowerCase()
      const qLower = q.toLocaleLowerCase()
      const isRouteMatch = numLower === qLower ? -30 : numLower.startsWith(qLower) ? -18 : 12
      const liveCount = feedTimestamp ? (liveBusCounts.get(route.id) ?? 0) : undefined
      items.push({
        id: `local:bus_route:${route.id}`,
        kind: 'bus_route',
        source: 'local',
        primaryText: route.number,
        secondaryText: route.name || routeRowSubtitle,
        routeId: route.id,
        badge: busLabel,
        meta: liveCount !== undefined && liveCount > 0 ? `${liveCount} live` : undefined,
        inActiveCity: true,
        rankScore: isRouteMatch,
      })
    }
    return items
  }, [
    busLabel,
    city.name,
    feedTimestamp,
    liveBusCounts,
    matchedRoutes,
    matchedStops,
    metroNetwork,
    query,
    routeRowSubtitle,
  ])

  const originSuggestions = useMemo(() => {
    if (!originQuery.trim() || originStopId) return []
    return filterBmtcStops(stopPlaces, originQuery, 10)
  }, [originQuery, originStopId, stopPlaces])
  const destinationSuggestions = useMemo(() => {
    if (!destinationQuery.trim() || destinationStopId) return []
    return filterBmtcStops(stopPlaces, destinationQuery, 10)
  }, [destinationQuery, destinationStopId, stopPlaces])

  const clearSelection = useCallback(() => {
    setSelectedRouteId('')
    setSelectedPatternId('')
    setSelectedStopId('')
    setSelectedVehicleId('')
    setFollowVehicleId('')
    setPickTarget('')
    setSelectedJourneyKey('')
    setSelectedPlace(undefined)
    setQuery('')
    setShowResults(false)
  }, [])

  const openRoute = useCallback((route: Route, patternId = '') => {
    setSelectedRouteId(route.id)
    setSelectedPatternId(patternId)
    setSelectedStopId('')
    setSelectedVehicleId('')
    setFollowVehicleId('')
    setPickTarget('')
    setSelectedPlace(undefined)
    setQuery('')
    setShowResults(false)
  }, [])

  // Clear searched place pin when switching cities
  useEffect(() => {
    setSelectedPlace(undefined)
  }, [cityId])

  const clearMetroSelection = useCallback(() => {
    setSelectedMetroLineId('')
    setSelectedMetroDirection('')
    setSelectedMetroStationId('')
    setMetroQuery('')
    setMetroShowResults(false)
  }, [])

  const switchTransportMode = useCallback((nextMode: TransportMode) => {
    if (activeModeRef.current === nextMode) return
    activeModeRef.current = nextMode
    modeEpochRef.current += 1
    requestRef.current?.abort()
    bmtcAsyncAbortRef.current?.abort()
    metroAbortRef.current?.abort()
    setMetroLoading(false)

    // Clear all BMTC transient selection, search, planner, playback, and tracking state.
    setSelectedRouteId('')
    setSelectedPatternId('')
    setSelectedStopId('')
    setSelectedVehicleId('')
    setFollowVehicleId('')
    setRideVehicleId('')
    setQuery('')
    setShowResults(false)
    setOriginQuery('')
    setDestinationQuery('')
    setOriginStopId('')
    setDestinationStopId('')
    setActiveJourneyField('')
    setJourneyResults([])
    setSelectedJourneyKey('')
    setPickTarget('')
    setJourneyError('')
    setJourneyLoading(false)
    setUjpOpen(false)
    setUjpResult(undefined)
    setUjpSelectedJourney(undefined)
    setUjpFollowActive(false)
    setMapTime(null)
    setPlaybackRate(0)
    setTimeDialogOpen(false)

    // Clear all Metro transient selection, search, planner, and tracking state.
    setSelectedMetroLineId('')
    setSelectedMetroDirection('')
    setSelectedMetroStationId('')
    setMetroQuery('')
    setMetroShowResults(false)
    setMetroOriginStationId('')
    setMetroDestinationStationId('')
    setMetroSelectedJourney(undefined)
    setMetroDepartureTimeSec(null)
    setMetroFareCategory('SMART_CARD')
    setMetroPassengerCount(25)
    setMetroFollowActive(false)
    setMetroRideActive(false)
    setMetroRideCamera('chase')
    setMetroRideControlsVisible(true)
    setRideWindowSide('right')
    setRideLightingOverride(undefined)
    setMetroPlaybackPaused(false)
    setMetroPlaybackSpeed(1)
    setMetroWebglFallbackNotice('')
    setMetroTrackingSnapshot(undefined)
    setSelectedMetroTrainId('')
    setFollowMetroTrainId('')
    setMetroFleetRideActive(false)
    setMetroFleetWebglNotice('')
    setMetroCameraResetCount(0)
    metroTimelineRef.current = undefined

    setTransportMode(nextMode)
  }, [])

  // Clear all city-dependent data, caches, replay history, and transient state on city switch.
  // Global preferences (themeMode, sidebarCollapsed, user location) are intentionally preserved.
  useEffect(() => {
    if (previousCityEpochRef.current === cityEpoch) return
    previousCityEpochRef.current = cityEpoch
    const nextMode = transitModeToShellMode(city.defaultMode)
    activeModeRef.current = nextMode
    modeEpochRef.current += 1
    requestRef.current?.abort()
    bmtcAsyncAbortRef.current?.abort()
    metroAbortRef.current?.abort()
    patternRequests.current.clear()
    historyRef.current = []

    setMetroLoading(false)
    setVehicles([])
    setFeedTimestamp(0)
    setFeedError('')
    setMangaluruTimetable(undefined)
    setMangaluruTimetableLoading(false)
    setHealthPopoverOpen(false)
    setNetworkError('')
    setBusRoutes(undefined)
    setBusStops(undefined)
    setBusManifest(undefined)
    setActiveOperatorId('')
    setShowUnmappedStops(false)
    setUnmappedStopQuery('')
    setPatternShards({})
    setPatternErrors({})
    setShapeMap(undefined)
    setShapeError('')
    setActiveServices([])
    setMapBounds(undefined)

    // Clear BMTC transient state
    setSelectedRouteId('')
    setSelectedPatternId('')
    setSelectedStopId('')
    setSelectedVehicleId('')
    setFollowVehicleId('')
    setRideVehicleId('')
    setQuery('')
    setShowResults(false)
    setOriginQuery('')
    setDestinationQuery('')
    setOriginStopId('')
    setDestinationStopId('')
    setActiveJourneyField('')
    setJourneyResults([])
    setSelectedJourneyKey('')
    setPickTarget('')
    setJourneyError('')
    setJourneyLoading(false)
    ujpAbortRef.current?.abort()
    ujpAbortRef.current = undefined
    ujpSearchGraphRef.current = undefined
    setUjpOpen(false)
    setUjpOrigin(undefined)
    setUjpDestination(undefined)
    setUjpWaypoints([])
    setUjpAllowedModes([...city.enabledModes])
    setUjpDepartureTimeSec(null)
    setUjpResult(undefined)
    setUjpSelectedJourney(undefined)
    setUjpSearching(false)
    setUjpLoadingText('')
    setUjpFollowActive(false)
    setUjpFocusCount(0)
    setMapTime(null)
    setPlaybackRate(0)
    setTimeDialogOpen(false)

    // Clear Metro transient & cached state
    setMetroNetwork(undefined)
    setMetroPlanned(undefined)
    setMetroInfrastructure(undefined)
    setMetroShapes({})
    setMetroSchedules(undefined)
    setMetroFareCatalog(undefined)
    setMetroGtfsFares(undefined)
    setMetroFareMetadata(undefined)
    setSelectedMetroLineId('')
    setSelectedMetroDirection('')
    setSelectedMetroStationId('')
    setMetroQuery('')
    setMetroShowResults(false)
    setMetroOriginStationId('')
    setMetroDestinationStationId('')
    setMetroSelectedJourney(undefined)
    setMetroDepartureTimeSec(null)
    setMetroFareCategory('SMART_CARD')
    setMetroPassengerCount(25)
    setMetroFollowActive(false)
    setMetroRideActive(false)
    setMetroRideCamera('chase')
    setMetroRideControlsVisible(true)
    setRideWindowSide('right')
    setRideLightingOverride(undefined)
    setMetroPlaybackPaused(false)
    setMetroPlaybackSpeed(1)
    setMetroWebglFallbackNotice('')
    setMetroTrackingSnapshot(undefined)
    setSelectedMetroTrainId('')
    setFollowMetroTrainId('')
    setMetroFleetRideActive(false)
    setMetroFleetSnapshot(undefined)
    setLiveSelectedMetroTrain(undefined)
    setMetroFleetWebglNotice('')
    setMetroCameraResetCount(0)
    metroTimelineRef.current = undefined
    metroFleetRef.current?.clear()
    metroFleetRef.current = undefined
    metroFleetProviderRef.current = undefined
    clearMetroFareCache()

    setTransportMode(nextMode)
  }, [city.defaultMode, cityEpoch])

  const displayMetroLines = useMemo(
    () => (metroNetwork ? buildMetroDisplayLines(metroNetwork, metroPlanned) : []),
    [metroNetwork, metroPlanned],
  )

  const metroLinesById = useMemo(
    () => new Map(displayMetroLines.map((line) => [line.id, line])),
    [displayMetroLines],
  )
  const metroStationsById = useMemo(
    () => new Map((metroNetwork?.stations ?? []).map((station) => [station.id, station])),
    [metroNetwork],
  )

  const metroNetworkTracks = useMemo(
    () =>
      metroNetwork && Object.keys(metroShapes).length > 0
        ? buildMetroNetworkTrackGeometries(metroNetwork, metroShapes, metroInfrastructure)
        : [],
    [metroInfrastructure, metroNetwork, metroShapes],
  )

  const metroEstimator = useMemo(() => {
    if (!metroSelectedJourney || !metroNetwork) return undefined
    const { dateStr } = getIstDateAndTimeSec()
    return createMetroPositionEstimator({
      journey: metroSelectedJourney,
      network: metroNetwork,
      schedules: metroSchedules,
      shapes: metroShapes,
      infrastructure: metroInfrastructure,
      dateStr,
    })
  }, [metroInfrastructure, metroNetwork, metroSchedules, metroSelectedJourney, metroShapes])

  const ensureMetroTimeline = useCallback(
    (forceRestart = false) => {
      if (!metroEstimator || !metroSelectedJourney) return undefined
      if (!forceRestart && metroTimelineRef.current?.journeyId === metroSelectedJourney.id) {
        return metroTimelineRef.current
      }
      const startSec = metroEstimator.journeyStartSec ?? 0
      const endSec = metroEstimator.journeyEndSec ?? 1
      const { timeSec: nowIstSec } = getIstDateAndTimeSec()
      const initialSec =
        !forceRestart &&
        metroDepartureTimeSec === null &&
        nowIstSec > startSec &&
        nowIstSec < endSec
          ? nowIstSec
          : startSec
      const next = createMetroTimeline({
        journeyId: metroSelectedJourney.id,
        startSec,
        endSec,
        initialJourneySec: initialSec,
        speed: metroPlaybackSpeed,
        paused: false,
      })
      metroTimelineRef.current = next
      setMetroPlaybackPaused(false)
      return next
    },
    [metroDepartureTimeSec, metroEstimator, metroPlaybackSpeed, metroSelectedJourney],
  )

  useEffect(() => {
    if (!metroSelectedJourney) {
      setMetroFollowActive(false)
      setMetroRideActive(false)
      setMetroWebglFallbackNotice('')
      setMetroTrackingSnapshot(undefined)
      metroTimelineRef.current = undefined
      return
    }
    if (
      metroTimelineRef.current &&
      metroTimelineRef.current.journeyId !== metroSelectedJourney.id
    ) {
      setMetroFollowActive(false)
      setMetroRideActive(false)
      setMetroWebglFallbackNotice('')
      setMetroTrackingSnapshot(undefined)
      metroTimelineRef.current = undefined
    }
  }, [metroSelectedJourney?.id])

  const handleMetroTelemetrySync = useCallback((nextState: MetroTrackingState) => {
    setMetroTrackingSnapshot(nextState)
    const currentTl = metroTimelineRef.current
    if (nextState.status === 'COMPLETED' && currentTl && !currentTl.paused) {
      metroTimelineRef.current = pauseMetroTimeline(currentTl)
      setMetroPlaybackPaused(true)
    }
  }, [])

  useEffect(() => {
    if (transportMode !== 'metro' || (!metroFollowActive && !metroRideActive) || !metroEstimator) {
      return
    }
    const tl = ensureMetroTimeline(false)
    if (!tl) return
    const syncOnce = () => {
      const currentTl = metroTimelineRef.current
      if (!currentTl) return
      const sec = getMetroTimelineSeconds(currentTl)
      handleMetroTelemetrySync(metroEstimator.estimateAt(sec))
    }
    syncOnce()
    // During active 3D ride, MapCanvas's single rAF loop drives 60fps train motion
    // and emits telemetry (~1Hz / on milestones) without triggering 220ms React renders.
    if (metroPlaybackPaused || metroRideActive) return
    const timer = window.setInterval(syncOnce, 450)
    return () => window.clearInterval(timer)
  }, [
    ensureMetroTimeline,
    handleMetroTelemetrySync,
    metroEstimator,
    metroFollowActive,
    metroPlaybackPaused,
    metroRideActive,
    transportMode,
  ])

  const getMetroLiveTracking = useCallback(
    (nowMs?: number) => {
      const tl = metroTimelineRef.current
      if (!metroEstimator || !tl) return undefined
      const sec = getMetroTimelineSeconds(tl, nowMs)
      return {
        state: metroEstimator.estimateAt(sec),
        cars: metroEstimator.getConsistCarsAt(sec),
      }
    },
    [metroEstimator],
  )

  const toggleMetroFollow = useCallback(() => {
    if (!metroEstimator || !metroSelectedJourney) return
    if (metroFollowActive) {
      setMetroFollowActive(false)
      setMetroWebglFallbackNotice('')
      return
    }
    setFollowMetroTrainId('')
    setMetroFleetRideActive(false)
    const tl = ensureMetroTimeline(false)
    if (tl) {
      setMetroTrackingSnapshot(metroEstimator.estimateAt(getMetroTimelineSeconds(tl)))
    }
    setMetroWebglFallbackNotice('')
    setMetroFollowActive(true)
  }, [ensureMetroTimeline, metroEstimator, metroFollowActive, metroSelectedJourney])

  const startMetroRide3D = useCallback(() => {
    if (!metroEstimator || !metroSelectedJourney) return
    setFollowMetroTrainId('')
    setMetroFleetRideActive(false)
    const tl = ensureMetroTimeline(false)
    if (tl) {
      setMetroTrackingSnapshot(metroEstimator.estimateAt(getMetroTimelineSeconds(tl)))
    }
    if (!isWebGLAvailable()) {
      setMetroRideActive(false)
      setMetroFollowActive(true)
      setMetroWebglFallbackNotice(
        '3D view is unavailable in this browser (WebGL unavailable). Showing synchronized 2D Metro Follow.',
      )
      return
    }
    setMetroWebglFallbackNotice('')
    setMetroFollowActive(true)
    setMetroRideControlsVisible(true)
    setRideLightingOverride(undefined)
    setMetroRideActive(true)
  }, [ensureMetroTimeline, metroEstimator, metroSelectedJourney])

  const handleMetroWebGLFallback = useCallback(() => {
    if (metroFleetRideActive) {
      setMetroFleetRideActive(false)
      if (selectedMetroTrainId) setFollowMetroTrainId(selectedMetroTrainId)
      setMetroFleetWebglNotice(
        '3D Metro view could not initialize on this device. Showing 2D train follow.',
      )
      return
    }
    setMetroRideActive(false)
    setMetroFollowActive(true)
    setMetroWebglFallbackNotice(
      '3D Metro view could not initialize on this device. Showing synchronized 2D Metro Follow.',
    )
  }, [metroFleetRideActive, selectedMetroTrainId])

  const toggleMetroPlaybackPause = useCallback(() => {
    const tl = metroTimelineRef.current
    if (!tl || !metroEstimator) return
    const next = tl.paused ? resumeMetroTimeline(tl) : pauseMetroTimeline(tl)
    metroTimelineRef.current = next
    setMetroPlaybackPaused(next.paused)
    setMetroTrackingSnapshot(metroEstimator.estimateAt(getMetroTimelineSeconds(next)))
  }, [metroEstimator])

  const changeMetroPlaybackSpeed = useCallback(
    (speed: 1 | 2 | 4) => {
      setMetroPlaybackSpeed(speed)
      const tl = metroTimelineRef.current
      if (!tl || !metroEstimator) return
      const next = setMetroTimelineSpeed(tl, speed)
      metroTimelineRef.current = next
      setMetroTrackingSnapshot(metroEstimator.estimateAt(getMetroTimelineSeconds(next)))
    },
    [metroEstimator],
  )

  const seekMetroTracking = useCallback(
    (targetSec: number) => {
      const tl = metroTimelineRef.current
      if (!tl || !metroEstimator) return
      const next = seekMetroTimeline(tl, targetSec)
      metroTimelineRef.current = next
      setMetroTrackingSnapshot(metroEstimator.estimateAt(getMetroTimelineSeconds(next)))
    },
    [metroEstimator],
  )

  const restartMetroTracking = useCallback(() => {
    if (!metroEstimator) return
    const tl = ensureMetroTimeline(true)
    if (tl) {
      setMetroTrackingSnapshot(metroEstimator.estimateAt(getMetroTimelineSeconds(tl)))
    }
  }, [ensureMetroTimeline, metroEstimator])

  const exitMetroRide3D = useCallback(() => {
    setMetroRideActive(false)
    setMetroFollowActive(false)
  }, [])

  const switchMetroRideToFollow = useCallback(() => {
    setMetroRideActive(false)
    setMetroFollowActive(true)
  }, [])

  const openMetroLine = useCallback((lineId: string) => {
    setSelectedMetroLineId(lineId)
    setSelectedMetroDirection('')
    setSelectedMetroStationId('')
    setMetroQuery('')
    setMetroShowResults(false)
  }, [])

  const openMetroStation = useCallback((stationId: string) => {
    setSelectedMetroStationId(stationId)
    setSelectedMetroLineId('')
    setSelectedMetroDirection('')
    setMetroQuery('')
    setMetroShowResults(false)
  }, [])

  const findJourneys = useCallback(async () => {
    if (!busStops || !originStopId || !destinationStopId || originStopId === destinationStopId)
      return
    const origin = placeByStopId.get(originStopId)
    const destination = placeByStopId.get(destinationStopId)
    if (!origin || !destination) return
    const originPlace = origin.members
    const destinationPlace = destination.members
    bmtcAsyncAbortRef.current?.abort()
    const controller = new AbortController()
    bmtcAsyncAbortRef.current = controller
    const epoch = modeEpochRef.current
    setJourneyLoading(true)
    setJourneyError('')
    setJourneyResults([])
    setActiveJourneyField('')
    try {
      const shards = { ...patternShards }
      const loadPatterns = async (routeIds: Set<string>) => {
        const buckets = new Set(
          [...routeIds].flatMap((routeId) => routeMap.get(routeId)?.patternBucket ?? []),
        )
        await Promise.all(
          [...buckets].map(async (bucket) => {
            if (shards[bucket]) return
            if (!cityPatternsBase) return
            shards[bucket] = await loadBusPatternBucket(bucket, controller.signal, {
              city,
              provider: busStaticProvider,
              cityEpoch: cityEpochRef.current,
              getCurrentEpoch: () => cityEpochRef.current,
            })
          }),
        )
        return [...buckets]
          .flatMap((bucket) => shards[bucket] ?? [])
          .filter((pattern) => routeIds.has(pattern.routeId))
      }
      const liveRouteIds = new Set(liveBusCounts.keys())
      const commonRouteIds = commonBmtcRouteIds(originPlace, destinationPlace)
      // Each result lists its buses in order: one for a direct trip, two for one change.
      let trips: JourneyOption[][] = matchDirectBmtcJourneys(
        await loadPatterns(commonRouteIds),
        commonRouteIds,
        new Set(originPlace.map((stop) => stop.id)),
        new Set(destinationPlace.map((stop) => stop.id)),
        routeMap,
        liveRouteIds,
      ).map((option) => [option])
      const isLive = (legs: JourneyOption[]) =>
        legs.every(({ route }) => liveRouteIds.has(route.id))
      // Keep looking while nothing found so far has a live bus; live trips found later go on top.
      const needsMore = () => !trips.length || (liveRouteIds.size > 0 && !trips.some(isLive))
      const addTrips = (found: JourneyOption[][]) => {
        trips = trips.length ? [...found.filter(isLive), ...trips] : found
      }
      if (needsMore()) {
        const originWalks = walkableStops(originPlace, stops)
        const destinationWalks = walkableStops(destinationPlace, stops)
        const nearOrigin = stops.filter((stop) => originWalks.has(stop.id))
        const nearDestination = stops.filter((stop) => destinationWalks.has(stop.id))
        const directMeters = distanceMeters(
          origin.lat,
          origin.lon,
          destination.lat,
          destination.lon,
        )
        addTrips(
          matchNearbyBmtcJourneys(
            await loadPatterns(commonBmtcRouteIds(nearOrigin, nearDestination)),
            originWalks,
            destinationWalks,
            directMeters,
            routeMap,
            liveRouteIds,
          ).map((option) => [option]),
        )
        if (needsMore()) {
          const eitherEndRouteIds = new Set(
            [...nearOrigin, ...nearDestination].flatMap((stop) => stop.routes),
          )
          addTrips(
            matchOneChangeBmtcJourneys(
              await loadPatterns(eitherEndRouteIds),
              originWalks,
              destinationWalks,
              directMeters,
              routeMap,
              stopMap,
              liveRouteIds,
            ),
          )
        }
      }
      if (!isModeResponseCurrent('bmtc', epoch, activeModeRef.current, modeEpochRef.current)) return
      setPatternShards((current) => ({ ...current, ...shards }))
      setJourneyResults(trips)
      setSelectedJourneyKey(trips[0] ? trips[0].map(({ pattern }) => pattern.id).join('+') : '')
      if (trips.length > 0 && !shapeMap && !shapeError) {
        void loadRouteShapes({
          city,
          cityEpoch: cityEpochRef.current,
          getCurrentEpoch: () => cityEpochRef.current,
        }).then(
          (data) => setShapeMap(data),
          () => undefined,
        )
      }
      if (!trips.length) {
        setJourneyError(NO_JOURNEY_MESSAGE)
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      if (!isModeResponseCurrent('bmtc', epoch, activeModeRef.current, modeEpochRef.current)) return
      setJourneyError(error instanceof Error ? error.message : 'Journey options are unavailable')
    } finally {
      if (bmtcAsyncAbortRef.current === controller) {
        bmtcAsyncAbortRef.current = undefined
        setJourneyLoading(false)
      }
    }
  }, [
    busStops,
    destinationStopId,
    liveBusCounts,
    originStopId,
    patternShards,
    placeByStopId,
    routeMap,
    stopMap,
    stops,
  ])

  // Lazily load Metro network, schedules, shapes & fares when Unified Journey Planner opens in a Metro city.
  useEffect(() => {
    if (!ujpOpen || !hasMetro) return
    if (metroNetwork && metroSchedules && metroFareCatalog) return
    const controller = new AbortController()
    const requestCityEpoch = cityEpochRef.current
    const citySignal = getCityAbortSignal()
    const onCityAbort = () => controller.abort()
    citySignal.addEventListener('abort', onCityAbort, { once: true })
    const opts = {
      city,
      cityEpoch: requestCityEpoch,
      getCurrentEpoch: () => cityEpochRef.current,
    }
    setUjpMetroLoading(true)
    void Promise.all([
      metroNetwork ? Promise.resolve(metroNetwork) : loadMetroNetwork(controller.signal, opts),
      Object.keys(metroShapes).length > 0
        ? Promise.resolve(metroShapes)
        : loadMetroShapes(controller.signal, opts).catch(() => ({})),
      metroSchedules
        ? Promise.resolve(metroSchedules)
        : loadMetroSchedules(controller.signal, opts).catch(() => undefined),
      metroFareCatalog
        ? Promise.resolve(metroFareCatalog)
        : loadMetroFareCatalog(controller.signal, opts).catch(() => undefined),
      metroGtfsFares
        ? Promise.resolve(metroGtfsFares)
        : loadMetroGtfsFares(controller.signal, opts).catch(() => undefined),
    ])
      .then(([net, shapes, sched, catalog, gtfs]) => {
        if (controller.signal.aborted || cityEpochRef.current !== requestCityEpoch) return
        if (!metroNetwork && net) setMetroNetwork(net)
        if (Object.keys(metroShapes).length === 0 && shapes) setMetroShapes(shapes)
        if (!metroSchedules && sched) setMetroSchedules(sched)
        if (!metroFareCatalog && catalog) setMetroFareCatalog(catalog)
        if (!metroGtfsFares && gtfs) setMetroGtfsFares(gtfs)
      })
      .catch(() => undefined)
      .finally(() => {
        citySignal.removeEventListener('abort', onCityAbort)
        if (!controller.signal.aborted && cityEpochRef.current === requestCityEpoch) {
          setUjpMetroLoading(false)
        }
      })
    return () => {
      citySignal.removeEventListener('abort', onCityAbort)
      controller.abort()
    }
  }, [
    city,
    getCityAbortSignal,
    hasMetro,
    metroFareCatalog,
    metroGtfsFares,
    metroNetwork,
    metroSchedules,
    metroShapes,
    ujpOpen,
  ])

  // Lightweight searchable graph (stops + stations only; cached by city & dataset version).
  const ujpSearchGraph = useMemo(() => {
    if (!ujpOpen || (!busRoutes && !metroNetwork)) return undefined
    const input = buildCityJourneyNetworkInput({
      city,
      busRoutes,
      busStops,
      busManifest,
      metroNetwork: hasMetro ? metroNetwork : undefined,
      metroShapes: hasMetro ? metroShapes : undefined,
      metroSchedules: hasMetro ? metroSchedules : undefined,
      metroFareCatalog: hasMetro ? metroFareCatalog : undefined,
      metroGtfsFares: hasMetro ? metroGtfsFares : undefined,
      skipWalkEdges: true,
    })
    const graph = journeyGraphCache.getOrBuild(input)
    ujpSearchGraphRef.current = graph
    return graph
  }, [
    busManifest,
    busRoutes,
    busStops,
    city,
    hasMetro,
    metroFareCatalog,
    metroGtfsFares,
    metroNetwork,
    metroSchedules,
    metroShapes,
    ujpOpen,
  ])

  const runMultiCityJourneyPlan = useCallback(
    async (override?: {
      waypoints?: JourneyWaypointInput[]
      allowedModes?: TransitMode[]
      departureTimeSec?: number | null
    }) => {
      const origin = ujpOrigin
      const destination = ujpDestination
      const waypoints = override?.waypoints ?? ujpWaypoints
      const allowedModes = override?.allowedModes ?? ujpAllowedModes
      const depTimeSec =
        override && 'departureTimeSec' in override
          ? (override.departureTimeSec ?? undefined)
          : (ujpDepartureTimeSec ?? undefined)
      if (!origin || !destination) return

      ujpAbortRef.current?.abort()
      const controller = new AbortController()
      ujpAbortRef.current = controller
      const requestCityEpoch = cityEpochRef.current
      const citySignal = getCityAbortSignal()
      const onCityAbort = () => controller.abort()
      citySignal.addEventListener('abort', onCityAbort, { once: true })

      setUjpSearching(true)
      setUjpLoadingText('Loading transit network…')
      try {
        const shards: Record<number, Pattern[]> = { ...patternShards }
        let loadedShapes = shapeMap

        if (cityPatternsBase && busRoutes && busStops) {
          const allBuckets = new Set(busRoutes.routes.map((r) => r.patternBucket))
          const isSmallNetwork = busRoutes.routes.length <= 250
          const bucketsToLoad = new Set<number>()

          if (isSmallNetwork) {
            for (const b of allBuckets) {
              if (!shards[b]) bucketsToLoad.add(b)
            }
          } else {
            // Large networks (e.g. Bengaluru): load buckets serving selected stops + walkable neighbors first.
            const targetStops: Stop[] = []
            const collectNearbyFor = (wp: JourneyWaypointInput) => {
              const rawStop = wp.nodeId ? stopMap.get(wp.nodeId) : undefined
              if (rawStop) targetStops.push(rawStop)
              const baseNode = wp.nodeKey ? ujpSearchGraphRef.current?.nodesByKey.get(wp.nodeKey) : undefined
              if (baseNode) {
                const place = placeByStopId.get(baseNode.id)
                if (place) targetStops.push(...place.members)
                for (const s of stops) {
                  if (distanceMeters(baseNode.lat, baseNode.lon, s.lat, s.lon) <= 700) {
                    targetStops.push(s)
                  }
                }
              }
            }
            for (const wp of [origin, ...waypoints, destination]) collectNearbyFor(wp)
            for (const s of targetStops) {
              for (const rid of s.routes) {
                const b = routeMap.get(rid)?.patternBucket
                if (b !== undefined && !shards[b]) bucketsToLoad.add(b)
              }
            }
          }

          if (bucketsToLoad.size > 0) {
            setUjpLoadingText(`Loading ${bucketsToLoad.size} route shards…`)
            const bucketList = [...bucketsToLoad]
            await Promise.all(
              bucketList.map(async (bucket) => {
                shards[bucket] = await loadBusPatternBucket(bucket, controller.signal, {
                  city,
                  provider: busStaticProvider,
                  cityEpoch: requestCityEpoch,
                  getCurrentEpoch: () => cityEpochRef.current,
                })
              }),
            )
            if (controller.signal.aborted || cityEpochRef.current !== requestCityEpoch) return
            setPatternShards((curr) => ({ ...curr, ...shards }))
          }

          if (!loadedShapes && !shapeError) {
            loadedShapes = await loadRouteShapes({
              city,
              cityEpoch: requestCityEpoch,
              getCurrentEpoch: () => cityEpochRef.current,
            }).catch(() => undefined)
            if (loadedShapes && !controller.signal.aborted && cityEpochRef.current === requestCityEpoch) {
              setShapeMap(loadedShapes)
            }
          }
        }

        if (controller.signal.aborted || cityEpochRef.current !== requestCityEpoch) return
        setUjpLoadingText('Computing routes & transfers…')

        const buildAndRun = (currentShards: Record<number, Pattern[]>) => {
          const input = buildCityJourneyNetworkInput({
            city,
            busRoutes,
            busStops,
            busPatternShards: currentShards,
            busShapes: loadedShapes,
            busManifest,
            liveBusVehicles: canTrackLiveBus ? vehicles : undefined,
            metroNetwork: hasMetro ? metroNetwork : undefined,
            metroShapes: hasMetro ? metroShapes : undefined,
            metroSchedules: hasMetro ? metroSchedules : undefined,
            metroFareCatalog: hasMetro ? metroFareCatalog : undefined,
            metroGtfsFares: hasMetro ? metroGtfsFares : undefined,
          })
          const fullGraph = journeyGraphCache.getOrBuild(input)
          return planMultiCityJourney(fullGraph, {
            origin,
            destination,
            waypoints,
            allowedModes,
            departureTimeSec: depTimeSec,
            signal: controller.signal,
            requestEpoch: requestCityEpoch,
            getCurrentEpoch: () => cityEpochRef.current,
          })
        }

        let result = buildAndRun(shards)

        // Progressive fallback on large networks: if no route found yet and shards remain, load all shards once.
        if (
          result.status === 'no_route' &&
          cityPatternsBase &&
          busRoutes &&
          allowedModes.includes('bus')
        ) {
          const missing = [...new Set(busRoutes.routes.map((r) => r.patternBucket))].filter(
            (b) => !shards[b],
          )
          if (missing.length > 0 && missing.length <= 32) {
            setUjpLoadingText(`Searching full ${city.name} network…`)
            await Promise.all(
              missing.map(async (bucket) => {
                shards[bucket] = await loadBusPatternBucket(bucket, controller.signal, {
                  city,
                  provider: busStaticProvider,
                  cityEpoch: requestCityEpoch,
                  getCurrentEpoch: () => cityEpochRef.current,
                })
              }),
            )
            if (controller.signal.aborted || cityEpochRef.current !== requestCityEpoch) return
            setPatternShards((curr) => ({ ...curr, ...shards }))
            result = buildAndRun(shards)
          }
        }

        if (controller.signal.aborted || cityEpochRef.current !== requestCityEpoch) return
        if (result.status === 'aborted') return

        setUjpResult(result)
        setUjpSelectedJourney(result.options[0])
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return
        if (cityEpochRef.current !== requestCityEpoch) return
        setUjpResult({
          status: 'no_route',
          cityId: city.id,
          datasetVersion: 'error',
          message: err instanceof Error ? err.message : 'Unable to calculate journeys right now.',
          options: [],
          waypointResolutions: [],
          limitations: [],
          computedAtMs: Date.now(),
        })
      } finally {
        citySignal.removeEventListener('abort', onCityAbort)
        if (ujpAbortRef.current === controller) {
          ujpAbortRef.current = undefined
          setUjpSearching(false)
          setUjpLoadingText('')
        }
      }
    },
    [
      busManifest,
      busRoutes,
      busStaticProvider,
      busStops,
      canTrackLiveBus,
      city,
      cityPatternsBase,
      getCityAbortSignal,
      hasMetro,
      metroFareCatalog,
      metroGtfsFares,
      metroNetwork,
      metroSchedules,
      metroShapes,
      patternShards,
      placeByStopId,
      routeMap,
      shapeError,
      shapeMap,
      stopMap,
      stops,
      ujpAllowedModes,
      ujpDepartureTimeSec,
      ujpDestination,
      ujpOrigin,
      ujpWaypoints,
      vehicles,
    ],
  )

  const openStop = useCallback((stop: Stop) => {
    setSelectedStopId(stop.id)
    setShowAllStopRoutes(false)
    setSelectedRouteId('')
    setSelectedPatternId('')
    setSelectedVehicleId('')
    setFollowVehicleId('')
    setQuery('')
    setShowResults(false)
  }, [])

  const handleStopId = useCallback(
    (stopId: string) => {
      const stop = placeByStopId.get(stopId)
      if (stop) openStop(stop)
    },
    [openStop, placeByStopId],
  )

  const handleVehicleId = useCallback(
    (vehicleKeyOrId: string) => {
      const vehicle = mapVehicles.find(
        (candidate) => getVehicleKey(candidate) === vehicleKeyOrId,
      )
      const resolvedKey = vehicle ? getVehicleKey(vehicle) : vehicleKeyOrId
      setSelectedVehicleId(resolvedKey)
      setSelectedRouteId(vehicle?.routeId ?? '')
      setSelectedPatternId('')
      setSelectedStopId('')
      setFollowVehicleId('')
      setPickTarget('')
      setRideVehicleId((current) => (current && hasBus3DRide ? resolvedKey : ''))
    },
    [hasBus3DRide, mapVehicles],
  )

  const startRide = () => {
    if (!selectedVehicle || !hasBus3DRide) return
    const key = getVehicleKey(selectedVehicle)
    setRideVehicleId(key)
    setRideCamera('chase')
    setRideLightingOverride(undefined)
    setRideControlsVisible(true)
    setFollowVehicleId(key)
    if (playbackRate !== 0 && ![1, 2, 4].includes(playbackRate)) setPlaybackRate(ridePlaybackSpeed)
  }

  const exitRide = () => {
    setRideVehicleId('')
    setFollowVehicleId('')
    setPlaybackRate(0)
  }

  const toggleRidePlayback = () => {
    if (playbackRate > 0) {
      setPlaybackRate(0)
      return
    }
    if (mapTime === null) {
      setMapTime(historyRange.end ?? clock)
      return
    }
    const end = historyRange.end
    if (end !== undefined && end - mapTime < 2_000 && historyRange.start !== undefined) {
      setMapTime(end - Math.min(120_000, Math.max(0, end - historyRange.start)))
    }
    if (historyRange.start !== undefined && end !== undefined && end > historyRange.start) {
      setPlaybackRate(ridePlaybackSpeed)
      return
    }
  }

  const chooseRidePlaybackSpeed = (speed: 1 | 2 | 4) => {
    setRidePlaybackSpeed(speed)
    if (playbackRate > 0) setPlaybackRate(speed)
  }

  const handleLocate = useCallback(
    (point: { lat: number; lon: number } | undefined, errorMessage?: string) => {
      setLocation(point)
      setLocationError(point ? '' : (errorMessage ?? ''))
      setLocating(false)
      if (point && pendingOriginFromGpsRef.current) {
        pendingOriginFromGpsRef.current = false
        const nearest = findNearestStopPlace(stopPlaces, point.lat, point.lon)
        if (nearest) {
          setOriginQuery(nearest.stop.name)
          setOriginStopId(nearest.stop.id)
          setJourneyResults([])
          setSelectedJourneyKey('')
          setJourneyError('')
          setUjpOrigin({
            id: 'origin',
            nodeId: nearest.stop.id,
            label: nearest.stop.name,
            coordinates: { lat: nearest.stop.lat, lon: nearest.stop.lon },
          })
          setUjpResult(undefined)
          setUjpSelectedJourney(undefined)
        }
      }
    },
    [stopPlaces],
  )
  const handlePickMapLocation = useCallback(
    (coords: { lat: number; lon: number }) => {
      const target = pickTarget
      if (!target) return
      const nearest = findNearestStopPlace(stopPlaces, coords.lat, coords.lon)
      if (!nearest) return
      if (target === 'origin') {
        setOriginQuery(nearest.stop.name)
        setOriginStopId(nearest.stop.id)
        setUjpOrigin({
          id: 'origin',
          nodeId: nearest.stop.id,
          label: nearest.stop.name,
          coordinates: { lat: nearest.stop.lat, lon: nearest.stop.lon },
        })
      } else {
        setDestinationQuery(nearest.stop.name)
        setDestinationStopId(nearest.stop.id)
        setUjpDestination({
          id: 'destination',
          nodeId: nearest.stop.id,
          label: nearest.stop.name,
          coordinates: { lat: nearest.stop.lat, lon: nearest.stop.lon },
        })
      }
      setJourneyResults([])
      setSelectedJourneyKey('')
      setJourneyError('')
      setUjpResult(undefined)
      setUjpSelectedJourney(undefined)
      setPickTarget('')
    },
    [pickTarget, stopPlaces],
  )

  const handleMapBoundsChange = useCallback((bounds: MapBounds) => {
    setMapBounds((previous) =>
      previous &&
      previous.south === bounds.south &&
      previous.north === bounds.north &&
      previous.west === bounds.west &&
      previous.east === bounds.east
        ? previous
        : bounds,
    )
  }, [])

  const locate = () => {
    setLocationError('')
    setLocating(true)
    setLocateRequest((value) => value + 1)
  }

  const nearbyVehicles = selectedStop
    ? vehicles
        .filter((vehicle) => selectedStop.routes.includes(vehicle.routeId))
        .map((vehicle) => ({
          vehicle,
          distance: distanceMeters(selectedStop.lat, selectedStop.lon, vehicle.lat, vehicle.lon),
        }))
        .filter((item) => item.distance <= 1500)
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 6)
    : []
  const routeVehicles = selectedRoute
    ? vehicles.filter((vehicle) => vehicle.routeId === selectedRoute.id)
    : []
  const locationStops = location
    ? stopPlaces
        .map((stop) => ({
          stop,
          distance: distanceMeters(location.lat, location.lon, stop.lat, stop.lon),
        }))
        .filter((item) => item.distance <= 2500)
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 6)
    : []
  const locationVehicles = location
    ? vehicles
        .map((vehicle) => ({
          vehicle,
          distance: distanceMeters(location.lat, location.lon, vehicle.lat, vehicle.lon),
        }))
        .filter((item) => item.distance <= 2500)
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 5)
    : []
  const secondsOld = feedTimestamp ? Math.max(0, clock / 1000 - feedTimestamp) : undefined

  if (networkError) {
    return (
      <main className="boot-error">
        <div className="brand-mark">
          <Radio size={22} />
        </div>
        <h1>Couldn’t open the {city.name} bus network</h1>
        <p>{networkError}</p>
        <p>
          {canTrackLiveBus ? (
            <>
              Build the static data with <code>npm run data:import</code> and reload.
            </>
          ) : (
            <>Check that the static dataset is present and reload.</>
          )}
        </p>
      </main>
    )
  }

  const routeCount = busRoutes?.counts.routes.toLocaleString() ?? '…'
  const placeCount = busRoutes?.counts.places.toLocaleString() ?? '…'

  const isAnyRiding = Boolean(
    (hasBus3DRide && rideVehicleId) ||
      (transportMode === 'metro' && (metroRideActive || metroFleetRideActive)),
  )
  const fleetRideTracking: MetroTrackingState | undefined =
    transportMode === 'metro' && metroFleetRideActive && selectedMetroTrain
      ? {
          mode: 'metro',
          journeyId: selectedMetroTrain.id,
          tripId: selectedMetroTrain.tripId,
          originStationId:
            selectedMetroTrain.previousStationId ?? selectedMetroTrain.currentStationId ?? '',
          destinationStationId: selectedMetroTrain.nextStationId ?? '',
          position: {
            lat: selectedMetroTrain.lat,
            lon: selectedMetroTrain.lon,
            bearing: selectedMetroTrain.bearing,
            speedKmh: selectedMetroTrain.speedKmh,
          },
          currentStopId: selectedMetroTrain.currentStationId,
          currentStationId: selectedMetroTrain.currentStationId,
          previousStationId: selectedMetroTrain.previousStationId,
          nextStopId: selectedMetroTrain.nextStationId,
          nextStationId: selectedMetroTrain.nextStationId,
          nextStopDistanceMeters: selectedMetroTrain.nextStopDistanceMeters,
          completedStationIds: [],
          remainingStationIds: [],
          progressPercentage: selectedMetroTrain.progressPercentage,
          estimatedSpeedKmh: selectedMetroTrain.speedKmh,
          trackingSource: selectedMetroTrain.trackingSource,
          status: selectedMetroTrain.status,
          activeLegIndex: 0,
          activeLineId: selectedMetroTrain.lineId,
          activeLegDistanceMeters: 0,
          isTransferring: false,
          journeyTimeSec: metroFleetSnapshot?.serviceTimeSec ?? selectedMetroTrain.tripStartSec,
          journeyStartSec: selectedMetroTrain.tripStartSec,
          journeyEndSec: selectedMetroTrain.tripEndSec,
          geometrySource: 'shape',
          statusMessage: selectedMetroTrain.sourceLabel,
          updatedAtMs: selectedMetroTrain.observedAtMs,
        }
      : undefined
  const effectiveRideLighting: RideLightingMode =
    rideLightingOverride ?? (resolvedTheme === 'dark' ? 'night' : 'day')
  const cycleRideLighting = () => {
    setRideLightingOverride((current) => {
      const active = current ?? (resolvedTheme === 'dark' ? 'night' : 'day')
      return active === 'day' ? 'sunset' : active === 'sunset' ? 'night' : 'day'
    })
  }
  const shareRide = async () => {
    const title =
      transportMode === 'metro' && metroSelectedJourney
        ? `Namma Metro 3D Ride: ${metroStationsById.get(metroSelectedJourney.originStationId)?.name ?? metroSelectedJourney.originStationId} → ${metroStationsById.get(metroSelectedJourney.destinationStationId)?.name ?? metroSelectedJourney.destinationStationId}`
        : `BMTC 3D Ride: ${rideRoute?.number ?? 'Bus'}`
    const url = window.location.href
    try {
      if (navigator.share) {
        await navigator.share({ title, url })
        return true
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url)
        return true
      }
    } catch {
      // Ignore user-cancelled share sheet or blocked clipboard
    }
    return false
  }

  const rideChristmasControls = (
    <EventControls
      events={eventStudio.events}
      activeEventId={eventStudio.activeEventId}
      onToggleEvent={eventStudio.toggleEvent}
      sound={eventStudio.sound}
      variant="ghost"
      buttonClassName="ride-top-btn"
    />
  )

  return (
    <main
      className={`app-shell${isAnyRiding ? ' is-riding' : ''}${eventStudio.activeClassName ? ` ${eventStudio.activeClassName}` : ''}`}
      style={eventStudio.activeThemeStyle}
    >
      <a href="#transit-sidebar" className="skip-link">
        Skip to transit controls
      </a>
      <AppErrorBoundary variant="map">
        <Suspense fallback={<div className="map-canvas" />}>
          <MapCanvas
          city={city}
          mode={transportMode}
          routes={routes}
          stops={stopPlaces}
          vehicles={vehiclesForMap}
          timetableEstimator={mapTimetableEstimator}
          line={activeMapLine}
          highlightRouteId={selectedRouteId}
          focusedStop={selectedStop}
          activeRouteStops={activeRouteStops}
          pickTarget={transportMode === 'bmtc' ? pickTarget : ''}
          onPickLocation={handlePickMapLocation}
          onCancelPick={() => setPickTarget('')}
          followingLabel={
            selectedVehicle ? (routeMap.get(selectedVehicle.routeId)?.number ?? selectedVehicle.id) : undefined
          }
          onExitFollow={() => setFollowVehicleId('')}
          selectedVehicleId={selectedVehicleId}
          onStop={handleStopId}
          onVehicle={handleVehicleId}
          onBoundsChange={handleMapBoundsChange}
          metro={
            transportMode === 'metro' && metroNetwork
              ? {
                  lines: displayMetroLines,
                  stations: metroNetwork.stations,
                  segments: metroNetwork.segments,
                  shapes: metroShapes,
                  activeFilters: metroFilters,
                  selectedLineId: selectedMetroLineId,
                  selectedStationId: selectedMetroStationId,
                  selectedJourney: metroSelectedJourney,
                  followActive: metroFollowActive,
                  ride:
                    metroRideActive || metroFleetRideActive
                      ? {
                          camera: metroRideCamera,
                          windowSide: rideWindowSide,
                          lighting: effectiveRideLighting,
                        }
                      : undefined,
                  trackingSnapshot: metroTrackingSnapshot,
                  estimatorTracks: metroEstimator?.tracks,
                  networkTracks: metroNetworkTracks,
                  fleetRideActive: metroFleetRideActive,
                  fleetEvaluatedAtMs: metroFleetSnapshot?.evaluatedAtMs,
                  fleetStatus: metroFleetSnapshot?.status,
                  fleetEvaluator:
                    metroFleetProviderRef.current?.id === 'metro-gtfs-schedule'
                      ? metroFleetEvaluator
                      : undefined,
                  cameraResetCount: metroCameraResetCount,
                  getLiveTracking: getMetroLiveTracking,
                  onTrackingTelemetry: handleMetroTelemetrySync,
                  onFleetTrainTelemetry: handleMetroFleetTelemetry,
                  onRideWebGLUnavailable: handleMetroWebGLFallback,
                  onSelectLine: openMetroLine,
                  onSelectStation: openMetroStation,
                  fleetTrains: metroFleetSnapshot?.trains,
                  selectedTrainId: selectedMetroTrainId,
                  followTrainId: followMetroTrainId,
                  onSelectTrain: handleSelectMetroTrain,
                }
              : undefined
          }
          locateRequest={locateRequest}
          location={location}
          onLocate={handleLocate}
          onRequestLocate={locate}
          sidebarCollapsed={sidebarCollapsed}
          mapTheme={resolvedTheme}
          followVehicleId={followVehicleId}
          ride={
            hasBus3DRide && rideVehicleId
              ? {
                  vehicleId: rideVehicleId,
                  camera: rideCamera,
                  windowSide: rideWindowSide,
                  lighting: effectiveRideLighting,
                }
              : undefined
          }
          mapTimestamp={mapTime}
          onBusTelemetry={handleBusTelemetry}
          busStops={stopMap}
          multiCityJourney={ujpOpen ? ujpSelectedJourney : undefined}
          multiCityJourneyFocusCount={ujpFocusCount}
          christmasMode={christmasMode}
          activeEvent={eventStudio.activeMapEvent}
          selectedPlace={selectedPlace}
          onClearSelectedPlace={() => setSelectedPlace(undefined)}
        />
      </Suspense>
      </AppErrorBoundary>

      <aside
        id="transit-sidebar"
        aria-label={`${city.name} transit explorer`}
        className={`explorer ${sidebarCollapsed ? 'is-collapsed' : ''}`}
      >
        <header className="brand-row">
          <button
            className="brand"
            onClick={transportMode === 'metro' ? clearMetroSelection : clearSelection}
            aria-label="NammaRadar home"
          >
            <span className="brand-mark">
              <Radio size={20} strokeWidth={2.25} />
            </span>
            <span className="brand-name">
              Namma<span>Radar</span>
            </span>
          </button>
          <CitySwitcher />
          <button
            className="sidebar-toggle"
            onClick={() => setSidebarCollapsed((collapsed) => !collapsed)}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </button>
        </header>

        {isFallbackCity && invalidRequestedCity && (
          <div className="city-fallback-banner" role="status">
            <span>
              City “{invalidRequestedCity}” isn’t available yet. Showing {city.name} instead.
            </span>
            <button
              type="button"
              className="location-feedback-close"
              onClick={dismissFallbackNotice}
              aria-label="Dismiss city notice"
            >
              <X size={14} />
            </button>
          </div>
        )}

        <div className="mode-switcher">
          <ToggleGroup
            type="single"
            value={ujpOpen ? '' : transportMode}
            onValueChange={(value) => {
              if (isTransportMode(value)) {
                setUjpOpen(false)
                if (value !== transportMode) {
                  if (value === 'metro' && !hasMetro) return
                  switchTransportMode(value)
                }
              }
            }}
            aria-label="Transport mode"
            className={`mode-switcher-group${hasMetro ? '' : ' is-single'}`}
          >
            <ToggleGroupItem value="bmtc" className="mode-switcher-item">
              <BusFront size={15} />
              <span>{city.id === 'bengaluru' ? 'BMTC Bus' : 'City Bus'}</span>
            </ToggleGroupItem>
            {hasMetro && (
              <ToggleGroupItem value="metro" className="mode-switcher-item">
                <TrainFront size={15} />
                <span>Namma Metro</span>
              </ToggleGroupItem>
            )}
          </ToggleGroup>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="events-studio-trigger"
            onClick={() => setEventsAdminOpen(true)}
            aria-label="Events Studio Admin"
            title="Open Events Studio Admin Dashboard"
          >
            <SlidersHorizontal size={16} />
          </Button>
        </div>

        {busStaticReady && (
          <div className="ujp-launch-bar">
            <button
              type="button"
              className={`ujp-launch-btn${ujpOpen ? ' is-active' : ''}`}
              aria-pressed={ujpOpen}
              onClick={() => setUjpOpen((open) => !open)}
            >
              <RouteIcon size={14} aria-hidden="true" />
              <span>
                {ujpOpen
                  ? `Back to ${transportMode === 'metro' ? 'Metro' : city.id === 'bengaluru' ? 'BMTC' : 'City Bus'}`
                  : hasMetro
                    ? 'Plan multi-stop / multimodal journey'
                    : 'Plan multi-stop journey'}
              </span>
            </button>
          </div>
        )}

        {eventStudio.lastGreeting && (
          <Suspense fallback={null}>
            <EventGreeting
              eventId={eventStudio.lastGreeting.eventId}
              active={Boolean(eventStudio.activeGreeting)}
              title={eventStudio.lastGreeting.title}
              subtitle={eventStudio.lastGreeting.subtitle}
              icon={eventStudio.lastGreeting.icon}
              badgeLabel={eventStudio.lastGreeting.badgeLabel}
              ctaLabel={eventStudio.lastGreeting.ctaLabel}
              ctaUrl={eventStudio.lastGreeting.ctaUrl}
              storageKey={eventStudio.lastGreeting.storageKey}
              dismissAriaLabel={eventStudio.lastGreeting.dismissAriaLabel}
              onDismiss={() => {
                const selector = getEventButtonSelector(eventStudio.lastGreeting?.eventId)
                themeControlsRef.current?.querySelector<HTMLButtonElement>(selector)?.focus()
              }}
            />
          </Suspense>
        )}

        {ujpOpen ? (
          <div className="sidebar-scroll ujp-sidebar-wrap">
            <AppErrorBoundary variant="panel" title="Journey planner unavailable">
              <Suspense
                fallback={
                  <div className="journey-loading-state" role="status" aria-live="polite">
                    Loading journey planner…
                  </div>
                }
              >
                <UnifiedJourneyPlanner
              city={city}
              graph={ujpSearchGraph}
              graphLoading={ujpMetroLoading || !busRoutes || !busStops}
              loadingStatusText={ujpLoadingText}
              origin={ujpOrigin}
              destination={ujpDestination}
              waypoints={ujpWaypoints}
              allowedModes={ujpAllowedModes}
              departureTimeSec={ujpDepartureTimeSec}
              searchResult={ujpResult}
              searching={ujpSearching}
              selectedJourneyId={ujpSelectedJourney?.id ?? ''}
              followActive={ujpFollowActive}
              hasUserLocation={Boolean(location)}
              pickTarget={pickTarget}
              onOriginChange={(wp) => {
                setUjpOrigin(wp)
                setUjpResult(undefined)
                setUjpSelectedJourney(undefined)
              }}
              onDestinationChange={(wp) => {
                setUjpDestination(wp)
                setUjpResult(undefined)
                setUjpSelectedJourney(undefined)
              }}
              onWaypointsChange={(nextWaypoints) => {
                setUjpWaypoints(nextWaypoints)
                if (ujpResult?.status === 'ok') {
                  const allFilled =
                    Boolean(ujpOrigin) &&
                    Boolean(ujpDestination) &&
                    nextWaypoints.every((wp) => Boolean(wp.nodeKey || wp.coordinates || wp.isUnmapped))
                  if (allFilled) {
                    void runMultiCityJourneyPlan({ waypoints: nextWaypoints })
                  } else {
                    setUjpResult(undefined)
                    setUjpSelectedJourney(undefined)
                  }
                }
              }}
              onSwap={() => {
                setUjpOrigin(ujpDestination)
                setUjpDestination(ujpOrigin)
                setUjpResult(undefined)
                setUjpSelectedJourney(undefined)
              }}
              onAllowedModesChange={(modes) => {
                setUjpAllowedModes(modes)
                if (ujpResult?.status === 'ok') {
                  void runMultiCityJourneyPlan({ allowedModes: modes })
                }
              }}
              onDepartureTimeSecChange={(timeSec) => {
                setUjpDepartureTimeSec(timeSec)
                if (ujpResult?.status === 'ok') {
                  void runMultiCityJourneyPlan({ departureTimeSec: timeSec })
                }
              }}
              onPlanJourney={() => void runMultiCityJourneyPlan()}
              onSelectJourney={(journey) => setUjpSelectedJourney(journey)}
              onToggleFollow={() => {
                setUjpFollowActive((prev) => {
                  const next = !prev
                  if (next) setUjpFocusCount((c) => c + 1)
                  return next
                })
              }}
              onUseMyLocation={() => {
                if (location) {
                  const nearest = findNearestStopPlace(stopPlaces, location.lat, location.lon)
                  if (nearest) {
                    setUjpOrigin({
                      id: 'origin',
                      nodeId: nearest.stop.id,
                      label: nearest.stop.name,
                      coordinates: { lat: nearest.stop.lat, lon: nearest.stop.lon },
                    })
                    setUjpResult(undefined)
                    setUjpSelectedJourney(undefined)
                  }
                  return
                }
                pendingOriginFromGpsRef.current = true
                locate()
              }}
              onPickOnMap={(target) => setPickTarget(target)}
              onInspectNode={(node) => {
                if (node.kind === 'station' && hasMetro) {
                  setUjpOpen(false)
                  if (transportMode !== 'metro') switchTransportMode('metro')
                  openMetroStation(node.id)
                } else if (node.isConnected) {
                  setUjpOpen(false)
                  handleStopId(node.id)
                }
              }}
            />
              </Suspense>
            </AppErrorBoundary>
          </div>
        ) : transportMode === 'metro' ? (
          <AppErrorBoundary variant="panel" title="Metro panel unavailable">
            <Suspense
              fallback={
                <div className="journey-loading-state" role="status" aria-live="polite">
                  Loading Metro explorer…
                </div>
              }
            >
              <MetroSidebar
            locationError={locationError}
            onDismissLocationError={() => setLocationError('')}
            network={metroNetwork}
            schedules={metroSchedules}
            schedulesLoading={metroSchedulesLoading}
            schedulesError={metroSchedulesError}
            fareCatalog={metroFareCatalog}
            gtfsFares={metroGtfsFares}
            fareMetadata={metroFareMetadata}
            faresLoading={metroFaresLoading}
            faresError={metroFaresError}
            displayLines={displayMetroLines}
            loading={metroLoading}
            error={metroError}
            query={metroQuery}
            searchTab={metroSearchTab}
            showResults={metroShowResults}
            selectedLineId={selectedMetroLineId}
            selectedDirection={selectedMetroDirection}
            selectedStationId={selectedMetroStationId}
            originStationId={metroOriginStationId}
            destinationStationId={metroDestinationStationId}
            selectedJourney={metroSelectedJourney}
            departureTimeSec={metroDepartureTimeSec}
            fareCategory={metroFareCategory}
            passengerCount={metroPassengerCount}
            followActive={metroFollowActive}
            trackingState={metroTrackingSnapshot}
            trackingPaused={metroPlaybackPaused}
            playbackSpeed={metroPlaybackSpeed}
            webglFallbackNotice={metroWebglFallbackNotice}
            activeFilters={metroFilters}
            location={location}
            onQueryChange={setMetroQuery}
            onSearchTabChange={setMetroSearchTab}
            onShowResultsChange={setMetroShowResults}
            onSelectLine={openMetroLine}
            onSelectDirection={setSelectedMetroDirection}
            onSelectStation={openMetroStation}
            onOriginChange={setMetroOriginStationId}
            onDestinationChange={setMetroDestinationStationId}
            onSwapStations={() => {
              setMetroOriginStationId(metroDestinationStationId)
              setMetroDestinationStationId(metroOriginStationId)
            }}
            onSelectJourney={setMetroSelectedJourney}
            onDepartureTimeSecChange={setMetroDepartureTimeSec}
            onFareCategoryChange={setMetroFareCategory}
            onPassengerCountChange={setMetroPassengerCount}
            onToggleFollow={toggleMetroFollow}
            onStartRide3D={startMetroRide3D}
            onTogglePauseFollow={toggleMetroPlaybackPause}
            onPlaybackSpeedChange={changeMetroPlaybackSpeed}
            onSeekTracking={seekMetroTracking}
            onRestartTracking={restartMetroTracking}
            onPlanFromStation={(stationId) => {
              setMetroOriginStationId(stationId)
              if (metroDestinationStationId === stationId) setMetroDestinationStationId('')
              clearMetroSelection()
            }}
            onPlanToStation={(stationId) => {
              setMetroDestinationStationId(stationId)
              if (metroOriginStationId === stationId) setMetroOriginStationId('')
              clearMetroSelection()
            }}
            onClearSelection={clearMetroSelection}
            onResetFilters={() => setMetroFilters(DEFAULT_METRO_FILTERS)}
            onLocate={locate}
            locationBias={placeSearchBias}
            onSelectPlace={(suggestion) => {
              if (suggestion.metroLineId) {
                setSelectedPlace(undefined)
                openMetroLine(suggestion.metroLineId)
                return
              }
              if (suggestion.metroStationId) {
                setSelectedPlace(undefined)
                openMetroStation(suggestion.metroStationId)
                return
              }
              if (suggestion.lat !== undefined && suggestion.lon !== undefined) {
                setSelectedMetroLineId('')
                setSelectedMetroStationId('')
                setSelectedPlace({
                  id: `${suggestion.id}:${Date.now()}`,
                  name: suggestion.primaryText,
                  subtitle: suggestion.secondaryText,
                  lat: suggestion.lat,
                  lon: suggestion.lon,
                  zoom: suggestion.zoom ?? 14.5,
                  kind: suggestion.kind,
                })
              }
            }}
            onClearPlace={() => setSelectedPlace(undefined)}
            onRetryLoad={() => setMetroRetryCount((count) => count + 1)}
            onRetrySchedules={() => setMetroSchedulesRetryCount((count) => count + 1)}
            onRetryFares={() => {
              clearMetroFareCache(cityId)
              setMetroFaresRetryCount((count) => count + 1)
            }}
            fleetSnapshot={metroFleetSnapshot}
            fleetLoading={metroFleetLoading}
            fleetError={metroFleetError}
            fleetStale={metroFleetStale}
            onRetryFleet={() => setMetroFleetRetryCount((count) => count + 1)}
            onSelectFirstTrain={() => {
              const first = metroFleetSnapshot?.trains[0]
              if (first) handleSelectMetroTrain(first.id)
            }}
          />
            </Suspense>
          </AppErrorBoundary>
        ) : (
          <>
            <PlaceSearchBox
              inputRef={bmtcSearchInputRef}
              value={query}
              onChange={setQuery}
              onSelect={(suggestion) => {
                if (suggestion.routeId) {
                  const route = routeMap.get(suggestion.routeId)
                  if (route) {
                    setSelectedPlace(undefined)
                    openRoute(route)
                    return
                  }
                }
                if (suggestion.stopId) {
                  const stop = stopPlaces.find((s) => s.id === suggestion.stopId)
                  if (stop) {
                    setSelectedPlace(undefined)
                    openStop(stop)
                    return
                  }
                }
                if (suggestion.metroLineId) {
                  setSelectedPlace(undefined)
                  switchTransportMode('metro')
                  openMetroLine(suggestion.metroLineId)
                  return
                }
                if (suggestion.metroStationId) {
                  setSelectedPlace(undefined)
                  switchTransportMode('metro')
                  openMetroStation(suggestion.metroStationId)
                  return
                }
                if (suggestion.lat !== undefined && suggestion.lon !== undefined) {
                  setSelectedRouteId('')
                  setSelectedPatternId('')
                  setSelectedStopId('')
                  setSelectedVehicleId('')
                  setSelectedPlace({
                    id: `${suggestion.id}:${Date.now()}`,
                    name: suggestion.primaryText,
                    subtitle: suggestion.secondaryText,
                    lat: suggestion.lat,
                    lon: suggestion.lon,
                    zoom: suggestion.zoom ?? 14.5,
                    kind: suggestion.kind,
                  })
                }
              }}
              onClear={() => setSelectedPlace(undefined)}
              onLocate={locate}
              localSuggestions={bmtcLocalSuggestions}
              locationBias={placeSearchBias}
              placeholder="Search place, area, bus or stop"
              ariaLabel={`Search places, localities, ${busLabel.replace(/ bus$/i, '')} bus routes, or stops`}
              transitTabLabel={busLabel}
            />

            <div className="feed-strip">
              <span
                className={`feed-indicator ${
                  hasTimetableEstimates
                    ? 'estimated'
                    : !canTrackLiveBus
                      ? 'offline'
                      : feedError
                        ? 'offline'
                        : feedTimestamp
                          ? 'on'
                          : 'pending'
                }`}
              />
              <span className="feed-copy">
                <strong>
                  {hasTimetableEstimates
                    ? 'Timetable estimate'
                    : !canTrackLiveBus
                      ? mangaluruTimetableLoading
                        ? 'Loading local timetable…'
                        : 'Static-only preview'
                      : feedError
                        ? 'Live feed unavailable'
                        : feedTimestamp
                          ? `${busLabel} buses on map`
                          : 'Connecting to live feed'}
                </strong>
                <small>
                  {hasTimetableEstimates
                    ? vehicles.length > 0
                      ? `${vehicles.length.toLocaleString()} estimated · not live GPS`
                      : 'No buses scheduled right now · not live GPS'
                    : !canTrackLiveBus
                      ? 'No authorized live GPS feed available'
                      : feedError
                        ? 'Schedule and stops still work'
                        : feedTimestamp
                          ? `${vehicles.length.toLocaleString()} vehicles · ${cityTracking.snapshot?.trackingState ?? 'LIVE'} · ${ago(secondsOld ?? 0)}`
                          : 'Checking current positions'}
                </small>
              </span>
              <ProviderHealthPopover
                open={healthPopoverOpen}
                onOpenChange={setHealthPopoverOpen}
                cityName={city.name}
                trackingState={
                  hasTimetableEstimates
                    ? 'ESTIMATED'
                    : !canTrackLiveBus
                      ? 'UNAVAILABLE'
                      : (cityTracking.snapshot?.trackingState ?? (feedError ? 'STALE' : 'UNAVAILABLE'))
                }
                countsByState={
                  hasTimetableEstimates
                    ? { ...createEmptyTrackingStateCounts(), ESTIMATED: vehicles.length }
                    : (cityTracking.snapshot?.countsByState ?? createEmptyTrackingStateCounts())
                }
                providers={
                  hasTimetableEstimates && busTimetableProvider
                    ? [busTimetableProvider]
                    : cityTracking.providers
                }
                healthList={
                  hasTimetableEstimates && busTimetableProvider
                    ? [
                        {
                          providerId: busTimetableProvider.id,
                          cityId,
                          status: 'ok',
                          connectivity: 'connected',
                          trackingState: 'ESTIMATED',
                          lastSuccessAtMs: clock,
                          recordCount: vehicles.length,
                          countsByState: {
                            ...createEmptyTrackingStateCounts(),
                            ESTIMATED: vehicles.length,
                          },
                        },
                      ]
                    : cityTracking.healthList
                }
                clockMs={clock}
                lastUpdatedAtMs={
                  hasTimetableEstimates ? clock : cityTracking.snapshot?.lastUpdatedAtMs
                }
                droppedDuplicates={cityTracking.snapshot?.droppedDuplicates}
                staleRemovedCount={cityTracking.snapshot?.staleRemovedCount}
                trigger={
                  <button
                    type="button"
                    className={`refresh-button tracking-health-btn${
                      hasTimetableEstimates
                        ? ' is-estimated'
                        : !canTrackLiveBus
                          ? ' is-unavailable'
                          : ''
                    }`}
                    aria-label="View tracking health and freshness metrics"
                    title="Tracking health & freshness"
                  >
                    {hasTimetableEstimates
                      ? 'Estimated'
                      : !canTrackLiveBus
                        ? 'Status'
                        : cityTracking.snapshot?.trackingState ?? 'Health'}
                  </button>
                }
              />
              {canTrackLiveBus && (
                <button
                  className={`refresh-button ${refreshing ? 'spinning' : ''}`}
                  onClick={() => void refresh()}
                  disabled={refreshing}
                  aria-label="Refresh live bus positions"
                  title="Refresh live bus positions"
                >
                  <RefreshCw size={16} />
                </button>
              )}
            </div>

            <div className="panel-scroll">
              {selectedVehicle ? (
                <>
                  <div className="panel-heading">
                    <button className="back-button" onClick={clearSelection}>
                      <ArrowLeft size={17} /> Explore
                    </button>
                    <button
                      className="close-button"
                      onClick={clearSelection}
                      aria-label="Close bus details"
                    >
                      <X size={18} />
                    </button>
                  </div>
                  <BusDetailsPanel
                    vehicle={selectedVehicle}
                    route={routeMap.get(selectedVehicle.routeId)}
                    progress={selectedBusProgress}
                    drawn={liveSelectedPose}
                    clockMs={clock}
                    isFollowing={followVehicleId === getVehicleKey(selectedVehicle)}
                    isLoadingRoute={loadingShapes}
                    canRide3D={hasBus3DRide}
                    operatorName={
                      cityOperators.find((op) => op.id === selectedVehicle.operatorId)?.shortName ??
                      busLabel
                    }
                    cityName={city.name}
                    providerAttribution={selectedVehicle.sourceAttribution}
                    scheduledTrip={selectedScheduledTrip}
                    canOpenStop={(stop) => placeByStopId.has(stop.id)}
                    onToggleFollow={() => {
                      const key = getVehicleKey(selectedVehicle)
                      setFollowVehicleId((current) => (current === key ? '' : key))
                    }}
                    onStartRide={startRide}
                    onOpenRoute={
                      routeMap.get(selectedVehicle.routeId)
                        ? () => openRoute(routeMap.get(selectedVehicle.routeId)!)
                        : undefined
                    }
                    onOpenStop={openStop}
                  />
                </>
              ) : selectedRoute ? (
                <>
                  <div className="panel-heading">
                    <button className="back-button" onClick={clearSelection}>
                      <ArrowLeft size={17} /> Explore
                    </button>
                    <button
                      className="close-button"
                      onClick={clearSelection}
                      aria-label="Close route details"
                    >
                      <X size={18} />
                    </button>
                  </div>
                  <section className="route-detail">
                    <div className="route-title">
                      <RouteBadge route={selectedRoute} />
                      <div>
                        <span className="eyebrow">
                          {selectedRouteOperator
                            ? `${selectedRouteOperator.shortName.toUpperCase().replace(/ BUS$/, '')} BUS ROUTE`
                            : `${city.branding.cityTag} BUS ROUTE`}
                        </span>
                        <h1>{selectedRoute.name || `${city.name} service`}</h1>
                      </div>
                    </div>
                    {!canTrackLiveBus && selectedRouteOperator && (
                      <div className="operator-provenance-row">
                        <span className="city-static-operator-chip">
                          {selectedRouteOperator.shortName} ·{' '}
                          {selectedRouteOperator.dataVerified
                            ? 'Verified operator data'
                            : selectedRouteOperator.type === 'private'
                              ? 'Community-mapped (unverified)'
                              : 'Pending verification'}
                        </span>
                        {busStaticProvider?.license && (
                          <span className="provenance-license-tag">
                            {busStaticProvider.license}
                          </span>
                        )}
                      </div>
                    )}
                    {routePatterns.length > 1 && (
                      <label className="direction-select">
                        <span>Direction and stop pattern</span>
                        <span className="select-control">
                          <select
                            value={selectedPattern?.id ?? ''}
                            onChange={(event) => setSelectedPatternId(event.target.value)}
                          >
                            {routePatterns.map((pattern) => (
                              <option key={pattern.id} value={pattern.id}>
                                {routeDirection(pattern, placeByStopId)}
                              </option>
                            ))}
                          </select>
                          <ChevronDown size={16} />
                        </span>
                      </label>
                    )}
                    {!routePatterns.length && selectedRoute.patternBucket >= 0 && (
                      <div className="empty-card pattern-message">
                        {patternErrors[selectedRoute.patternBucket] ? (
                          <>
                            <span>{patternErrors[selectedRoute.patternBucket]}</span>
                            <button
                              className="inline-retry"
                              onClick={() =>
                                setPatternErrors((current) => {
                                  const next = { ...current }
                                  delete next[selectedRoute.patternBucket]
                                  return next
                                })
                              }
                            >
                              Retry
                            </button>
                          </>
                        ) : selectedRoute.patternCount ? (
                          <span>Loading this route’s stop patterns…</span>
                        ) : (
                          <span>No stop pattern is included in this snapshot.</span>
                        )}
                      </div>
                    )}
                    {selectedPattern && (
                      <div className="route-summary">
                        <span>
                          <CircleDot size={15} /> {selectedPattern.stopIds.length} stops
                        </span>
                        <span>
                          <RouteIcon size={15} />{' '}
                          {selectedPattern.headsign ||
                            `Direction ${Number(selectedPattern.direction) + 1}`}
                        </span>
                        {loadingShapes && (
                          <span className="geometry-note">Loading route shape…</span>
                        )}
                        {!loadingShapes && !shapeError && !selectedPattern.shapeId && (
                          <span className="geometry-note">
                            Stop-to-stop sequence shown (road-snapped geometry unavailable).
                          </span>
                        )}
                        {shapeError && (
                          <>
                            <span className="geometry-note">
                              Road shape unavailable. Showing straight lines between stops.
                            </span>
                            <button
                              type="button"
                              className="inline-retry"
                              onClick={() => setShapeError('')}
                            >
                              Retry
                            </button>
                          </>
                        )}
                      </div>
                    )}
                    <div className={`route-live-card${hasTimetableEstimates ? ' is-estimated' : ''}`}>
                      <div className="live-card-icon">
                        <BusFront size={19} />
                      </div>
                      <div>
                        <strong>
                          {hasTimetableEstimates
                            ? routeVehicles.length
                              ? estimatedBusLabel(routeVehicles.length)
                              : 'No scheduled bus right now'
                            : !canTrackLiveBus
                              ? 'Live GPS unavailable'
                              : routeVehicles.length
                                ? liveBusLabel(routeVehicles.length)
                                : 'No live bus found'}
                        </strong>
                        <small>
                          {hasTimetableEstimates
                            ? 'Timetable estimate (not live GPS). Buses may be early, late, or not running.'
                            : !canTrackLiveBus
                              ? `No authorized live GPS feed is connected for ${city.name}. Showing static route stops only.`
                              : routeVehicles.length
                                ? 'Positions refreshed from the feed'
                                : 'This route may not have a current vehicle report'}
                        </small>
                      </div>
                    </div>
                    {hasTimetableEstimates && selectedRouteDepartures.length > 0 && (
                      <div className="route-schedule-card" role="status">
                        <Clock3 size={17} aria-hidden="true" />
                        <div>
                          <strong>Next scheduled departures (IST)</strong>
                          <small>
                            {selectedRouteDepartures
                              .map((dep) => formatIstTime(dep.timeMs))
                              .join(' · ')}
                          </small>
                        </div>
                      </div>
                    )}
                    {!hasBusSchedules && !canTrackLiveBus && !hasTimetableEstimates && (
                      <div className="route-schedule-card" role="status">
                        <Clock3 size={17} aria-hidden="true" />
                        <div>
                          <strong>Timetable unavailable</strong>
                          <small>
                            No verified departure times, frequencies, or operating calendars are
                            included in this static dataset.
                          </small>
                        </div>
                      </div>
                    )}
                    {selectedPattern && (
                      <>
                        <div className="stops-heading">
                          <span>Stops on this direction</span>
                          <small>
                            {canTrackLiveBus
                              ? 'Tap a stop to see nearby buses'
                              : 'Tap a stop to see routes serving it'}
                          </small>
                        </div>
                        <ol className="stop-timeline">
                          {selectedPattern.stopIds.map((stopId, index) => {
                            const stop = placeByStopId.get(stopId)
                            if (!stop) return null
                            return (
                              <li key={`${stopId}-${index}`}>
                                <button onClick={() => openStop(stop)}>
                                  <span className="timeline-dot">{index + 1}</span>
                                  <span className="timeline-copy">
                                    <strong>{stop.name}</strong>
                                    <small>{stop.routes.length} routes serve this stop</small>
                                  </span>
                                  <ArrowUpRight size={15} />
                                </button>
                              </li>
                            )
                          })}
                        </ol>
                      </>
                    )}
                  </section>
                </>
              ) : selectedStop ? (
                <>
                  <div className="panel-heading">
                    <button className="back-button" onClick={clearSelection}>
                      <ArrowLeft size={17} /> Explore
                    </button>
                    <button
                      className="close-button"
                      onClick={clearSelection}
                      aria-label="Close stop details"
                    >
                      <X size={18} />
                    </button>
                  </div>
                  <section className="stop-detail">
                    <span className="eyebrow">
                      {!canTrackLiveBus ? 'VERIFIED BUS STOP' : 'BUS STOP'}
                    </span>
                    <h1>{selectedStop.name}</h1>
                    <p>
                      {selectedStop.routes.length}{' '}
                      {selectedStop.routes.length === 1 ? 'route serves' : 'routes serve'} this
                      stop
                      {selectedStop.members.length > 1 ? ', in all directions' : ''}.
                    </p>
                    {!canTrackLiveBus && busStaticProvider && (
                      <div className="operator-provenance-row">
                        <span className="provenance-license-tag">
                          Source: © OpenStreetMap contributors (ODbL 1.0)
                        </span>
                      </div>
                    )}
                    {locating && <div className="subtle-note">Finding your location…</div>}
                    {location && (
                      <div className="subtle-note">
                        Your location is shown on the map.
                        {canTrackLiveBus ? ' Nearby bus distances are approximate.' : ''}
                      </div>
                    )}
                    {canTrackLiveBus ? (
                      <>
                        <div className="stops-heading">
                          <span>Live buses nearby</span>
                          <small>
                            Within 1.5 km · updated{' '}
                            {secondsOld === undefined ? 'when available' : ago(secondsOld)}
                          </small>
                        </div>
                        {nearbyVehicles.length ? (
                          <div className="nearby-list">
                            {nearbyVehicles.map(({ vehicle, distance }) => {
                              const route = routeMap.get(vehicle.routeId)
                              return (
                                <button
                                  key={getVehicleKey(vehicle)}
                                  className="nearby-bus"
                                  onClick={() => handleVehicleId(getVehicleKey(vehicle))}
                                >
                                  <RouteBadge
                                    route={
                                      route ?? {
                                        id: vehicle.routeId,
                                        number: 'Bus',
                                        name: '',
                                        color: '158263',
                                        patternCount: 0,
                                        patternBucket: 0,
                                      }
                                    }
                                  />
                                  <span>
                                    <strong>{route?.name || `${busLabel} bus`}</strong>
                                    <small>
                                      {Math.round(distance)} m away ·{' '}
                                      {ago(Math.max(0, clock / 1000 - vehicle.timestamp))}
                                    </small>
                                  </span>
                                  <ArrowUpRight size={15} />
                                </button>
                              )
                            })}
                          </div>
                        ) : (
                          <div className="empty-card">
                            <BusFront size={19} />
                            <span>No recent bus positions near this stop.</span>
                          </div>
                        )}
                      </>
                    ) : hasTimetableEstimates ? (
                      <>
                        <div className="route-live-card stop-status-card is-estimated" role="status">
                          <div className="live-card-icon">
                            <Clock3 size={19} />
                          </div>
                          <div>
                            <strong>Timetable estimates only</strong>
                            <small>
                              Live GPS is unavailable for {city.name}. Showing scheduled arrivals
                              where stops match the local timetable.
                            </small>
                          </div>
                        </div>
                        {selectedStopArrivals.length > 0 && (
                          <div className="nearby-list">
                            {selectedStopArrivals.map((item, idx) => (
                              <button
                                key={`${item.routeId}-${item.timeMs}-${idx}`}
                                className="nearby-bus"
                                onClick={() => {
                                  const route = routeMap.get(item.routeId)
                                  if (route) openRoute(route)
                                }}
                              >
                                <RouteBadge
                                  route={
                                    routeMap.get(item.routeId) ?? {
                                      id: item.routeId,
                                      number: item.routeNumber,
                                      name: item.headsign,
                                      color: 'b45309',
                                      patternCount: 0,
                                      patternBucket: -1,
                                    }
                                  }
                                />
                                <span>
                                  <strong>
                                    {item.headsign || `Route ${item.routeNumber}`}
                                  </strong>
                                  <small>
                                    {item.isStart ? 'Departs' : 'Due'} {formatIstTime(item.timeMs)}{' '}
                                    IST · timetable ({item.confidence})
                                  </small>
                                </span>
                                <ArrowUpRight size={15} />
                              </button>
                            ))}
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="route-live-card stop-status-card" role="status">
                        <div className="live-card-icon">
                          <BusFront size={19} />
                        </div>
                        <div>
                          <strong>Live GPS &amp; timetable unavailable</strong>
                          <small>
                            Showing verified static routes serving this stop. No authorized live
                            tracking or departure timetable is available for {city.name}.
                          </small>
                        </div>
                      </div>
                    )}
                    <div className="stops-heading route-list-title">
                      <span>Routes at this stop ({selectedStop.routes.length})</span>
                      <small>Choose a route to follow its direction</small>
                    </div>
                    <div className="route-list">
                      {(showAllStopRoutes
                        ? selectedStop.routes
                        : selectedStop.routes.slice(0, 40)
                      ).map((routeId) => {
                        const route = routeMap.get(routeId)
                        return route ? (
                          <RouteRow
                            key={route.id}
                            route={route}
                            defaultSubtitle={routeRowSubtitle}
                            liveCount={
                              feedTimestamp ? (liveBusCounts.get(route.id) ?? 0) : undefined
                            }
                            onClick={() => openRoute(route)}
                          />
                        ) : null
                      })}
                    </div>
                    {selectedStop.routes.length > 40 && (
                      <button
                        type="button"
                        className="inline-retry stop-routes-toggle"
                        onClick={() => setShowAllStopRoutes((v) => !v)}
                        aria-expanded={showAllStopRoutes}
                      >
                        {showAllStopRoutes
                          ? 'Show fewer routes'
                          : `Show all ${selectedStop.routes.length} routes`}
                      </button>
                    )}
                  </section>
                </>
              ) : (
                <section className="landing-panel">
                  {!busStaticReady ? (
                    <div className="city-static-notice" role="status">
                      <span className="eyebrow">{city.branding.cityTag} · STATIC FOUNDATION</span>
                      <h2>{city.name} city buses</h2>
                      <p>
                        {city.statusNote ??
                          `Live bus tracking is unavailable for ${city.name} until an authorized GPS feed is connected.`}
                      </p>
                      <div className="city-static-operators" aria-label="Configured operators">
                        {cityOperators.map((op) => (
                          <span key={op.id} className="city-static-operator-chip">
                            {op.shortName}
                            {!op.dataVerified ? ' · pending data' : ''}
                          </span>
                        ))}
                      </div>
                      <p>
                        No simulated or fabricated vehicle positions are displayed. Switch back to
                        Bengaluru anytime for live BMTC and Namma Metro views.
                      </p>
                    </div>
                  ) : (
                    <>
                  <span className="eyebrow">THE CITY, IN MOTION</span>
                  <h1>Where’s your bus?</h1>
                  <p>
                    {canTrackLiveBus
                      ? `See every live bus in ${city.name}. Tap one to follow it.`
                      : hasTimetableEstimates
                        ? `Explore ${city.name} bus routes and stops. Live tracking is unavailable; moving buses are timetable estimates (may be early, late, or not running).${
                            timetableCalendarExpired && timetableStats
                              ? ` Feed dates: ${formatIsoDateCompact(timetableStats.validFrom)} to ${formatIsoDateCompact(timetableStats.validTo)}.`
                              : ''
                          }`
                        : `Explore ${city.name} bus routes and stops. Live tracking is unavailable.`}
                  </p>
                  <section className="journey-planner">
                    <div className="journey-heading">
                      <span>Plan a bus trip</span>
                      <small>Search, use your location, or pick on map</small>
                    </div>
                    <div className="journey-quick-picks">
                      <button
                        type="button"
                        className="journey-chip"
                        onClick={() => {
                          if (location) {
                            const nearest = findNearestStopPlace(stopPlaces, location.lat, location.lon)
                            if (nearest) {
                              setOriginQuery(nearest.stop.name)
                              setOriginStopId(nearest.stop.id)
                              setJourneyResults([])
                              setSelectedJourneyKey('')
                              setJourneyError('')
                            }
                            return
                          }
                          pendingOriginFromGpsRef.current = true
                          locate()
                        }}
                      >
                        <LocateFixed size={12} /> My location
                      </button>
                      <button
                        type="button"
                        className={`journey-chip${pickTarget === 'origin' ? ' is-active' : ''}`}
                        onClick={() => setPickTarget((t) => (t === 'origin' ? '' : 'origin'))}
                      >
                        <MapPin size={12} /> Pick From
                      </button>
                      <button
                        type="button"
                        className={`journey-chip${pickTarget === 'destination' ? ' is-active' : ''}`}
                        onClick={() => setPickTarget((t) => (t === 'destination' ? '' : 'destination'))}
                      >
                        <MapPin size={12} /> Pick To
                      </button>
                    </div>
                    <div className="journey-fields">
                      <StopPicker
                        label="From"
                        placeholder="Search starting stop"
                        value={originQuery}
                        suggestions={originSuggestions}
                        loading={!busStops}
                        open={activeJourneyField === 'origin'}
                        onFocus={() => setActiveJourneyField('origin')}
                        onBlurOutside={() =>
                          setActiveJourneyField((current) => (current === 'origin' ? '' : current))
                        }
                        onChange={(value) => {
                          setOriginQuery(value)
                          setOriginStopId('')
                          setJourneyResults([])
                          setJourneyError('')
                        }}
                        onSelect={(stop) => {
                          setOriginQuery(stop.name)
                          setOriginStopId(stop.id)
                          setActiveJourneyField('')
                        }}
                        onClear={() => {
                          setOriginQuery('')
                          setOriginStopId('')
                          setJourneyResults([])
                          setJourneyError('')
                        }}
                      />
                      <button
                        className="journey-swap"
                        type="button"
                        onClick={() => {
                          setOriginQuery(destinationQuery)
                          setDestinationQuery(originQuery)
                          setOriginStopId(destinationStopId)
                          setDestinationStopId(originStopId)
                          setJourneyResults([])
                          setJourneyError('')
                        }}
                        aria-label="Swap starting and ending stops"
                        title="Swap stops"
                      >
                        <ArrowRightLeft size={15} />
                      </button>
                      <StopPicker
                        label="To"
                        placeholder="Search destination stop"
                        value={destinationQuery}
                        suggestions={destinationSuggestions}
                        loading={!busStops}
                        open={activeJourneyField === 'destination'}
                        onFocus={() => setActiveJourneyField('destination')}
                        onBlurOutside={() =>
                          setActiveJourneyField((current) =>
                            current === 'destination' ? '' : current,
                          )
                        }
                        onChange={(value) => {
                          setDestinationQuery(value)
                          setDestinationStopId('')
                          setJourneyResults([])
                          setJourneyError('')
                        }}
                        onSelect={(stop) => {
                          setDestinationQuery(stop.name)
                          setDestinationStopId(stop.id)
                          setActiveJourneyField('')
                        }}
                        onClear={() => {
                          setDestinationQuery('')
                          setDestinationStopId('')
                          setJourneyResults([])
                          setJourneyError('')
                        }}
                      />
                    </div>
                    <button
                      className="journey-submit"
                      type="button"
                      disabled={
                        !originStopId ||
                        !destinationStopId ||
                        originStopId === destinationStopId ||
                        journeyLoading
                      }
                      onClick={() => void findJourneys()}
                    >
                      {journeyLoading && <RefreshCw className="journey-spinner" size={15} />}
                      {journeyLoading ? 'Finding buses…' : 'Find buses'}
                    </button>
                    {originStopId && destinationStopId && originStopId === destinationStopId && (
                      <p className="journey-message" role="status" aria-live="polite">
                        Choose two different stops to find buses.
                      </p>
                    )}
                    {journeyError && (
                      <div className="journey-error-box" role="status" aria-live="polite">
                        <p className="journey-message">{journeyError}</p>
                        {journeyError === NO_JOURNEY_MESSAGE && hasMetro && (
                          <button
                            type="button"
                            className="inline-retry"
                            onClick={() => switchTransportMode('metro')}
                          >
                            Check Namma Metro instead
                          </button>
                        )}
                      </div>
                    )}
                    {journeyResults.length > 0 && (
                      <div className="journey-results">
                        {journeyResults[0]?.[0]?.walk && (
                          <p className="journey-message" role="status">
                            {journeyResults.some(
                              (legs) => legs.length !== journeyResults[0]!.length || !legs[0]?.walk,
                            )
                              ? 'Trips with live buses are first. The simpler trips below have no live bus right now.'
                              : journeyResults[0].length > 1
                                ? 'These trips need one change of bus.'
                                : 'These direct buses are a short walk away.'}
                          </p>
                        )}
                        {journeyResults.map((legs) => {
                          const key = legs.map(({ pattern }) => pattern.id).join('+')
                          return (
                            <JourneyTrip
                              key={key}
                              legs={legs}
                              stopMap={placeByStopId}
                              liveBusCounts={liveBusCounts}
                              isSelected={selectedJourneyKey === key}
                              onPreview={() => {
                                setSelectedJourneyKey(key)
                                // Ensure road shapes are loaded so the preview draws exact geometry
                                if (!shapeMap && !shapeError) {
                                  void loadRouteShapes({
                                    city,
                                    cityEpoch: cityEpochRef.current,
                                    getCurrentEpoch: () => cityEpochRef.current,
                                  }).then(
                                    (data) => setShapeMap(data),
                                    () => undefined,
                                  )
                                }
                              }}
                              onOpenRoute={openRoute}
                            />
                          )
                        })}
                      </div>
                    )}
                  </section>
                  <div className="landing-actions">
                    <button
                      type="button"
                      onClick={() => {
                        setShowResults(true)
                        window.requestAnimationFrame(() => bmtcSearchInputRef.current?.focus())
                      }}
                    >
                      <RouteIcon size={17} />
                      <span>
                        <strong>Explore routes</strong>
                        <small>{routeCount} route records</small>
                      </span>
                      <ArrowUpRight size={16} />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowResults(true)
                        window.requestAnimationFrame(() => bmtcSearchInputRef.current?.focus())
                      }}
                    >
                      <MapPin size={17} />
                      <span>
                        <strong>Find a stop</strong>
                        <small>{placeCount} bus stops</small>
                      </span>
                      <ArrowUpRight size={16} />
                    </button>
                  </div>
                  {locationError && (
                    <div className="location-feedback" role="status" aria-live="polite">
                      <span>{locationError}</span>
                      <button
                        type="button"
                        className="location-feedback-close"
                        onClick={() => setLocationError('')}
                        aria-label="Dismiss location notice"
                      >
                        <X size={14} />
                      </button>
                    </div>
                  )}
                  {location && (
                    <section className="nearby-section">
                      <div className="landing-section-title">
                        <span>Near you</span>
                        <small>Within 2.5 km</small>
                      </div>
                      {locationVehicles.length ? (
                        <div className="nearby-list nearby-location-buses">
                          {locationVehicles.map(({ vehicle, distance }) => {
                            const route = routeMap.get(vehicle.routeId)
                            return (
                              <button
                                key={getVehicleKey(vehicle)}
                                className="nearby-bus"
                                onClick={() => handleVehicleId(getVehicleKey(vehicle))}
                              >
                                <RouteBadge
                                  route={
                                    route ?? {
                                      id: vehicle.routeId,
                                      number: 'Bus',
                                      name: '',
                                      color: '158263',
                                      patternCount: 0,
                                      patternBucket: 0,
                                    }
                                  }
                                />
                                <span>
                                  <strong>
                                    {route?.number ? `Route ${route.number}` : `${busLabel} bus`}
                                  </strong>
                                  <small>
                                    {Math.round(distance)} m away ·{' '}
                                    {ago(Math.max(0, clock / 1000 - vehicle.timestamp))}
                                  </small>
                                </span>
                                <ArrowUpRight size={15} />
                              </button>
                            )
                          })}
                        </div>
                      ) : (
                        <div className="empty-nearby-buses">
                          No recent live bus positions nearby.
                        </div>
                      )}
                      <div className="nearby-stop-list">
                        {locationStops.map(({ stop, distance }) => (
                          <button key={stop.id} onClick={() => openStop(stop)}>
                            <MapPin size={15} />
                            <span>
                              <strong>{stop.name}</strong>
                              <small>
                                {Math.round(distance)} m · {stop.routes.length} routes
                              </small>
                            </span>
                            <ArrowUpRight size={14} />
                          </button>
                        ))}
                        {!locationStops.length && <p>No stops found close to this location.</p>}
                      </div>
                    </section>
                  )}
                  {!canTrackLiveBus && busOperators.length > 1 && (
                    <section className="operator-filter-section" aria-label="Filter routes by operator">
                      <div className="landing-section-title">
                        <span>Operators</span>
                        <small>Filter by operator</small>
                      </div>
                      <div className="operator-filter-chips" role="group" aria-label="Bus operators">
                        <button
                          type="button"
                          className={`operator-filter-chip${activeOperatorId === '' ? ' is-active' : ''}`}
                          aria-pressed={activeOperatorId === ''}
                          onClick={() => setActiveOperatorId('')}
                        >
                          All ({routes.length})
                        </button>
                        {busOperators.map((operator) => {
                          const count = routeOperatorCounts.get(operator.id) ?? 0
                          const isSelected = activeOperatorId === operator.id
                          return (
                            <button
                              key={operator.id}
                              type="button"
                              className={`operator-filter-chip${isSelected ? ' is-active' : ''}${count === 0 ? ' is-pending' : ''}`}
                              aria-pressed={isSelected}
                              onClick={() => setActiveOperatorId(isSelected ? '' : operator.id)}
                              title={operator.notes}
                            >
                              {operator.shortName} ({count})
                              {!operator.dataVerified && (
                                <span className="operator-chip-status">
                                  {count === 0 ? ' · pending' : ' · community'}
                                </span>
                              )}
                            </button>
                          )
                        })}
                      </div>
                      {selectedOperatorFilter && (
                        <p className="operator-filter-note">
                          <strong>{selectedOperatorFilter.name}</strong> —{' '}
                          {selectedOperatorFilter.notes ??
                            'Live tracking is unavailable for this operator.'}
                        </p>
                      )}
                    </section>
                  )}
                  <div className="landing-section-title">
                    <span>
                      {busiestLiveRoutes.length
                        ? hasTimetableEstimates
                          ? 'Active on timetable now'
                          : 'Live on the road now'
                        : 'Browse routes'}
                    </span>
                    <small>
                      {busiestLiveRoutes.length
                        ? hasTimetableEstimates
                          ? 'Routes with the most scheduled buses'
                          : 'Routes with the most live buses'
                        : selectedOperatorFilter
                          ? `${selectedOperatorFilter.shortName} (${operatorFilteredRoutes.length})`
                          : `All ${busLabel} routes`}
                    </small>
                  </div>
                  <div className="route-list">
                    {!busRoutes &&
                      Array.from({ length: LANDING_ROUTE_ROWS }, (_, row) => (
                        <RouteRowPlaceholder key={row} />
                      ))}
                    {busRoutes && operatorFilteredRoutes.length === 0 && selectedOperatorFilter && (
                      <div className="empty-card">
                        <BusFront size={19} />
                        <span>
                          No verified {selectedOperatorFilter.shortName} routes are included in this
                          static dataset yet.
                        </span>
                      </div>
                    )}
                    {(busiestLiveRoutes.length
                      ? busiestLiveRoutes
                      : matchedRoutes.slice(0, LANDING_ROUTE_ROWS)
                    ).map((route) => (
                      <RouteRow
                        key={route.id}
                        route={route}
                        defaultSubtitle={routeRowSubtitle}
                        liveCount={
                          canTrackLiveBus && feedTimestamp
                            ? (liveBusCounts.get(route.id) ?? 0)
                            : undefined
                        }
                        estimatedCount={
                          hasTimetableEstimates ? (liveBusCounts.get(route.id) ?? 0) : undefined
                        }
                        onClick={() => openRoute(route)}
                      />
                    ))}
                  </div>
                  {!canTrackLiveBus && busManifest && (
                    <section className="manifest-coverage-card" aria-label="Static dataset coverage">
                      <div className="manifest-coverage-header">
                        <strong>Dataset coverage &amp; limitations</strong>
                        <span className="provenance-license-tag">{busManifest.license}</span>
                      </div>
                      <dl className="manifest-stats-grid">
                        <div>
                          <dt>Routes</dt>
                          <dd>
                            {busManifest.counts.routes}
                            {busManifest.counts.skippedRoutes
                              ? ` (${busManifest.counts.skippedRoutes} skipped)`
                              : ''}
                          </dd>
                        </div>
                        <div>
                          <dt>Verified stops</dt>
                          <dd>{busManifest.counts.stops}</dd>
                        </div>
                        <div>
                          <dt>Mapped refs</dt>
                          <dd>
                            {busManifest.counts.mappedStopRefs ?? '—'}/
                            {busManifest.counts.totalStopRefs ?? '—'}
                          </dd>
                        </div>
                        <div>
                          <dt>Road shapes</dt>
                          <dd>{busManifest.counts.shapes}</dd>
                        </div>
                      </dl>
                      {busManifest.limitations.length > 0 && (
                        <ul className="manifest-limitations">
                          {busManifest.limitations.map((item) => (
                            <li key={item}>{item}</li>
                          ))}
                        </ul>
                      )}
                      {unmappedStopNames.length > 0 && (
                        <div className="unmapped-stops-section">
                          <button
                            type="button"
                            className="inline-retry unmapped-stops-toggle"
                            aria-expanded={showUnmappedStops}
                            onClick={() => setShowUnmappedStops((open) => !open)}
                          >
                            {showUnmappedStops ? 'Hide' : 'View'} {unmappedStopNames.length}{' '}
                            unmapped stops (no coordinates)
                          </button>
                          {showUnmappedStops && (
                            <div className="unmapped-stops-drawer">
                              <p className="unmapped-stops-note">
                                These stop names appear in the community route list without
                                verified OpenStreetMap coordinates. They are intentionally omitted
                                from the map rather than guessed.
                              </p>
                              <input
                                type="search"
                                className="unmapped-stops-filter"
                                placeholder="Filter unmapped stop names"
                                aria-label="Filter unmapped stop names"
                                value={unmappedStopQuery}
                                onChange={(e) => setUnmappedStopQuery(e.target.value)}
                              />
                              <ul className="unmapped-stops-list">
                                {matchedUnmappedStops.map((name) => (
                                  <li key={name}>{name}</li>
                                ))}
                                {matchedUnmappedStops.length === 0 && (
                                  <li className="unmapped-stops-empty">
                                    No unmapped stops match “{unmappedStopQuery}”.
                                  </li>
                                )}
                              </ul>
                            </div>
                          )}
                        </div>
                      )}
                    </section>
                  )}
                  <div className="data-note">
                    <Radio size={15} />
                    <span>
                      {canTrackLiveBus
                        ? 'Live positions come from a public community feed. Timings and coverage can vary.'
                        : hasTimetableEstimates
                          ? 'Positions are estimated from a local timetable (not live GPS). Buses may be early, late, or not running.'
                          : busStaticProvider?.attribution ??
                            'Static community-compiled network only. No live GPS or official timetable is connected.'}
                    </span>
                  </div>
                    </>
                  )}
                </section>
              )}
            </div>

            <footer className="panel-footer">
              <span>
                {busStaticReady
                  ? hasTimetableEstimates && timetableStats
                    ? `${routeCount} routes · ${placeCount} stops · ${timetableStats.tripCount.toLocaleString()} timetable trips`
                    : `${routeCount} routes · ${placeCount} stops`
                  : `${city.name} · static data pending`}
              </span>
              {busManifest?.sources?.length ? (
                <span className="footer-source-links">
                  {busManifest.sources.map((src) => (
                    <a key={src.url} href={src.url} target="_blank" rel="noreferrer" title={src.attribution}>
                      {src.license.replace(' License', '')} <ArrowUpRight size={11} />
                    </a>
                  ))}
                </span>
              ) : (
                <a
                  href="https://github.com/reclaimchennai/India_GTFS/tree/main/karnataka"
                  target="_blank"
                  rel="noreferrer"
                >
                  Data and credits <ArrowUpRight size={12} />
                </a>
              )}
            </footer>
          </>
        )}
      </aside>

      {hasBus3DRide && rideVehicleId && (
        <AppErrorBoundary variant="panel" title="3D ride controls unavailable">
          <Suspense fallback={null}>
            <RidePanel
          vehicle={rideVehicle}
          speedMps={drawnRideBus?.speedMps}
          routeNumber={rideRoute?.number}
          routeName={rideRoute?.name}
          nextStop={
            nextRideStop
              ? { name: nextRideStop.stop.name, distance: nextRideStop.distance }
              : undefined
          }
          camera={rideCamera}
          windowSide={rideWindowSide}
          lighting={effectiveRideLighting}
          visible={rideControlsVisible}
          time={mapTime}
          playbackRate={playbackRate}
          playbackSpeed={ridePlaybackSpeed}
          historyStart={historyRange.start}
          historyEnd={historyRange.end}
          onCamera={setRideCamera}
          onWindowSide={setRideWindowSide}
          onCycleLighting={cycleRideLighting}
          onShare={shareRide}
          christmasControls={rideChristmasControls}
          onTogglePlayback={toggleRidePlayback}
          onPlaybackSpeed={chooseRidePlaybackSpeed}
          onSeek={(time) => {
            setPlaybackRate(0)
            setMapTime(time)
          }}
          onLive={() => {
            setPlaybackRate(0)
            setMapTime(null)
          }}
          onHide={() => setRideControlsVisible(false)}
          onShow={() => setRideControlsVisible(true)}
          onExit={exitRide}
        />
          </Suspense>
        </AppErrorBoundary>
      )}

      {transportMode === 'metro' &&
        metroRideActive &&
        metroSelectedJourney &&
        metroTrackingSnapshot && (
          <AppErrorBoundary variant="panel" title="3D ride controls unavailable">
            <Suspense fallback={null}>
              <RidePanel
            mode="metro"
            metro={{
              tracking: metroTrackingSnapshot,
              routeTitle: `${metroStationsById.get(metroSelectedJourney.originStationId)?.name ?? metroSelectedJourney.originStationId} → ${metroStationsById.get(metroSelectedJourney.destinationStationId)?.name ?? metroSelectedJourney.destinationStationId}`,
              activeLine: metroTrackingSnapshot.activeLineId
                ? metroLinesById.get(metroTrackingSnapshot.activeLineId)
                : undefined,
              stationsById: metroStationsById,
              paused: metroPlaybackPaused,
              onResetCamera: handleResetMetroCamera,
              onRestart: restartMetroTracking,
              onSwitchToFollow: switchMetroRideToFollow,
            }}
            camera={metroRideCamera}
            windowSide={rideWindowSide}
            lighting={effectiveRideLighting}
            visible={metroRideControlsVisible}
            time={null}
            playbackRate={metroPlaybackPaused ? 0 : metroPlaybackSpeed}
            playbackSpeed={metroPlaybackSpeed}
            onCamera={setMetroRideCamera}
            onWindowSide={setRideWindowSide}
            onCycleLighting={cycleRideLighting}
            onShare={shareRide}
            christmasControls={rideChristmasControls}
            onTogglePlayback={toggleMetroPlaybackPause}
            onPlaybackSpeed={changeMetroPlaybackSpeed}
            onSeek={seekMetroTracking}
            onLive={() => {}}
            onHide={() => setMetroRideControlsVisible(false)}
            onShow={() => setMetroRideControlsVisible(true)}
            onExit={exitMetroRide3D}
          />
            </Suspense>
          </AppErrorBoundary>
        )}

      {transportMode === 'metro' &&
        !metroRideActive &&
        metroFleetRideActive &&
        selectedMetroTrain &&
        fleetRideTracking && (
          <AppErrorBoundary variant="panel" title="3D ride controls unavailable">
            <Suspense fallback={null}>
              <RidePanel
            mode="metro"
            metro={{
              tracking: fleetRideTracking,
              routeTitle: `${metroLinesById.get(selectedMetroTrain.lineId)?.name ?? selectedMetroTrain.lineId} → ${selectedMetroTrain.headsign || 'Terminus'}`,
              activeLine: metroLinesById.get(selectedMetroTrain.lineId),
              stationsById: metroStationsById,
              paused: false,
              isFleetMode: true,
              fleetSourceLabel: selectedMetroTrain.sourceLabel,
              fleetStale: metroFleetStale,
              trainIndex: selectedMetroTrainIndex,
              totalTrains: metroFleetSnapshot?.trainCount ?? 1,
              onPrevTrain: () => handleSwitchMetroTrain(-1),
              onNextTrain: () => handleSwitchMetroTrain(1),
              onResetCamera: handleResetMetroCamera,
              onRestart: () => {},
              onSwitchToFollow: switchMetroFleetRideToFollow,
            }}
            camera={metroRideCamera}
            windowSide={rideWindowSide}
            lighting={effectiveRideLighting}
            visible={metroRideControlsVisible}
            time={null}
            playbackRate={1}
            playbackSpeed={1}
            onCamera={setMetroRideCamera}
            onWindowSide={setRideWindowSide}
            onCycleLighting={cycleRideLighting}
            onShare={shareRide}
            christmasControls={rideChristmasControls}
            onTogglePlayback={() => {}}
            onPlaybackSpeed={() => {}}
            onSeek={() => {}}
            onLive={() => {}}
            onHide={() => setMetroRideControlsVisible(false)}
            onShow={() => setMetroRideControlsVisible(true)}
            onExit={exitMetroFleetRide3D}
          />
            </Suspense>
          </AppErrorBoundary>
        )}

      {transportMode === 'metro' &&
        !metroRideActive &&
        !metroFleetRideActive &&
        selectedMetroTrain && (
          <MetroFleetTrainCard
            train={selectedMetroTrain}
            line={metroLinesById.get(selectedMetroTrain.lineId)}
            stationsById={metroStationsById}
            following={followMetroTrainId === selectedMetroTrain.id}
            stale={metroFleetStale}
            trainIndex={selectedMetroTrainIndex}
            totalTrains={metroFleetSnapshot?.trainCount ?? 1}
            webglFallbackNotice={metroFleetWebglNotice}
            onToggleFollow={handleToggleFollowMetroTrain}
            onStartRide3D={startMetroFleetRide3D}
            onPrevTrain={() => handleSwitchMetroTrain(-1)}
            onNextTrain={() => handleSwitchMetroTrain(1)}
            onResetCamera={handleResetMetroCamera}
            onSelectStation={openMetroStation}
            onClose={handleCloseMetroTrain}
          />
        )}

      <div className="map-top-controls">
        {transportMode === 'bmtc' && city.features.hasSessionReplay && (
          <Button
            variant="outline"
            className="map-time-trigger"
            onClick={() => setTimeDialogOpen(true)}
            aria-label="Open map time controls"
          >
            <Clock3 size={16} />
            <strong>{formatIstTime(mapTime ?? clock)}</strong>
            <span>IST</span>
            <ChevronDown size={14} />
          </Button>
        )}
        <div
          ref={themeControlsRef}
          className="theme-controls"
          role="group"
          aria-label="Map appearance"
        >
          {(
            [
              ['light', Sun, 'Light mode'],
              ['dark', Moon, 'Dark mode'],
              ['system', Monitor, 'Use system theme'],
            ] as const
          ).map(([mode, Icon, title]) => (
            <Button
              key={mode}
              variant={themeMode === mode ? 'default' : 'outline'}
              size="icon"
              className="theme-button"
              onClick={() => setThemeMode(mode)}
              aria-label={title}
              aria-pressed={themeMode === mode}
              title={title}
            >
              <Icon size={16} />
            </Button>
          ))}
          <EventControls
            events={eventStudio.events}
            activeEventId={eventStudio.activeEventId}
            onToggleEvent={eventStudio.toggleEvent}
            sound={eventStudio.sound}
            variant="outline"
            buttonClassName="theme-button"
          />
        </div>
      </div>

      {transportMode === 'metro' ? (
        <>
          <div className="map-status">
            <span
              className={`status-pip ${
                metroNetwork &&
                !metroError &&
                !metroFleetError &&
                !metroFleetStale &&
                metroFleetSnapshot?.status === 'ok' &&
                metroFleetSnapshot.trainCount > 0
                  ? 'live'
                  : ''
              }`}
            />
            <strong key={metroBadge.title}>{metroBadge.title}</strong>
            <span className="status-detail" key={metroBadge.detail}>
              {metroBadge.detail}
            </span>
            {metroLoading && <RefreshCw className="status-spin" size={12} />}
          </div>
          {metroNetwork && (
            <MetroNetworkFilters
              lines={displayMetroLines}
              activeFilters={metroFilters}
              onFiltersChange={setMetroFilters}
            />
          )}
        </>
      ) : (
        <>
          <div className="map-status">
            <span
              className={`status-pip ${
                hasTimetableEstimates
                  ? 'estimated'
                  : canTrackLiveBus && feedTimestamp && !feedError
                    ? 'live'
                    : ''
              }`}
            />
            <strong>
              {hasTimetableEstimates
                ? 'Timetable estimate'
                : !canTrackLiveBus
                  ? `${city.name} preview`
                  : mapTime !== null
                    ? 'Map playback'
                    : feedTimestamp && !feedError
                      ? 'Live positions'
                      : 'Live buses'}
            </strong>
            <span>
              {hasTimetableEstimates
                ? `${visibleFilteredMapVehicles.length.toLocaleString()} estimated · Not live GPS`
                : !canTrackLiveBus
                  ? 'Live GPS unavailable'
                  : mapTime !== null
                    ? mapVehicles.length
                      ? `${visibleFilteredMapVehicles.length.toLocaleString()} buses at ${formatIstTime(mapTime)} IST`
                      : 'No captured positions at this time'
                    : feedError
                      ? 'Realtime feed is unavailable'
                      : feedTimestamp
                        ? `${visibleFilteredMapVehicles.length.toLocaleString()} buses shown`
                        : 'Map data loaded'}
            </span>
            {canTrackLiveBus && refreshing && <RefreshCw className="status-spin" size={12} />}
          </div>

          {(canTrackLiveBus || hasTimetableEstimates) && (
            <div className="service-filter" role="group" aria-label="Filter buses by service type">
              <ToggleGroup
                type="multiple"
                value={activeServices}
                onValueChange={(value) => setActiveServices(value as ServiceType[])}
                variant="outline"
                size="sm"
                spacing={1}
                aria-label="Bus service types"
              >
                {cityServiceTypes.map(({ id, label }) => {
                  const count = visibleMapVehicles.filter(
                    (vehicle) =>
                      serviceTypeFor(vehicle, routeMap.get(vehicle.routeId), cityOperators) === id,
                  ).length
                  return (
                    <ToggleGroupItem
                      key={id}
                      value={id}
                      aria-label={`${label}, ${count} buses`}
                      className={`service-filter-item service-${id}`}
                    >
                      <span className="service-dot" />
                      {label}
                      <span className="service-count">{count}</span>
                    </ToggleGroupItem>
                  )
                })}
              </ToggleGroup>
            </div>
          )}
        </>
      )}

      <Dialog open={timeDialogOpen} onOpenChange={setTimeDialogOpen}>
        <DialogContent className="map-time-dialog">
          <DialogHeader>
            <DialogTitle>Map time</DialogTitle>
            <DialogDescription>
              Review BMTC positions captured during this session.
            </DialogDescription>
          </DialogHeader>
          <div className="time-day-row">
            <Button
              variant="outline"
              size="icon"
              aria-label="Previous day"
              disabled={
                historyRange.start === undefined ||
                mapDayStart - 86_400_000 + 86_399_000 < historyRange.start
              }
              title={
                historyRange.start === undefined
                  ? 'No earlier positions captured in this session'
                  : 'Previous day'
              }
              onClick={() => {
                setPlaybackRate(0)
                setMapTime(mapDayStart - 86_400_000 + selectedMinute * 60_000)
              }}
            >
              <ChevronLeft />
            </Button>
            <div className="time-readout">
              <strong>
                {formatIstTime(mapTime ?? clock)} <small>IST</small>
              </strong>
              <span>{formatIstDate(mapTime ?? clock)}</span>
            </div>
            <Button
              variant="outline"
              size="icon"
              aria-label="Next day"
              disabled={
                historyRange.end === undefined || mapDayStart + 86_400_000 > historyRange.end
              }
              title={
                historyRange.end === undefined
                  ? 'Cannot jump past the latest captured position'
                  : 'Next day'
              }
              onClick={() => {
                setPlaybackRate(0)
                setMapTime(mapDayStart + 86_400_000 + selectedMinute * 60_000)
              }}
            >
              <ChevronRight />
            </Button>
          </div>
          <div className="time-slider-wrap">
            <Slider
              aria-label="Map time in Indian Standard Time"
              min={0}
              max={1439}
              step={1}
              value={[selectedMinute]}
              onValueChange={(value) => {
                setPlaybackRate(0)
                setMapTime(mapDayStart + (value[0] ?? 0) * 60_000)
              }}
            />
            <div className="time-slider-labels">
              <span>00:00</span>
              <span>12:00</span>
              <span>23:59</span>
            </div>
          </div>
          <section className="playback-speed" aria-label="Playback speed">
            <h3>Playback speed</h3>
            <div className="playback-options">
              {([0, 1, 2, 4, 10, 60, 300] as const).map((speed) => (
                <Button
                  key={speed}
                  variant={playbackRate === speed ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => {
                    if (mapTime === null) setMapTime(clock)
                    setPlaybackRate(speed)
                  }}
                  aria-pressed={playbackRate === speed}
                >
                  {speed === 0 ? (
                    playbackRate === 0 ? (
                      <Pause size={15} />
                    ) : (
                      <Play size={15} />
                    )
                  ) : (
                    `${speed}×`
                  )}
                  {speed === 0 && 'Pause'}
                </Button>
              ))}
            </div>
          </section>
          <p className="time-history-note">
            {historyRange.start !== undefined && historyRange.end !== undefined
              ? `Captured in this session: ${formatIstTime(historyRange.start)}–${formatIstTime(historyRange.end)} IST (max 6 hours). `
              : 'No live positions captured in this session yet. '}
            {canTrackLiveBus
              ? `The public ${city.name} feed does not include archived timetable playback.`
              : `Archived playback is unavailable because ${city.name} does not have an authorized live feed.`}
          </p>
          <Button
            className="back-to-now"
            onClick={() => {
              setMapTime(null)
              setPlaybackRate(0)
              setTimeDialogOpen(false)
            }}
          >
            <RotateCcw size={16} /> Back to now
          </Button>
        </DialogContent>
      </Dialog>

      {eventsAdminOpen && (
        <EventsAdminErrorBoundary onClose={closeEventsAdmin}>
          <Suspense fallback={null}>
            <EventsAdminDashboard open={eventsAdminOpen} onClose={closeEventsAdmin} />
          </Suspense>
        </EventsAdminErrorBoundary>
      )}
    </main>
  )
}

export default App
