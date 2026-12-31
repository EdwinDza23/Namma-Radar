import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Building2,
  BusFront,
  Clock,
  Landmark,
  Loader2,
  LocateFixed,
  MapPin,
  Milestone,
  RotateCw,
  Search,
  TrainFront,
  X,
} from 'lucide-react'
import {
  clearRecentSearches,
  DEFAULT_BENGALURU_BIAS,
  loadRecentSearches,
  mergeAndRankSuggestions,
  OSM_PLACE_ATTRIBUTION,
  recentEntryToSuggestion,
  removeRecentSearch,
  saveRecentSearch,
  searchPlaces,
  splitHighlightParts,
  type PlaceSearchLocationBias,
  type PlaceSuggestion,
  type PlaceSuggestionKind,
  type RecentSearchEntry,
} from '../core/search/place-search'

export type PlaceSearchScope = 'all' | 'places' | 'transit'

export type PlaceSearchBoxProps = {
  value: string
  onChange: (value: string) => void
  onSelect: (suggestion: PlaceSuggestion) => void
  onClear?: () => void
  onLocate?: () => void
  /** Local transit suggestions (already computed by existing BMTC/Metro helpers). */
  localSuggestions?: readonly PlaceSuggestion[]
  /** Active city center used to bias Photon/Nominatim results. */
  locationBias?: PlaceSearchLocationBias
  placeholder?: string
  ariaLabel?: string
  inputRef?: React.RefObject<HTMLInputElement | null>
  /** Optional preset tabs (e.g. "All", "Places", "Bus/Metro"). */
  showScopeTabs?: boolean
  defaultScope?: PlaceSearchScope
  transitTabLabel?: string
  className?: string
}

const DEBOUNCE_MS = 250
const MIN_REMOTE_QUERY_LEN = 2

function SuggestionIcon({
  kind,
  source,
  color,
}: {
  kind: PlaceSuggestionKind
  source?: PlaceSuggestion['source']
  color?: string
}) {
  if (source === 'recent') {
    return (
      <span className="ps-icon ps-icon-recent" aria-hidden="true">
        <Clock size={15} />
      </span>
    )
  }
  switch (kind) {
    case 'metro_station':
    case 'metro_line':
      return (
        <span
          className="ps-icon ps-icon-metro"
          style={color ? { backgroundColor: `${color}1f`, color } : undefined}
          aria-hidden="true"
        >
          <TrainFront size={15} />
        </span>
      )
    case 'bus_stop':
    case 'bus_route':
      return (
        <span className="ps-icon ps-icon-bus" aria-hidden="true">
          <BusFront size={15} />
        </span>
      )
    case 'road':
      return (
        <span className="ps-icon ps-icon-road" aria-hidden="true">
          <Milestone size={15} />
        </span>
      )
    case 'landmark':
      return (
        <span className="ps-icon ps-icon-landmark" aria-hidden="true">
          <Landmark size={15} />
        </span>
      )
    case 'address':
    case 'poi':
      return (
        <span className="ps-icon ps-icon-poi" aria-hidden="true">
          <Building2 size={15} />
        </span>
      )
    case 'locality':
    default:
      return (
        <span className="ps-icon ps-icon-pin" aria-hidden="true">
          <MapPin size={15} />
        </span>
      )
  }
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const parts = splitHighlightParts(text, query)
  return (
    <>
      {parts.map((part, idx) =>
        part.match ? (
          <strong key={idx} className="ps-match">
            {part.text}
          </strong>
        ) : (
          <span key={idx}>{part.text}</span>
        ),
      )}
    </>
  )
}

function kindBadgeLabel(suggestion: PlaceSuggestion): string | undefined {
  if (suggestion.badge) return suggestion.badge
  if (suggestion.source === 'local') {
    if (suggestion.kind === 'metro_station') return 'Metro'
    if (suggestion.kind === 'metro_line') return 'Line'
    if (suggestion.kind === 'bus_stop') return 'Stop'
  }
  return undefined
}

export function PlaceSearchBox({
  value,
  onChange,
  onSelect,
  onClear,
  onLocate,
  localSuggestions = [],
  locationBias = DEFAULT_BENGALURU_BIAS,
  placeholder = 'Search place, area, metro or bus',
  ariaLabel = 'Search places, localities, landmarks, metro stations, or bus routes',
  inputRef,
  showScopeTabs = true,
  defaultScope = 'all',
  transitTabLabel = 'Transit',
  className = '',
}: PlaceSearchBoxProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const internalInputRef = useRef<HTMLInputElement>(null)
  const resolvedInputRef = inputRef ?? internalInputRef
  const listId = useId()
  const cityName = locationBias.cityName ?? DEFAULT_BENGALURU_BIAS.cityName

  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState<PlaceSearchScope>(defaultScope)
  const [remoteSuggestions, setRemoteSuggestions] = useState<PlaceSuggestion[]>([])
  const [attribution, setAttribution] = useState(OSM_PLACE_ATTRIBUTION)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [activeIndex, setActiveIndex] = useState(-1)
  const [recentSearches, setRecentSearches] = useState<RecentSearchEntry[]>(() =>
    loadRecentSearches(cityName),
  )
  const [retryToken, setRetryToken] = useState(0)

  const abortRef = useRef<AbortController | null>(null)
  const trimmed = value.trim()

  // Close popover when clicking outside
  useEffect(() => {
    if (!open) return
    const handlePointer = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    window.addEventListener('pointerdown', handlePointer)
    return () => window.removeEventListener('pointerdown', handlePointer)
  }, [open])

  // Keep active row scrolled into view when navigating with keyboard
  useEffect(() => {
    if (activeIndex < 0 || !open) return
    const el = document.getElementById(`${listId}-option-${activeIndex}`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, listId, open])

  // Debounced remote place autocomplete
  useEffect(() => {
    abortRef.current?.abort()
    abortRef.current = null

    if (trimmed.length < MIN_REMOTE_QUERY_LEN || scope === 'transit') {
      setRemoteSuggestions([])
      setLoading(false)
      setError('')
      return
    }

    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    setError('')

    const timer = window.setTimeout(async () => {
      try {
        const result = await searchPlaces(trimmed, locationBias, {
          signal: controller.signal,
          limit: 10,
          allowFallback: false,
        })
        if (controller.signal.aborted) return
        setRemoteSuggestions(result.suggestions)
        setAttribution(result.attribution)
        setError('')
      } catch (err) {
        if (controller.signal.aborted) return
        setRemoteSuggestions([])
        setError(
          err instanceof Error && err.message
            ? 'Could not load place suggestions right now.'
            : 'Network error while searching places.',
        )
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false)
        }
      }
    }, DEBOUNCE_MS)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [locationBias, retryToken, scope, trimmed])

  // Reset highlighted index when query or scope changes
  useEffect(() => {
    setActiveIndex(-1)
  }, [trimmed, scope])

  const displayedSuggestions = useMemo<PlaceSuggestion[]>(() => {
    if (!trimmed) {
      if (scope === 'transit') return localSuggestions.slice(0, 8)
      return recentSearches.map(recentEntryToSuggestion)
    }

    if (scope === 'places') {
      const localPlaces = localSuggestions.filter(
        (s) => s.kind !== 'bus_route' && s.kind !== 'metro_line',
      )
      return mergeAndRankSuggestions([localPlaces, remoteSuggestions], 12)
    }

    if (scope === 'transit') {
      return localSuggestions.slice(0, 14)
    }

    // "All" mode: smartly interleave local transit + real-time place autocomplete
    return mergeAndRankSuggestions([localSuggestions, remoteSuggestions], 12)
  }, [localSuggestions, recentSearches, remoteSuggestions, scope, trimmed])

  const handleSelectSuggestion = useCallback(
    (suggestion: PlaceSuggestion) => {
      const nextRecent = saveRecentSearch(suggestion, cityName)
      setRecentSearches(nextRecent)
      onChange(suggestion.primaryText)
      setOpen(false)
      setActiveIndex(-1)
      onSelect(suggestion)
    },
    [cityName, onChange, onSelect],
  )

  const handleSubmitEnter = useCallback(async () => {
    // 1. Select highlighted item if navigating with arrows
    if (activeIndex >= 0 && displayedSuggestions[activeIndex]) {
      handleSelectSuggestion(displayedSuggestions[activeIndex]!)
      return
    }
    // 2. Otherwise pick the top available match
    if (displayedSuggestions[0]) {
      handleSelectSuggestion(displayedSuggestions[0]!)
      return
    }
    // 3. Explicit Enter with no suggestions yet: run fallback search (Photon + Nominatim)
    if (trimmed.length < 2) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    setError('')
    setOpen(true)
    try {
      const result = await searchPlaces(trimmed, locationBias, {
        signal: controller.signal,
        limit: 8,
        allowFallback: true,
      })
      if (controller.signal.aborted) return
      setRemoteSuggestions(result.suggestions)
      setAttribution(result.attribution)
      if (result.suggestions[0]) {
        handleSelectSuggestion(result.suggestions[0])
      } else {
        setError('')
      }
    } catch {
      if (!controller.signal.aborted) {
        setError('Could not complete search. Check your connection and try again.')
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [activeIndex, displayedSuggestions, handleSelectSuggestion, locationBias, trimmed])

  const handleClear = useCallback(() => {
    abortRef.current?.abort()
    onChange('')
    setRemoteSuggestions([])
    setError('')
    setActiveIndex(-1)
    onClear?.()
    resolvedInputRef.current?.focus()
  }, [onChange, onClear, resolvedInputRef])

  const handleRemoveRecent = useCallback((event: React.MouseEvent, id: string) => {
    event.stopPropagation()
    setRecentSearches(removeRecentSearch(id, cityName))
  }, [cityName])

  const handleClearAllRecent = useCallback(() => {
    clearRecentSearches(cityName)
    setRecentSearches([])
  }, [cityName])

  const showingRecent = !trimmed && scope !== 'transit' && recentSearches.length > 0
  const showEmpty =
    open &&
    !loading &&
    !error &&
    displayedSuggestions.length === 0 &&
    (trimmed.length > 0 || scope === 'transit')

  return (
    <div
      ref={wrapRef}
      className={`search-wrap place-search-wrap${open ? ' is-open' : ''}${className ? ` ${className}` : ''}`}
    >
      <Search className="search-icon" size={17} aria-hidden="true" />
      <input
        ref={resolvedInputRef}
        type="text"
        role="combobox"
        aria-label={ariaLabel}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={
          open && activeIndex >= 0 ? `${listId}-option-${activeIndex}` : undefined
        }
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={value}
        onChange={(event) => {
          onChange(event.target.value)
          setOpen(true)
        }}
        onFocus={() => {
          setRecentSearches(loadRecentSearches(cityName))
          setOpen(true)
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            if (!open) {
              setOpen(true)
              return
            }
            setActiveIndex((prev) =>
              displayedSuggestions.length === 0
                ? -1
                : prev < displayedSuggestions.length - 1
                  ? prev + 1
                  : 0,
            )
          } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            if (!open) {
              setOpen(true)
              return
            }
            setActiveIndex((prev) =>
              displayedSuggestions.length === 0
                ? -1
                : prev > 0
                  ? prev - 1
                  : displayedSuggestions.length - 1,
            )
          } else if (event.key === 'Enter') {
            event.preventDefault()
            void handleSubmitEnter()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            if (open) setOpen(false)
            else if (value) handleClear()
          }
        }}
      />

      {loading && (
        <span className="ps-spinner" aria-label="Searching places">
          <Loader2 size={15} className="spin" />
        </span>
      )}

      {value && (
        <button
          type="button"
          className="search-clear"
          onClick={handleClear}
          aria-label="Clear search"
          title="Clear search"
        >
          <X size={15} />
        </button>
      )}

      {onLocate && (
        <button
          type="button"
          className="locate-button"
          onClick={onLocate}
          title="Use my location"
          aria-label="Use my location"
        >
          <LocateFixed size={17} />
        </button>
      )}

      {open && (
        <div className="search-popover ps-popover" role="presentation">
          {showScopeTabs && (
            <div className="search-tabs ps-tabs" role="tablist" aria-label="Search scope">
              <button
                type="button"
                role="tab"
                aria-selected={scope === 'all'}
                className={scope === 'all' ? 'active' : ''}
                onClick={() => setScope('all')}
              >
                All
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={scope === 'places'}
                className={scope === 'places' ? 'active' : ''}
                onClick={() => setScope('places')}
              >
                <MapPin size={13} /> Places
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={scope === 'transit'}
                className={scope === 'transit' ? 'active' : ''}
                onClick={() => setScope('transit')}
              >
                <BusFront size={13} /> {transitTabLabel}
              </button>
            </div>
          )}

          {showingRecent && (
            <div className="ps-section-header">
              <span>Recent searches</span>
              <button type="button" onClick={handleClearAllRecent}>
                Clear all
              </button>
            </div>
          )}

          <div
            id={listId}
            role="listbox"
            aria-label="Search suggestions"
            className="search-results ps-results"
          >
            {displayedSuggestions.map((suggestion, index) => {
              const isActive = index === activeIndex
              const badge = kindBadgeLabel(suggestion)
              return (
                <div
                  key={`${suggestion.source}:${suggestion.id}`}
                  id={`${listId}-option-${index}`}
                  role="option"
                  aria-selected={isActive}
                  className={`ps-row${isActive ? ' is-active' : ''}`}
                  onMouseEnter={() => setActiveIndex(index)}
                  onMouseDown={(event) => {
                    // Prevent input blur before click registers
                    event.preventDefault()
                  }}
                  onClick={() => handleSelectSuggestion(suggestion)}
                >
                  <SuggestionIcon
                    kind={suggestion.kind}
                    source={suggestion.source}
                    color={suggestion.color}
                  />
                  <div className="ps-copy">
                    <div className="ps-primary-line">
                      <span className="ps-primary">
                        {suggestion.source === 'recent' ? (
                          suggestion.primaryText
                        ) : (
                          <HighlightedText text={suggestion.primaryText} query={trimmed} />
                        )}
                      </span>
                      {badge && (
                        <span
                          className={`ps-badge${suggestion.kind === 'bus_route' ? ' is-route' : ''}${suggestion.kind === 'metro_line' || suggestion.kind === 'metro_station' ? ' is-metro' : ''}`}
                          style={
                            suggestion.color
                              ? {
                                  backgroundColor: `${suggestion.color}1a`,
                                  color: suggestion.color,
                                  borderColor: `${suggestion.color}33`,
                                }
                              : undefined
                          }
                        >
                          {badge}
                        </span>
                      )}
                    </div>
                    <span className="ps-secondary">{suggestion.secondaryText}</span>
                  </div>
                  {suggestion.meta && <span className="ps-meta">{suggestion.meta}</span>}
                  {suggestion.source === 'recent' && (
                    <button
                      type="button"
                      className="ps-remove-recent"
                      aria-label={`Remove ${suggestion.primaryText} from recent searches`}
                      onClick={(event) => handleRemoveRecent(event, suggestion.id)}
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              )
            })}

            {loading && displayedSuggestions.length === 0 && (
              <div className="ps-skeleton-list" aria-live="polite">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="ps-skeleton-row">
                    <span className="ps-skeleton-icon" />
                    <span className="ps-skeleton-lines">
                      <span className="ps-skeleton-line wide" />
                      <span className="ps-skeleton-line narrow" />
                    </span>
                  </div>
                ))}
              </div>
            )}

            {error && displayedSuggestions.length === 0 && (
              <div className="ps-state ps-error" role="alert">
                <span>{error}</span>
                <button
                  type="button"
                  className="ps-retry-btn"
                  onClick={() => setRetryToken((t) => t + 1)}
                >
                  <RotateCw size={13} /> Retry
                </button>
              </div>
            )}

            {error && displayedSuggestions.length > 0 && (
              <div className="ps-inline-note" role="status">
                <span>Showing local transit matches · {error}</span>
              </div>
            )}

            {showEmpty && (
              <div className="ps-state">
                <strong>No places found</strong>
                <span>
                  Try a locality, road, landmark, station, or bus number in {cityName} or India.
                </span>
              </div>
            )}

            {!trimmed && scope !== 'transit' && recentSearches.length === 0 && (
              <div className="ps-state ps-hint">
                <span>Search localities, landmarks, stations or roads in {cityName}.</span>
              </div>
            )}
          </div>

          {(remoteSuggestions.length > 0 || (trimmed.length >= MIN_REMOTE_QUERY_LEN && scope !== 'transit')) && (
            <div className="ps-footer">
              <span>{attribution}</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
