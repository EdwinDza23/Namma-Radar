import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  BusFront,
  ChevronDown,
  ChevronUp,
  Clock3,
  Footprints,
  Info,
  LocateFixed,
  MapPin,
  Plus,
  RefreshCw,
  Route as RouteIcon,
  ShieldCheck,
  TrainFront,
  Trash2,
  X,
} from 'lucide-react'
import type { City, TransitMode } from '../../core/models/index.ts'
import {
  filterAndSortJourneys,
  formatJourneyClockTime,
  formatJourneyDistance,
  formatJourneyDuration,
  formatModeName,
  reorderWaypoints,
  searchJourneyNodes,
  type JourneyCandidate,
  type JourneyGraph,
  type JourneyLeg,
  type JourneySearchResult,
  type JourneySortBy,
  type JourneyStopNode,
  type JourneyWaypointInput,
} from '../../core/transit/index.ts'

export interface UnifiedJourneyPlannerProps {
  city: City
  graph?: JourneyGraph
  graphLoading: boolean
  loadingStatusText?: string
  origin: JourneyWaypointInput | undefined
  destination: JourneyWaypointInput | undefined
  waypoints: readonly JourneyWaypointInput[]
  allowedModes: readonly TransitMode[]
  departureTimeSec: number | null
  searchResult: JourneySearchResult | undefined
  searching: boolean
  selectedJourneyId: string
  followActive: boolean
  hasUserLocation: boolean
  pickTarget: '' | 'origin' | 'destination'
  onOriginChange: (wp: JourneyWaypointInput | undefined) => void
  onDestinationChange: (wp: JourneyWaypointInput | undefined) => void
  onWaypointsChange: (waypoints: JourneyWaypointInput[]) => void
  onSwap: () => void
  onAllowedModesChange: (modes: TransitMode[]) => void
  onDepartureTimeSecChange: (timeSec: number | null) => void
  onPlanJourney: () => void
  onSelectJourney: (journey: JourneyCandidate | undefined) => void
  onToggleFollow: () => void
  onUseMyLocation: () => void
  onPickOnMap: (target: '' | 'origin' | 'destination') => void
  onInspectNode?: (node: JourneyStopNode) => void
}

function ModeIcon({ mode, size = 14 }: { mode: TransitMode | 'walk'; size?: number }) {
  switch (mode) {
    case 'metro':
      return <TrainFront size={size} aria-hidden="true" />
    case 'walk':
      return <Footprints size={size} aria-hidden="true" />
    default:
      return <BusFront size={size} aria-hidden="true" />
  }
}

function formatTimestampShort(ms: number | undefined): string | undefined {
  if (!ms || !Number.isFinite(ms)) return undefined
  try {
    return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return undefined
  }
}

function reliabilityLabel(reliability: JourneyCandidate['reliability']): string {
  switch (reliability) {
    case 'high':
      return 'High reliability'
    case 'medium':
      return 'Medium reliability'
    case 'low':
      return 'Approx. estimate'
    default:
      return 'Unavailable'
  }
}

function freshnessPillLabel(state: JourneyCandidate['freshnessState'], hasLive: boolean, hasSched: boolean): string {
  if (hasLive && state === 'LIVE') return 'LIVE'
  if (hasSched && state === 'SCHEDULED') return 'SCHED.'
  if (hasSched) return 'FREQ. EST.'
  return 'EST.'
}

function legProvenanceLabel(leg: JourneyLeg): string {
  switch (leg.dataSource) {
    case 'live_gps':
      return 'Live GPS speed'
    case 'schedule_timetable':
      return 'Timetable schedule'
    case 'frequency_estimate':
      return 'Frequency estimate'
    case 'historical_speed':
      return 'Historical speed'
    case 'walking_estimate':
      return 'Walking estimate'
    case 'network_estimate':
    default:
      return 'Network estimate'
  }
}

function NodePicker({
  label,
  placeholder,
  value,
  selected,
  graph,
  allowedModes,
  excludeKeys,
  open,
  onFocus,
  onBlurOutside,
  onQueryChange,
  onSelect,
  onClear,
  trailingAction,
}: {
  label: string
  placeholder: string
  value: string
  selected: boolean
  graph?: JourneyGraph
  allowedModes: readonly TransitMode[]
  excludeKeys?: ReadonlySet<string>
  open: boolean
  onFocus: () => void
  onBlurOutside: () => void
  onQueryChange: (val: string) => void
  onSelect: (node: JourneyStopNode) => void
  onClear: () => void
  trailingAction?: React.ReactNode
}) {
  const inputId = useId()
  const listboxId = useId()
  const [highlighted, setHighlighted] = useState(0)
  const wrapRef = useRef<HTMLDivElement>(null)

  const suggestions = useMemo(() => {
    if (!graph || !open || selected) return []
    return searchJourneyNodes(graph, value, {
      allowedModes,
      excludeNodeKeys: excludeKeys,
      limit: 10,
      includeUnmapped: true,
    })
  }, [allowedModes, excludeKeys, graph, open, selected, value])

  useEffect(() => {
    setHighlighted(0)
  }, [value, open])

  useEffect(() => {
    if (!open) return
    const handlePointer = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        onBlurOutside()
      }
    }
    window.addEventListener('pointerdown', handlePointer)
    return () => window.removeEventListener('pointerdown', handlePointer)
  }, [onBlurOutside, open])

  const showDropdown = open && !selected

  return (
    <div ref={wrapRef} className="journey-field ujp-node-field">
      <div className="ujp-field-label-row">
        <label htmlFor={inputId}>{label}</label>
        {trailingAction}
      </div>
      <div className="journey-input-wrap">
        <MapPin size={15} aria-hidden="true" />
        <input
          id={inputId}
          role="combobox"
          aria-expanded={showDropdown}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={
            showDropdown && suggestions[highlighted]
              ? `${listboxId}-opt-${highlighted}`
              : undefined
          }
          value={value}
          placeholder={placeholder}
          onFocus={onFocus}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (!showDropdown) return
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setHighlighted((i) => Math.min(suggestions.length - 1, i + 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setHighlighted((i) => Math.max(0, i - 1))
            } else if (e.key === 'Enter' && suggestions[highlighted]) {
              e.preventDefault()
              onSelect(suggestions[highlighted]!)
            } else if (e.key === 'Escape') {
              onBlurOutside()
            }
          }}
          autoComplete="off"
        />
        {(value || selected) && (
          <button
            type="button"
            className="metro-field-clear"
            onClick={onClear}
            aria-label={`Clear ${label}`}
          >
            <X size={14} />
          </button>
        )}
      </div>
      {showDropdown && (
        <div id={listboxId} role="listbox" className="journey-suggestions ujp-suggestions">
          {!graph && <small className="journey-no-results">Loading city stops & stations…</small>}
          {graph &&
            suggestions.map((node, idx) => (
              <button
                key={node.key}
                id={`${listboxId}-opt-${idx}`}
                type="button"
                role="option"
                aria-selected={idx === highlighted}
                className={`ujp-suggestion-item${idx === highlighted ? ' is-highlighted' : ''}${!node.isConnected ? ' is-unmapped' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelect(node)}
              >
                <span className="ujp-suggestion-modes" aria-hidden="true">
                  {node.isConnected ? (
                    node.modes.map((m) => <ModeIcon key={m} mode={m} size={13} />)
                  ) : (
                    <AlertTriangle size={13} />
                  )}
                </span>
                <span className="ujp-suggestion-copy">
                  <strong>
                    {node.name}
                    {node.isInterchange && node.isConnected && (
                      <span className="metro-interchange-tag">Hub</span>
                    )}
                    {!node.isConnected && (
                      <span className="ujp-unmapped-pill">Unmapped</span>
                    )}
                  </strong>
                  <small>
                    {node.isConnected
                      ? `${node.kind === 'station' ? 'Station' : 'Stop'} · ${node.modes.map(formatModeName).join(' + ')} · ${node.routeIds.length} route${node.routeIds.length === 1 ? '' : 's'}${node.nearLabel ? ` · near ${node.nearLabel}` : ''}`
                      : node.unmappedReason ?? 'Coordinates unavailable'}
                  </small>
                </span>
              </button>
            ))}
          {graph && suggestions.length === 0 && (
            <small className="journey-no-results">
              {value.trim()
                ? `No stops or stations match “${value.trim()}”`
                : 'Type to search verified stops and stations'}
            </small>
          )}
        </div>
      )}
    </div>
  )
}

function secondsToInput(sec: number | null): string {
  if (sec === null) return ''
  return formatJourneyClockTime(sec)
}

function inputToSeconds(value: string): number | null {
  if (!value) return null
  const [h, m] = value.split(':').map(Number)
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null
  return h! * 3600 + m! * 60
}

export function UnifiedJourneyPlanner({
  city,
  graph,
  graphLoading,
  loadingStatusText,
  origin,
  destination,
  waypoints,
  allowedModes,
  departureTimeSec,
  searchResult,
  searching,
  selectedJourneyId,
  followActive,
  hasUserLocation,
  pickTarget,
  onOriginChange,
  onDestinationChange,
  onWaypointsChange,
  onSwap,
  onAllowedModesChange,
  onDepartureTimeSecChange,
  onPlanJourney,
  onSelectJourney,
  onToggleFollow,
  onUseMyLocation,
  onPickOnMap,
  onInspectNode,
}: UnifiedJourneyPlannerProps) {
  const [activeField, setActiveField] = useState<string>('')
  const [originText, setOriginText] = useState(origin?.label ?? '')
  const [destText, setDestText] = useState(destination?.label ?? '')
  const [sortBy, setSortBy] = useState<JourneySortBy>('recommended')
  const [maxTransfersFilter, setMaxTransfersFilter] = useState<number | undefined>(undefined)
  const [maxWalkFilter, setMaxWalkFilter] = useState<number | undefined>(undefined)
  const [expandedLegId, setExpandedLegId] = useState<string>('')
  const [showLimitations, setShowLimitations] = useState(false)

  useEffect(() => {
    setOriginText(origin?.label ?? '')
  }, [origin?.nodeKey, origin?.label])

  useEffect(() => {
    setDestText(destination?.label ?? '')
  }, [destination?.nodeKey, destination?.label])

  const excludeKeys = useMemo(() => {
    const set = new Set<string>()
    if (origin?.nodeKey) set.add(origin.nodeKey)
    if (destination?.nodeKey) set.add(destination.nodeKey)
    for (const wp of waypoints) {
      if (wp.nodeKey) set.add(wp.nodeKey)
    }
    return set
  }, [destination?.nodeKey, origin?.nodeKey, waypoints])

  const filteredOptions = useMemo(() => {
    const raw = searchResult?.options ?? []
    return filterAndSortJourneys(
      raw,
      {
        allowedModes,
        maxTransfers: maxTransfersFilter,
        maxWalkMeters: maxWalkFilter,
      },
      sortBy,
    )
  }, [allowedModes, maxTransfersFilter, maxWalkFilter, searchResult?.options, sortBy])

  const anyFareAvailable = useMemo(
    () => (searchResult?.options ?? []).some((opt) => opt.fare.available || opt.fare.hasPartialFare),
    [searchResult?.options],
  )

  const selectedJourney = useMemo(
    () => filteredOptions.find((o) => o.id === selectedJourneyId) ?? filteredOptions[0],
    [filteredOptions, selectedJourneyId],
  )

  useEffect(() => {
    if (selectedJourney && selectedJourney.id !== selectedJourneyId) {
      onSelectJourney(selectedJourney)
    }
  }, [onSelectJourney, selectedJourney, selectedJourneyId])

  const hasSchedules = Boolean(graph && graph.scheduleModes.size > 0)
  const canPlan = Boolean(
    origin &&
      destination &&
      (origin.nodeKey || origin.coordinates || origin.isUnmapped) &&
      (destination.nodeKey || destination.coordinates || destination.isUnmapped) &&
      !searching,
  )

  const toggleMode = (mode: TransitMode) => {
    const exists = allowedModes.includes(mode)
    if (exists && allowedModes.length === 1) return // Keep at least one mode active.
    const next = exists ? allowedModes.filter((m) => m !== mode) : [...allowedModes, mode]
    onAllowedModesChange(next)
  }

  const addWaypoint = () => {
    if (waypoints.length >= 4) return
    const nextId = `wp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    onWaypointsChange([...waypoints, { id: nextId, label: '' }])
    setActiveField(nextId)
  }

  const updateWaypoint = (index: number, patch: JourneyWaypointInput) => {
    const next = waypoints.map((item, i) => (i === index ? patch : item))
    onWaypointsChange(next)
  }

  const removeWaypoint = (index: number) => {
    onWaypointsChange(waypoints.filter((_, i) => i !== index))
  }

  const moveWaypoint = (fromIndex: number, toIndex: number) => {
    onWaypointsChange(reorderWaypoints(waypoints, fromIndex, toIndex))
  }

  return (
    <section className="journey-planner ujp-root" aria-label={`Journey planner for ${city.name}`}>
      <div className="journey-heading">
        <span>Journey planner · {city.name}</span>
        <small>
          {city.enabledModes.map(formatModeName).join(' + ')}
          {!city.features.hasLiveBusTracking ? ' · Static network' : ''}
        </small>
      </div>

      {/* Mode filters derived strictly from active city enabledModes */}
      {city.enabledModes.length > 1 && (
        <div className="ujp-mode-chips" role="group" aria-label="Transport modes">
          {city.enabledModes.map((mode) => {
            const active = allowedModes.includes(mode)
            return (
              <button
                key={mode}
                type="button"
                className={`ujp-mode-chip${active ? ' is-active' : ''}`}
                aria-pressed={active}
                onClick={() => toggleMode(mode)}
              >
                <ModeIcon mode={mode} size={13} />
                <span>{formatModeName(mode)}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Quick pick buttons */}
      <div className="journey-quick-picks">
        <button type="button" className="journey-chip" onClick={onUseMyLocation}>
          <LocateFixed size={12} /> {hasUserLocation ? 'My location' : 'Locate me'}
        </button>
        <button
          type="button"
          className={`journey-chip${pickTarget === 'origin' ? ' is-active' : ''}`}
          onClick={() => onPickOnMap(pickTarget === 'origin' ? '' : 'origin')}
        >
          <MapPin size={12} /> Pick From
        </button>
        <button
          type="button"
          className={`journey-chip${pickTarget === 'destination' ? ' is-active' : ''}`}
          onClick={() => onPickOnMap(pickTarget === 'destination' ? '' : 'destination')}
        >
          <MapPin size={12} /> Pick To
        </button>
      </div>

      {/* Origin, ordered waypoints, and destination */}
      <div className="journey-fields ujp-fields">
        <NodePicker
          label="From"
          placeholder={`Search ${city.name} stop or station`}
          value={originText}
          selected={Boolean(origin?.nodeKey || origin?.isUnmapped)}
          graph={graph}
          allowedModes={allowedModes}
          excludeKeys={excludeKeys}
          open={activeField === 'origin'}
          onFocus={() => setActiveField('origin')}
          onBlurOutside={() => setActiveField((c) => (c === 'origin' ? '' : c))}
          onQueryChange={(val) => {
            setOriginText(val)
            if (origin) onOriginChange(undefined)
          }}
          onSelect={(node) => {
            setOriginText(node.name)
            onOriginChange({
              id: 'origin',
              nodeKey: node.isConnected ? node.key : undefined,
              nodeId: node.isConnected ? node.id : undefined,
              label: node.name,
              isUnmapped: !node.isConnected,
            })
            setActiveField('')
          }}
          onClear={() => {
            setOriginText('')
            onOriginChange(undefined)
          }}
        />

        {/* Intermediate stops / waypoints */}
        {waypoints.map((wp, idx) => (
          <div key={wp.id} className="ujp-waypoint-row">
            <NodePicker
              label={`Stop ${idx + 1}`}
              placeholder="Search intermediate stop or station"
              value={wp.label}
              selected={Boolean(wp.nodeKey || wp.isUnmapped)}
              graph={graph}
              allowedModes={allowedModes}
              excludeKeys={excludeKeys}
              open={activeField === wp.id}
              onFocus={() => setActiveField(wp.id)}
              onBlurOutside={() => setActiveField((c) => (c === wp.id ? '' : c))}
              onQueryChange={(val) =>
                updateWaypoint(idx, {
                  id: wp.id,
                  label: val,
                })
              }
              onSelect={(node) => {
                updateWaypoint(idx, {
                  id: wp.id,
                  nodeKey: node.isConnected ? node.key : undefined,
                  nodeId: node.isConnected ? node.id : undefined,
                  label: node.name,
                  isUnmapped: !node.isConnected,
                })
                setActiveField('')
              }}
              onClear={() => updateWaypoint(idx, { id: wp.id, label: '' })}
              trailingAction={
                <span className="ujp-wp-actions">
                  <button
                    type="button"
                    onClick={() => moveWaypoint(idx, idx - 1)}
                    disabled={idx === 0}
                    aria-label={`Move stop ${idx + 1} earlier`}
                    title="Move up"
                  >
                    <ArrowUp size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveWaypoint(idx, idx + 1)}
                    disabled={idx === waypoints.length - 1}
                    aria-label={`Move stop ${idx + 1} later`}
                    title="Move down"
                  >
                    <ArrowDown size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeWaypoint(idx)}
                    aria-label={`Remove stop ${idx + 1}`}
                    title="Remove stop"
                  >
                    <Trash2 size={12} />
                  </button>
                </span>
              }
            />
            {wp.isUnmapped && (
              <p className="ujp-inline-warning" role="status">
                <AlertTriangle size={12} /> No verified coordinates for “{wp.label}”. Pick a mapped stop to route through.
              </p>
            )}
          </div>
        ))}

        <div className="ujp-mid-actions">
          <button
            type="button"
            className="ujp-add-stop-btn"
            onClick={addWaypoint}
            disabled={waypoints.length >= 4}
          >
            <Plus size={13} /> Add intermediate stop
          </button>
          <button
            type="button"
            className="journey-swap ujp-swap-inline"
            onClick={onSwap}
            aria-label="Swap origin and destination"
            title="Swap origin and destination"
          >
            <ArrowRightLeft size={14} /> Swap
          </button>
        </div>

        <NodePicker
          label="To"
          placeholder={`Search destination in ${city.name}`}
          value={destText}
          selected={Boolean(destination?.nodeKey || destination?.isUnmapped)}
          graph={graph}
          allowedModes={allowedModes}
          excludeKeys={excludeKeys}
          open={activeField === 'destination'}
          onFocus={() => setActiveField('destination')}
          onBlurOutside={() => setActiveField((c) => (c === 'destination' ? '' : c))}
          onQueryChange={(val) => {
            setDestText(val)
            if (destination) onDestinationChange(undefined)
          }}
          onSelect={(node) => {
            setDestText(node.name)
            onDestinationChange({
              id: 'destination',
              nodeKey: node.isConnected ? node.key : undefined,
              nodeId: node.isConnected ? node.id : undefined,
              label: node.name,
              isUnmapped: !node.isConnected,
            })
            setActiveField('')
          }}
          onClear={() => {
            setDestText('')
            onDestinationChange(undefined)
          }}
        />
      </div>

      {/* Departure time control (only when schedule-backed modes exist in the city) */}
      {hasSchedules && (
        <div className="metro-departure-bar ujp-departure-bar">
          <span className="metro-departure-label">
            <Clock3 size={13} aria-hidden="true" /> Depart
          </span>
          <div className="metro-departure-controls">
            <button
              type="button"
              className={`metro-preset-chip${departureTimeSec === null ? ' is-active' : ''}`}
              onClick={() => onDepartureTimeSecChange(null)}
            >
              Now
            </button>
            <button
              type="button"
              className={`metro-preset-chip${departureTimeSec === 32400 ? ' is-active' : ''}`}
              onClick={() => onDepartureTimeSecChange(32400)}
            >
              09:00
            </button>
            <input
              type="time"
              aria-label="Departure time"
              className="metro-time-input"
              value={secondsToInput(departureTimeSec)}
              onChange={(e) => onDepartureTimeSecChange(inputToSeconds(e.target.value))}
            />
          </div>
        </div>
      )}

      <button
        type="button"
        className="journey-submit"
        disabled={!canPlan}
        onClick={onPlanJourney}
      >
        {(searching || graphLoading) && (
          <RefreshCw className="journey-spinner" size={15} aria-hidden="true" />
        )}
        {searching
          ? loadingStatusText || 'Finding journeys…'
          : graphLoading
            ? 'Loading network…'
            : 'Find journeys'}
      </button>

      {/* Screen-reader announcement for search progress and results */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {searching
          ? loadingStatusText || 'Finding journeys'
          : searchResult?.status === 'ok'
            ? `${filteredOptions.length} journey option${filteredOptions.length === 1 ? '' : 's'} found for ${city.name}.`
            : searchResult && searchResult.status !== 'aborted'
              ? searchResult.message
              : ''}
      </div>

      {/* City-specific static/data-quality banner */}
      {!city.features.hasLiveBusTracking && (
        <div className="ujp-data-notice" role="status">
          <Info size={13} />
          <span>
            Live GPS tracking unavailable for {city.name}. Durations are approximate network-based
            estimates from static stop sequences{graph && !graph.hasRoadShapes ? ' (no road shapes or timetables)' : ''}.
          </span>
        </div>
      )}

      {/* Search error / empty / disconnected waypoint states */}
      {searchResult && searchResult.status !== 'ok' && searchResult.status !== 'aborted' && (
        <div className="metro-no-route-card ujp-status-card" role="status" aria-live="polite">
          <strong>
            {searchResult.status === 'disconnected_waypoint'
              ? 'Unmapped or disconnected stop'
              : searchResult.status === 'no_service'
                ? 'Service unavailable at this time'
                : searchResult.status === 'invalid_input'
                  ? 'Check journey stops'
                  : 'No valid route found'}
          </strong>
          <p>{searchResult.message}</p>
        </div>
      )}

      {/* Route comparison sort & filter controls */}
      {searchResult && searchResult.status === 'ok' && searchResult.options.length > 0 && (
        <div className="ujp-results-section" role="region" aria-label="Journey options">
          <div className="ujp-toolbar">
            <label className="ujp-select-wrap">
              <span>Sort</span>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as JourneySortBy)}
                aria-label="Sort journey options"
              >
                <option value="recommended">Recommended</option>
                <option value="duration">Fastest</option>
                <option value="transfers">Fewest transfers</option>
                <option value="walking">Least walking</option>
                <option value="stops">Fewest stops</option>
                {anyFareAvailable && <option value="fare">Lowest verified fare</option>}
              </select>
            </label>
            <label className="ujp-select-wrap">
              <span>Transfers</span>
              <select
                value={maxTransfersFilter === undefined ? 'any' : String(maxTransfersFilter)}
                onChange={(e) =>
                  setMaxTransfersFilter(e.target.value === 'any' ? undefined : Number(e.target.value))
                }
                aria-label="Filter by maximum transfers"
              >
                <option value="any">Any</option>
                <option value="0">Direct only</option>
                <option value="1">Up to 1</option>
                <option value="2">Up to 2</option>
              </select>
            </label>
            <label className="ujp-select-wrap">
              <span>Walk</span>
              <select
                value={maxWalkFilter === undefined ? 'any' : String(maxWalkFilter)}
                onChange={(e) =>
                  setMaxWalkFilter(e.target.value === 'any' ? undefined : Number(e.target.value))
                }
                aria-label="Filter by maximum walking distance"
              >
                <option value="any">Any</option>
                <option value="400">≤ 400 m</option>
                <option value="700">≤ 700 m</option>
              </select>
            </label>
          </div>

          {filteredOptions.length === 0 ? (
            <p className="journey-message" role="status">
              No journeys match the current transfer/walking filters. Try relaxing a filter.
            </p>
          ) : (
            <div className="metro-route-options ujp-options-list" role="radiogroup" aria-label="Journey alternatives">
              {filteredOptions.map((opt) => {
                const isSelected = selectedJourney?.id === opt.id
                const pill = freshnessPillLabel(opt.freshnessState, opt.hasLiveData, opt.hasScheduleData)
                const updatedLabel = formatTimestampShort(opt.lastUpdatedAtMs)
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    className={`metro-route-card ujp-option-card${isSelected ? ' is-selected' : ''}`}
                    onClick={() => onSelectJourney(opt)}
                  >
                    <div className="metro-route-card-top">
                      <span className="metro-route-category">{opt.label}</span>
                      <strong className="metro-route-duration">
                        {opt.isApproximate ? '~' : ''}
                        {formatJourneyDuration(opt.totalDurationSec)}
                        <span className={`ujp-fresh-pill is-${pill.toLowerCase().replace(/[^a-z]/g, '')}`}>
                          {pill}
                        </span>
                      </strong>
                    </div>

                    <div className="metro-route-lines-row ujp-legs-row">
                      {opt.legs.map((leg, idx) => (
                        <span key={leg.id} className="metro-route-line-chip">
                          {idx > 0 && <span className="metro-route-arrow">→</span>}
                          <span
                            className={`ujp-leg-chip${leg.mode === 'walk' ? ' is-walk' : ''}`}
                            style={
                              leg.mode === 'walk'
                                ? undefined
                                : { backgroundColor: leg.operatorColor, color: '#ffffff' }
                            }
                            title={
                              leg.mode === 'walk'
                                ? `Walk ${formatJourneyDistance(leg.distanceMeters)}`
                                : `${leg.operatorShortName} ${leg.routeNumber ?? ''}`
                            }
                          >
                            <ModeIcon mode={leg.mode} size={11} />
                            <span>
                              {leg.mode === 'walk'
                                ? formatJourneyDistance(leg.distanceMeters)
                                : leg.routeNumber ?? leg.operatorShortName}
                            </span>
                          </span>
                        </span>
                      ))}
                    </div>

                    <div className="metro-route-card-meta ujp-option-meta">
                      <span>
                        {opt.transferCount === 0
                          ? 'Direct'
                          : `${opt.transferCount} transfer${opt.transferCount > 1 ? 's' : ''}`}
                      </span>
                      <span>·</span>
                      <span>{opt.stopCount} stops</span>
                      {opt.walkDistanceMeters > 0 && (
                        <>
                          <span>·</span>
                          <span>Walk {formatJourneyDistance(opt.walkDistanceMeters)}</span>
                        </>
                      )}
                      {opt.departureSec !== undefined && opt.arrivalSec !== undefined && (
                        <>
                          <span>·</span>
                          <span>
                            {formatJourneyClockTime(opt.departureSec)}–{formatJourneyClockTime(opt.arrivalSec)}
                          </span>
                        </>
                      )}
                    </div>

                    <div className="ujp-option-footer">
                      <span className={`ujp-reliability is-${opt.reliability}`}>
                        {reliabilityLabel(opt.reliability)}
                      </span>
                      <span className="ujp-fare-tag">
                        {opt.fare.available && opt.fare.totalFareInr !== undefined
                          ? `₹${opt.fare.totalFareInr}`
                          : opt.fare.hasPartialFare && opt.fare.verifiedLegsTotalInr !== undefined
                            ? `₹${opt.fare.verifiedLegsTotalInr}+ (partial)`
                            : 'Fare unavailable'}
                      </span>
                      {updatedLabel && opt.hasLiveData && (
                        <span className="ujp-updated-at">Upd. {updatedLabel}</span>
                      )}
                    </div>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* Selected journey details */}
      {selectedJourney && (
        <div className="metro-journey-details ujp-details">
          <div className="metro-journey-summary-grid ujp-summary-grid">
            <div>
              <span>Total</span>
              <strong>
                {selectedJourney.isApproximate ? '~' : ''}
                {formatJourneyDuration(selectedJourney.totalDurationSec)}
              </strong>
            </div>
            <div>
              <span>Transfers</span>
              <strong>
                {selectedJourney.transferCount === 0 ? 'Direct' : selectedJourney.transferCount}
              </strong>
            </div>
            <div>
              <span>Walk</span>
              <strong>
                {selectedJourney.walkDistanceMeters > 0
                  ? formatJourneyDistance(selectedJourney.walkDistanceMeters)
                  : 'None'}
              </strong>
            </div>
            <div>
              <span>Stops</span>
              <strong>{selectedJourney.stopCount}</strong>
            </div>
          </div>

          <div className="ujp-actions-row">
            <button
              type="button"
              className={`secondary-button${followActive ? ' is-active' : ''}`}
              onClick={onToggleFollow}
              aria-pressed={followActive}
            >
              <LocateFixed size={14} />
              {followActive ? 'Stop following' : 'Follow journey on map'}
            </button>
          </div>

          {/* Per-leg breakdown and transfer instructions */}
          <div className="metro-legs-list ujp-legs-list">
            {selectedJourney.legs.map((leg) => {
              const isExpanded = expandedLegId === leg.id
              const transferAfter = selectedJourney.transfers.find(
                (t) => t.afterLegIndex === leg.index,
              )
              return (
                <div key={leg.id} className="metro-leg-block">
                  <div className={`metro-leg-card ujp-leg-card${leg.mode === 'walk' ? ' is-walk' : ''}`}>
                    <div className="metro-leg-head">
                      <span
                        className={`ujp-leg-badge${leg.mode === 'walk' ? ' is-walk' : ''}`}
                        style={
                          leg.mode === 'walk'
                            ? undefined
                            : { backgroundColor: leg.operatorColor, color: '#ffffff' }
                        }
                      >
                        <ModeIcon mode={leg.mode} size={12} />
                        <span>{leg.mode === 'walk' ? 'Walk' : leg.routeNumber ?? leg.operatorShortName}</span>
                      </span>
                      <div className="metro-leg-title">
                        <strong>
                          {leg.mode === 'walk'
                            ? `Walk ${formatJourneyDistance(leg.distanceMeters)}`
                            : `${leg.operatorShortName} · ${leg.routeName || leg.routeNumber}`}
                        </strong>
                        <small>
                          {leg.mode === 'walk'
                            ? `${formatJourneyDuration(leg.durationSec)} est.`
                            : `${leg.headsign ? `Towards ${leg.headsign} · ` : ''}${leg.stopCount} stops · ${formatJourneyDuration(leg.durationSec)}${leg.isDurationEstimated ? ' est.' : ''}`}
                        </small>
                      </div>
                      {leg.mode !== 'walk' && (
                        <button
                          type="button"
                          className="metro-leg-expand"
                          onClick={() => setExpandedLegId(isExpanded ? '' : leg.id)}
                          aria-expanded={isExpanded}
                          aria-label={`${isExpanded ? 'Hide' : 'Show'} stop timeline for ${leg.routeNumber ?? leg.operatorShortName}`}
                        >
                          {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                        </button>
                      )}
                    </div>

                    <div className="metro-leg-endpoints">
                      <button type="button" onClick={() => onInspectNode?.(leg.boardStop)}>
                        <strong>{leg.boardStop.name}</strong>
                        <span>
                          {leg.departureSec !== undefined
                            ? `${formatJourneyClockTime(leg.departureSec)} ${leg.isScheduleExact ? 'sched.' : 'est.'}`
                            : 'Board'}
                        </span>
                      </button>
                      <button type="button" onClick={() => onInspectNode?.(leg.alightStop)}>
                        <strong>{leg.alightStop.name}</strong>
                        <span>
                          {leg.arrivalSec !== undefined
                            ? formatJourneyClockTime(leg.arrivalSec)
                            : 'Alight'}
                        </span>
                      </button>
                    </div>

                    <div className="ujp-leg-provenance">
                      <span className="ujp-prov-chip">{legProvenanceLabel(leg)}</span>
                      <span>{formatJourneyDistance(leg.distanceMeters)}</span>
                      {leg.geometrySource === 'stop_sequence' && (
                        <span className="ujp-geom-note">Stop-sequence path</span>
                      )}
                      {leg.liveVehicleCount !== undefined && leg.liveVehicleCount > 0 && (
                        <span className="ujp-live-chip">
                          {leg.liveVehicleCount} live
                        </span>
                      )}
                      {leg.frequencyHeadwaySec && (
                        <span>~every {Math.round(leg.frequencyHeadwaySec / 60)} min</span>
                      )}
                    </div>

                    {isExpanded && leg.mode !== 'walk' && (
                      <ol className="metro-leg-station-list ujp-stop-timeline">
                        {leg.stops.map((stop, sIdx) => (
                          <li key={`${leg.id}-${stop.key}-${sIdx}`}>
                            <button type="button" onClick={() => onInspectNode?.(stop)}>
                              <span
                                className="metro-leg-dot"
                                style={{ borderColor: leg.operatorColor }}
                              />
                              <span>{stop.name}</span>
                            </button>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>

                  {transferAfter && (
                    <div className="metro-interchange-callout ujp-transfer-card">
                      <RouteIcon size={13} aria-hidden="true" />
                      <div>
                        <strong>
                          Transfer · {transferAfter.interchangeLabel ?? transferAfter.alightStop.name}
                        </strong>
                        <small>
                          {transferAfter.alightStop.name} → {transferAfter.boardStop.name}
                          {transferAfter.walkDistanceMeters !== undefined && transferAfter.walkDistanceMeters > 0
                            ? ` · Walk ${formatJourneyDistance(transferAfter.walkDistanceMeters)}`
                            : ''}
                          {` · ~${formatJourneyDuration(transferAfter.walkDurationSec)} move`}
                          {transferAfter.isWaitTimeKnown && transferAfter.waitDurationSec !== undefined
                            ? ` · ${formatJourneyDuration(transferAfter.waitDurationSec)} wait (${transferAfter.isOfficialRule ? 'schedule' : 'est.'})`
                            : ' · Wait time unknown (no timetable)'}
                        </small>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          {/* Transparent fare summary */}
          <div className="ujp-fare-box">
            <div className="ujp-fare-box-head">
              <ShieldCheck size={14} aria-hidden="true" />
              <strong>Fare information</strong>
              <span className="ujp-fare-total">
                {selectedJourney.fare.available && selectedJourney.fare.totalFareInr !== undefined
                  ? `₹${selectedJourney.fare.totalFareInr}`
                  : selectedJourney.fare.hasPartialFare && selectedJourney.fare.verifiedLegsTotalInr !== undefined
                    ? `₹${selectedJourney.fare.verifiedLegsTotalInr} partial`
                    : 'Unavailable'}
              </span>
            </div>
            <p>{selectedJourney.fare.note}</p>
            {selectedJourney.fare.legs.length > 0 && (
              <ul className="ujp-fare-leg-list">
                {selectedJourney.fare.legs.map((fl) => (
                  <li key={fl.legId}>
                    <span>
                      {formatModeName(fl.mode)} {fl.routeNumber ?? ''}
                    </span>
                    <strong>
                      {fl.available && fl.fareInr !== undefined
                        ? `₹${fl.fareInr} (${fl.productName ?? 'Verified'})`
                        : 'Not available'}
                    </strong>
                  </li>
                ))}
              </ul>
            )}
            {selectedJourney.fare.disclaimer && (
              <small className="ujp-fare-disclaimer">{selectedJourney.fare.disclaimer}</small>
            )}
          </div>

          {/* Collapsible data quality & limitations */}
          {selectedJourney.limitations.length > 0 && (
            <div className="ujp-limitations-box">
              <button
                type="button"
                className="ujp-limitations-toggle"
                aria-expanded={showLimitations}
                onClick={() => setShowLimitations((v) => !v)}
              >
                <Info size={13} aria-hidden="true" />
                <span>Data quality & limitations ({selectedJourney.limitations.length})</span>
                {showLimitations ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>
              {showLimitations && (
                <ul>
                  {selectedJourney.limitations.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
