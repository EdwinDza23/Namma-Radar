import { useEffect, useMemo, useRef } from 'react'
import { PlaceSearchBox } from '../../../components/PlaceSearchBox'
import type { PlaceSearchLocationBias, PlaceSuggestion } from '../../../core/search/place-search'
import { ArrowUpRight, MapPin, RefreshCw, X } from 'lucide-react'
import { distanceMeters } from '../../../core/geo.ts'
import {
  getInterchangeMetroStations,
  getLineStatusLabel,
  isLineVisible,
  matchesMetroNetworkFilter,
  searchMetroLines,
  searchMetroStations,
} from '../metro-network'
import type { FareCatalogMetadata, GtfsFaresSnapshot, MetroFareCatalog } from '../metro-fare.types'
import type { MetroJourneyOption } from '../metro-routing'
import type { MetroTrackingState } from '../metro-tracking'
import type {
  MetroLine,
  MetroNetworkFilterCategory,
  MetroNetworkSnapshot,
  MetroScheduleSnapshot,
} from '../metro.types'
import type { MetroLiveFleetSnapshot } from '../metro-live'
import { MetroFleetStatusStrip } from './metro-fleet-panel'
import { MetroLineDetail } from './metro-line-detail'
import { MetroPlanner } from './metro-planner'
import { MetroStationDetail } from './metro-station-detail'
import { MetroLegend, MetroLineSwatch, MetroStatusBadge } from './metro-status-ui'

type Props = {
  network?: MetroNetworkSnapshot
  schedules?: MetroScheduleSnapshot
  schedulesLoading: boolean
  schedulesError: string
  fareCatalog?: MetroFareCatalog
  gtfsFares?: GtfsFaresSnapshot
  fareMetadata?: FareCatalogMetadata
  faresLoading: boolean
  faresError: string
  displayLines: MetroLine[]
  loading: boolean
  error: string
  query: string
  searchTab: 'lines' | 'stations'
  showResults: boolean
  selectedLineId: string
  selectedDirection: string
  selectedStationId: string
  originStationId: string
  destinationStationId: string
  selectedJourney?: MetroJourneyOption
  departureTimeSec: number | null
  fareCategory: string
  passengerCount: number
  followActive: boolean
  trackingState?: MetroTrackingState
  trackingPaused: boolean
  playbackSpeed: 1 | 2 | 4
  webglFallbackNotice?: string
  activeFilters: MetroNetworkFilterCategory[]
  location?: { lat: number; lon: number }
  locationError?: string
  onDismissLocationError?: () => void
  onQueryChange: (query: string) => void
  onSearchTabChange: (tab: 'lines' | 'stations') => void
  onShowResultsChange: (show: boolean) => void
  onSelectLine: (lineId: string) => void
  onSelectDirection: (direction: string) => void
  onSelectStation: (stationId: string) => void
  onOriginChange: (stationId: string) => void
  onDestinationChange: (stationId: string) => void
  onSwapStations: () => void
  onSelectJourney: (journey: MetroJourneyOption | undefined) => void
  onDepartureTimeSecChange: (timeSec: number | null) => void
  onFareCategoryChange: (code: string) => void
  onPassengerCountChange: (count: number) => void
  onToggleFollow: () => void
  onStartRide3D: () => void
  onTogglePauseFollow: () => void
  onPlaybackSpeedChange: (speed: 1 | 2 | 4) => void
  onSeekTracking: (timeSec: number) => void
  onRestartTracking: () => void
  onPlanFromStation: (stationId: string) => void
  onPlanToStation: (stationId: string) => void
  onClearSelection: () => void
  onResetFilters: () => void
  onLocate: () => void
  locationBias?: PlaceSearchLocationBias
  onSelectPlace?: (suggestion: PlaceSuggestion) => void
  onClearPlace?: () => void
  onRetryLoad: () => void
  onRetrySchedules: () => void
  onRetryFares: () => void
  fleetSnapshot?: MetroLiveFleetSnapshot
  fleetLoading?: boolean
  fleetError?: string
  fleetStale?: boolean
  onRetryFleet?: () => void
  onSelectFirstTrain?: () => void
}

export function MetroSidebar({
  network,
  schedules,
  schedulesLoading,
  schedulesError,
  fareCatalog,
  gtfsFares,
  fareMetadata,
  faresLoading,
  faresError,
  displayLines,
  loading,
  error,
  query,
  searchTab: _searchTab,
  showResults,
  selectedLineId,
  selectedDirection,
  selectedStationId,
  originStationId,
  destinationStationId,
  selectedJourney,
  departureTimeSec,
  fareCategory,
  passengerCount,
  followActive,
  trackingState,
  trackingPaused,
  playbackSpeed,
  webglFallbackNotice,
  activeFilters,
  location,
  locationError,
  onDismissLocationError,
  onQueryChange,
  onSearchTabChange: _onSearchTabChange,
  onShowResultsChange,
  onSelectLine,
  onSelectDirection,
  onSelectStation,
  onOriginChange,
  onDestinationChange,
  onSwapStations,
  onSelectJourney,
  onDepartureTimeSecChange,
  onFareCategoryChange,
  onPassengerCountChange,
  onToggleFollow,
  onStartRide3D,
  onTogglePauseFollow,
  onPlaybackSpeedChange,
  onSeekTracking,
  onRestartTracking,
  onPlanFromStation,
  onPlanToStation,
  onClearSelection,
  onResetFilters,
  onLocate,
  locationBias,
  onSelectPlace,
  onClearPlace,
  onRetryLoad,
  onRetrySchedules,
  onRetryFares,
  fleetSnapshot,
  fleetLoading = false,
  fleetError = '',
  fleetStale = false,
  onRetryFleet,
  onSelectFirstTrain,
}: Props) {
  const searchWrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!showResults) return
    const handlePointer = (event: PointerEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(event.target as Node)) {
        onShowResultsChange(false)
      }
    }
    window.addEventListener('pointerdown', handlePointer)
    return () => window.removeEventListener('pointerdown', handlePointer)
  }, [onShowResultsChange, showResults])

  const linesById = useMemo(
    () => new Map(displayLines.map((line) => [line.id, line])),
    [displayLines],
  )
  const stationsById = useMemo(
    () => new Map((network?.stations ?? []).map((station) => [station.id, station])),
    [network?.stations],
  )
  const selectedLine = selectedLineId ? linesById.get(selectedLineId) : undefined
  const selectedStation = selectedStationId ? stationsById.get(selectedStationId) : undefined

  const matchedLines = useMemo(
    () => searchMetroLines(displayLines, query, 20),
    [displayLines, query],
  )
  const matchedStations = useMemo(
    () => (network ? searchMetroStations(network, query, { journeyOnly: false, limit: 25 }) : []),
    [network, query],
  )

  const filteredLines = useMemo(
    () =>
      displayLines.filter(
        (line) => isLineVisible(line) && matchesMetroNetworkFilter(line.status, activeFilters),
      ),
    [activeFilters, displayLines],
  )
  const interchanges = useMemo(
    () => (network ? getInterchangeMetroStations(network) : []),
    [network],
  )
  const nearbyStations = useMemo(
    () =>
      location && network
        ? network.stations
            .filter((station) => station.isVisible)
            .map((station) => ({
              station,
              distance: distanceMeters(location.lat, location.lon, station.lat, station.lon),
            }))
            .filter((item) => item.distance <= 3500)
            .sort((a, b) => a.distance - b.distance)
            .slice(0, 5)
        : [],
    [location, network],
  )

  const metroLocalSuggestions = useMemo<PlaceSuggestion[]>(() => {
    const q = query.trim()
    if (!q) return []
    const qLower = q.toLocaleLowerCase()
    const items: PlaceSuggestion[] = []
    for (const station of matchedStations.slice(0, 8)) {
      const lineNames = station.lineIds.map((id) => linesById.get(id)?.name ?? id).join(' · ')
      const firstColor = linesById.get(station.lineIds[0] ?? '')?.color
      const nameLower = station.name.toLocaleLowerCase()
      const rank = nameLower === qLower ? -26 : nameLower.startsWith(qLower) ? -16 : 4
      items.push({
        id: `local:metro_station:${station.id}`,
        kind: 'metro_station',
        source: 'local',
        primaryText: station.name,
        secondaryText: `${lineNames || 'Namma Metro'}${station.isInterchange ? ' · Interchange' : ''}`,
        lat: station.lat,
        lon: station.lon,
        zoom: 16,
        metroStationId: station.id,
        color: firstColor,
        inActiveCity: true,
        rankScore: rank,
      })
    }
    for (const line of matchedLines.slice(0, 4)) {
      const nameLower = line.name.toLocaleLowerCase()
      const rank = nameLower.startsWith(qLower) ? -14 : 10
      items.push({
        id: `local:metro_line:${line.id}`,
        kind: 'metro_line',
        source: 'local',
        primaryText: line.name,
        secondaryText: `${getLineStatusLabel(line.status)}${line.verifiedStationCount != null ? ` · ${line.verifiedStationCount} stations` : ''}`,
        metroLineId: line.id,
        badge: line.shortName,
        color: line.color,
        inActiveCity: true,
        rankScore: rank,
      })
    }
    return items
  }, [linesById, matchedLines, matchedStations, query])

  return (
    <>
      <PlaceSearchBox
        value={query}
        onChange={onQueryChange}
        onSelect={(suggestion) => {
          if (onSelectPlace) {
            onSelectPlace(suggestion)
            return
          }
          if (suggestion.metroLineId) onSelectLine(suggestion.metroLineId)
          else if (suggestion.metroStationId) onSelectStation(suggestion.metroStationId)
        }}
        onClear={onClearPlace}
        onLocate={onLocate}
        localSuggestions={metroLocalSuggestions}
        locationBias={locationBias}
        placeholder="Search place, metro line or station"
        ariaLabel="Search places, Namma Metro lines, or stations"
        transitTabLabel="Metro"
      />

      <div className="feed-strip metro-feed-strip">
        <span className={`feed-indicator ${error ? 'offline' : network ? 'on' : 'pending'}`} />
        <span className="feed-copy">
          <strong>
            {error
              ? 'Metro data unavailable'
              : loading
                ? 'Loading Namma Metro…'
                : 'Namma Metro network'}
          </strong>
          <small>
            {error
              ? error
              : network
                ? `${network.counts.lines} GTFS lines · ${network.counts.stations} stations · ${network.counts.interchangeStations} interchanges`
                : 'Loading GTFS and verified BMRCL status'}
          </small>
        </span>
        {error && (
          <button
            className="refresh-button"
            onClick={onRetryLoad}
            aria-label="Retry loading Metro network"
            title="Retry loading Metro network"
          >
            <RefreshCw size={16} />
          </button>
        )}
      </div>

      {onRetryFleet && (
        <MetroFleetStatusStrip
          snapshot={fleetSnapshot}
          loading={fleetLoading}
          error={fleetError}
          stale={fleetStale}
          onRetry={onRetryFleet}
          onSelectTrain={onSelectFirstTrain}
        />
      )}

      {/* Keyed so that opening a line or station starts at its top, not where the list was */}
      <div className="panel-scroll" key={selectedStation?.id ?? selectedLine?.id ?? 'home'}>
        {loading && !network ? (
          <section className="landing-panel">
            <span className="eyebrow">NAMMA METRO</span>
            <h1>Loading Metro network…</h1>
            <p>Fetching verified operational corridors, stations, and line statuses.</p>
          </section>
        ) : error && !network ? (
          <section className="landing-panel">
            <span className="eyebrow">NAMMA METRO</span>
            <h1>Metro network unavailable</h1>
            <p>{error}</p>
            <button className="primary-button" onClick={onRetryLoad}>
              <RefreshCw size={15} /> Retry
            </button>
          </section>
        ) : selectedStation ? (
          <MetroStationDetail
            station={selectedStation}
            linesById={linesById}
            segments={network?.segments ?? []}
            onSelectLine={onSelectLine}
            onPlanFrom={onPlanFromStation}
            onPlanTo={onPlanToStation}
            onBack={onClearSelection}
          />
        ) : selectedLine ? (
          <MetroLineDetail
            line={selectedLine}
            selectedDirection={selectedDirection}
            stationsById={stationsById}
            linesById={linesById}
            onDirectionChange={onSelectDirection}
            onSelectStation={onSelectStation}
            onBack={onClearSelection}
          />
        ) : (
          <section className="landing-panel metro-landing-panel">
            <span className="eyebrow">BMRCL NAMMA METRO</span>
            <h1>Explore Metro lines</h1>
            <p>
              Plan operational Metro journeys, compare ticket fares, and inspect future corridors.
            </p>
            {locationError && (
              <div className="location-feedback" role="status" aria-live="polite">
                <span>{locationError}</span>
                {onDismissLocationError && (
                  <button
                    type="button"
                    className="location-feedback-close"
                    onClick={onDismissLocationError}
                    aria-label="Dismiss location notice"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            )}

            {network && (
              <MetroPlanner
                network={network}
                schedules={schedules}
                schedulesLoading={schedulesLoading}
                schedulesError={schedulesError}
                fareCatalog={fareCatalog}
                gtfsFares={gtfsFares}
                fareMetadata={fareMetadata}
                faresLoading={faresLoading}
                faresError={faresError}
                linesById={linesById}
                originStationId={originStationId}
                destinationStationId={destinationStationId}
                selectedJourneyId={selectedJourney?.id ?? ''}
                departureTimeSec={departureTimeSec}
                fareCategory={fareCategory}
                passengerCount={passengerCount}
                followActive={followActive}
                trackingState={trackingState}
                trackingPaused={trackingPaused}
                playbackSpeed={playbackSpeed}
                webglFallbackNotice={webglFallbackNotice}
                onOriginChange={onOriginChange}
                onDestinationChange={onDestinationChange}
                onSwapStations={onSwapStations}
                onSelectJourney={onSelectJourney}
                onDepartureTimeSecChange={onDepartureTimeSecChange}
                onFareCategoryChange={onFareCategoryChange}
                onPassengerCountChange={onPassengerCountChange}
                onToggleFollow={onToggleFollow}
                onStartRide3D={onStartRide3D}
                onTogglePauseFollow={onTogglePauseFollow}
                onPlaybackSpeedChange={onPlaybackSpeedChange}
                onSeekTracking={onSeekTracking}
                onRestartTracking={onRestartTracking}
                onInspectStation={onSelectStation}
                onRetrySchedules={onRetrySchedules}
                onRetryFares={onRetryFares}
              />
            )}

            <div className="landing-section-title">
              <span>Metro lines ({filteredLines.length})</span>
              <small>Filtered by status bar</small>
            </div>

            {filteredLines.length > 0 ? (
              <div className="route-list metro-directory-list">
                {filteredLines.map((line) => (
                  <button
                    key={line.id}
                    className="result-row route-result metro-line-row"
                    onClick={() => onSelectLine(line.id)}
                  >
                    <span
                      className="metro-line-badge is-sm"
                      style={{ backgroundColor: line.color, color: line.textColor || '#ffffff' }}
                    >
                      {line.shortName}
                    </span>
                    <span className="result-copy">
                      <strong>{line.name}</strong>
                      <small className="metro-line-row-meta">
                        <MetroStatusBadge status={line.status} />
                        {line.verifiedStationCount != null ? (
                          <span>{line.verifiedStationCount} stations</span>
                        ) : (
                          line.lengthKm && <span>{line.lengthKm} km</span>
                        )}
                      </small>
                    </span>
                    <ArrowUpRight size={16} />
                  </button>
                ))}
              </div>
            ) : (
              <div className="empty-card metro-filter-empty">
                <span>No Metro lines match the selected network filters.</span>
                <button className="inline-retry" onClick={onResetFilters}>
                  Reset filters
                </button>
              </div>
            )}

            {interchanges.length > 0 && (
              <>
                <div className="landing-section-title">
                  <span>Interchange stations</span>
                  <small>Multi-line hubs</small>
                </div>
                <div className="metro-interchange-chips">
                  {interchanges.map((station) => (
                    <button
                      key={station.id}
                      className="metro-interchange-chip"
                      onClick={() => onSelectStation(station.id)}
                    >
                      <span className="metro-interchange-dots" aria-hidden="true">
                        {station.lineIds.map((lineId) => (
                          <span
                            key={lineId}
                            style={{ backgroundColor: linesById.get(lineId)?.color ?? '#168567' }}
                          />
                        ))}
                      </span>
                      <span>{station.name}</span>
                      <ArrowUpRight size={13} />
                    </button>
                  ))}
                </div>
              </>
            )}

            {nearbyStations.length > 0 && (
              <section className="nearby-section">
                <div className="landing-section-title">
                  <span>Stations near you</span>
                  <small>Within 3.5 km</small>
                </div>
                <div className="nearby-stop-list">
                  {nearbyStations.map(({ station, distance }) => (
                    <button key={station.id} onClick={() => onSelectStation(station.id)}>
                      <MapPin size={15} />
                      <span>
                        <strong>{station.name}</strong>
                        <small>
                          {Math.round(distance)} m ·{' '}
                          {station.lineIds.map((id) => linesById.get(id)?.name ?? id).join(', ')}
                        </small>
                      </span>
                      <ArrowUpRight size={14} />
                    </button>
                  ))}
                </div>
              </section>
            )}

            <div className="landing-section-title">
              <span>Network status legend</span>
              <small>Style + status</small>
            </div>
            <MetroLegend />

            <div className="data-note">
              <MetroLineSwatch renderStyle="operational" color="#168567" width={20} />
              <span>
                Running lines come from India GTFS. Future lines come from published project
                reports, with routes and stations mapped by © OpenStreetMap contributors.
              </span>
            </div>
          </section>
        )}
      </div>

      <footer className="panel-footer">
        <span>
          {network
            ? `${network.counts.lines} operational · ${displayLines.length - network.counts.lines} future · ${network.counts.stations} stations`
            : 'BMRCL Namma Metro'}
        </span>
        <a href="https://english.bmrc.co.in/" target="_blank" rel="noreferrer">
          BMRCL & GTFS <ArrowUpRight size={12} />
        </a>
      </footer>
    </>
  )
}
