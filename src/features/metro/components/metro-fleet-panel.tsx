import { useMemo, useState, type CSSProperties } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  Calendar,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Crosshair,
  Gauge,
  Info,
  MapPin,
  MoreVertical,
  Navigation,
  RefreshCw,
  RotateCcw,
  TrainFront,
  X,
} from 'lucide-react'
import { Button } from '../../../components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../../components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui/popover'
import type { MetroLiveFleetSnapshot, MetroLiveTrainRecord } from '../metro-live'
import type { MetroLine, MetroStation } from '../metro.types'

type FleetStatusProps = {
  snapshot?: MetroLiveFleetSnapshot
  loading: boolean
  error: string
  stale: boolean
  onRetry: () => void
  onSelectTrain?: () => void
}

export function MetroFleetStatusStrip({
  snapshot,
  loading,
  error,
  stale,
  onRetry,
  onSelectTrain,
}: FleetStatusProps) {
  const hasError = Boolean(error || snapshot?.status === 'error')
  const count = snapshot?.trainCount ?? 0

  let tone = 'is-pending'
  let headline = 'Loading scheduled trains…'
  let detail = 'Scheduled / Estimated · Preparing timetable positions'

  if (hasError) {
    tone = 'is-error'
    headline = 'Simulated trains unavailable'
    detail = error || snapshot?.errorMessage || 'Could not evaluate scheduled Metro positions.'
  } else if (loading && !snapshot) {
    tone = 'is-pending'
  } else if (stale && snapshot) {
    tone = 'is-stale'
    headline = `${count} trains (updating…)`
    detail = 'Scheduled / Estimated · Data may be slightly stale'
  } else if (count === 0) {
    tone = 'is-empty'
    headline = 'No scheduled trains running'
    detail = 'Scheduled / Estimated · Outside active service hours (IST)'
  } else {
    tone = 'is-estimated'
    headline = `${count} active trains on map`
    detail = 'Scheduled / Estimated · Not live GPS'
  }

  return (
    <div className={`metro-fleet-strip ${tone}`} role="status" aria-live="polite">
      <span className="metro-fleet-dot" aria-hidden="true" />
      <span className="metro-fleet-strip-copy">
        <strong>{headline}</strong>
        <small>{detail}</small>
      </span>
      {hasError ? (
        <button
          type="button"
          className="refresh-button"
          onClick={onRetry}
          aria-label="Retry loading scheduled Metro trains"
          title="Retry"
        >
          <RefreshCw size={15} />
        </button>
      ) : (
        count > 0 &&
        onSelectTrain && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={onSelectTrain}
            aria-label="Inspect active Metro trains"
          >
            Track
          </Button>
        )
      )}
    </div>
  )
}

type SelectedTrainProps = {
  train: MetroLiveTrainRecord
  line?: MetroLine
  stationsById: Map<string, MetroStation>
  following: boolean
  stale: boolean
  trainIndex?: number
  totalTrains?: number
  webglFallbackNotice?: string
  onToggleFollow: () => void
  onStartRide3D?: () => void
  onPrevTrain?: () => void
  onNextTrain?: () => void
  onResetCamera?: () => void
  onSelectStation: (stationId: string) => void
  onClose: () => void
}

function getStationProgress(
  train: MetroLiveTrainRecord,
  line: MetroLine | undefined,
): { current: number; total: number } | null {
  const dirStations =
    line?.directions.find((d) => d.direction === train.direction)?.stationIds ??
    line?.stationIds ??
    []
  const total = dirStations.length
  if (total === 0) return null

  const currentIdx = train.currentStationId ? dirStations.indexOf(train.currentStationId) : -1
  if (currentIdx >= 0) {
    return { current: currentIdx + 1, total }
  }
  const nextIdx = train.nextStationId ? dirStations.indexOf(train.nextStationId) : -1
  if (nextIdx > 0) {
    return { current: nextIdx, total }
  }
  const fallback = Math.max(1, Math.min(total, Math.round((train.progressPercentage / 100) * total)))
  return { current: fallback, total }
}

export function MetroFleetTrainCard({
  train,
  line,
  stationsById,
  following,
  stale,
  trainIndex,
  totalTrains,
  webglFallbackNotice,
  onToggleFollow,
  onStartRide3D,
  onPrevTrain,
  onNextTrain,
  onResetCamera,
  onSelectStation,
  onClose,
}: SelectedTrainProps) {
  const [infoOpen, setInfoOpen] = useState(false)

  const nextStation = train.nextStationId ? stationsById.get(train.nextStationId) : undefined
  const currentStation = train.currentStationId
    ? stationsById.get(train.currentStationId)
    : undefined

  const stationProgress = useMemo(() => getStationProgress(train, line), [train, line])
  const clampedPct = Math.max(0, Math.min(100, train.progressPercentage))
  const roundedPct = Math.round(clampedPct)

  const reversalStatusLabel = (() => {
    switch (train.reversalPhase) {
      case 'platform_dwell':
        return 'Terminal dwell'
      case 'crossover_out':
        return 'Crossover to reverse'
      case 'reversing_pause':
        return 'Changing direction'
      case 'crossover_in':
        return 'Entering return track'
      case 'return_dwell':
        return 'Boarding (Return)'
      default:
        return undefined
    }
  })()

  const directionLabel =
    train.trackRole === 'crossover'
      ? 'Turnaround crossover'
      : train.direction === '1'
        ? 'Return'
        : 'Outbound'

  const destinationText = train.headsign || nextStation?.name || 'terminus'
  const distanceLabel =
    train.nextStopDistanceMeters === undefined
      ? undefined
      : train.nextStopDistanceMeters >= 1000
        ? `${(train.nextStopDistanceMeters / 1000).toFixed(1)} km ahead`
        : `${Math.round(train.nextStopDistanceMeters)} m ahead`

  const lineAccent = line?.color ?? '#8b238a'
  const cardStyle = {
    '--metro-accent': lineAccent,
    '--metro-accent-text':
      line?.textColor === '#000000' && lineAccent.toLowerCase() === '#f5c400'
        ? '#17191f'
        : '#ffffff',
  } as CSSProperties

  const displayIndex = (trainIndex ?? 0) + 1
  const hasSwitcher =
    totalTrains !== undefined && totalTrains > 1 && Boolean(onPrevTrain && onNextTrain)
  const hasOverflowActions = Boolean(
    onResetCamera || train.nextStationId || train.currentStationId,
  )

  return (
    <section
      className="metro-fleet-card mtc-card"
      style={cardStyle}
      aria-label={`Selected Metro train on ${line?.name ?? train.lineId}`}
    >
      {/* Header */}
      <header className="mtc-head">
        <span className="mtc-line-badge" aria-hidden="true">
          {line?.shortName ?? 'M'}
        </span>

        <div className="mtc-head-copy">
          <div className="mtc-badge-row">
            <span className="mtc-sim-pill">
              <Calendar size={11} strokeWidth={2.2} aria-hidden="true" />
              <span>SIMULATED (SCHEDULED)</span>
            </span>
            {train.isReversing && (
              <span className="mtc-reversing-pill">
                {reversalStatusLabel ? `Reversing · ${reversalStatusLabel}` : 'Reversing'}
              </span>
            )}
            {stale && (
              <span className="metro-fleet-stale-pill">
                <AlertTriangle size={11} aria-hidden="true" /> Updating…
              </span>
            )}
          </div>
          <h2 className="mtc-title">{line?.name ?? train.lineId}</h2>
          <p className="mtc-subtitle">
            To {destinationText} · {directionLabel}
            {train.cycleIndex !== undefined && train.cycleIndex > 0
              ? ` · Cycle ${train.cycleIndex + 1}`
              : ''}
          </p>
        </div>

        <button
          type="button"
          className="mtc-close-btn"
          onClick={onClose}
          aria-label="Close train details"
          title="Close"
        >
          <X size={16} strokeWidth={2} aria-hidden="true" />
        </button>
      </header>

      {/* Next Station Spotlight */}
      <div className="mtc-next-station">
        <div className="mtc-next-station-copy">
          <span className="mtc-next-label">NEXT STATION</span>
          <strong className="mtc-next-name">{nextStation?.name ?? 'Terminus'}</strong>
          <span className="mtc-next-distance">
            <MapPin size={13} strokeWidth={2} aria-hidden="true" />
            <span>{distanceLabel ?? (nextStation ? 'Approaching' : 'Terminal station')}</span>
          </span>
        </div>

        <button
          type="button"
          className="mtc-next-btn metro-fleet-station-link"
          disabled={!train.nextStationId}
          onClick={() => {
            if (train.nextStationId) onSelectStation(train.nextStationId)
          }}
          aria-label={nextStation ? `Inspect ${nextStation.name} station` : 'Terminus station'}
          title={nextStation ? `View ${nextStation.name}` : 'Terminus'}
        >
          <TrainFront size={16} strokeWidth={2} aria-hidden="true" />
          <ChevronRight size={14} strokeWidth={2.2} aria-hidden="true" />
        </button>
      </div>

      {/* Journey Progress */}
      <div className="mtc-progress-section">
        <div className="mtc-progress-meta">
          <span className="mtc-progress-stations">
            {stationProgress ? (
              <>
                <strong>{stationProgress.current}</strong> of{' '}
                <strong>{stationProgress.total}</strong> stations
              </>
            ) : (
              'Journey progress'
            )}
          </span>
          <span className="mtc-progress-pct">{roundedPct}% complete</span>
        </div>
        <div
          className="mtc-progress-track"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={roundedPct}
          aria-label="Trip progress"
        >
          <div className="mtc-progress-fill" style={{ width: `${Math.max(2, clampedPct)}%` }} />
          <span
            className="mtc-progress-thumb"
            style={{ left: `${Math.max(2, Math.min(98, clampedPct))}%` }}
            aria-hidden="true"
          />
        </div>
      </div>

      {/* Operational Info Cards */}
      <div className="mtc-metrics-grid">
        <div
          className="mtc-metric-card"
          title={
            reversalStatusLabel
              ? `${currentStation?.name ?? '—'} · ${reversalStatusLabel}`
              : (currentStation?.name ?? undefined)
          }
        >
          <span className="mtc-metric-icon" aria-hidden="true">
            <CircleDot size={14} strokeWidth={2} />
          </span>
          <div className="mtc-metric-copy">
            <span className="mtc-metric-label">Current station</span>
            <strong className="mtc-metric-value">{currentStation?.name ?? '—'}</strong>
          </div>
        </div>

        <div className="mtc-metric-card">
          <span className="mtc-metric-icon" aria-hidden="true">
            <Gauge size={14} strokeWidth={2} />
          </span>
          <div className="mtc-metric-copy">
            <span className="mtc-metric-label">Est. speed</span>
            <strong className="mtc-metric-value">{Math.round(train.speedKmh)} km/h</strong>
          </div>
        </div>

        <div className="mtc-metric-card">
          <span className="mtc-metric-icon" aria-hidden="true">
            <Navigation size={13} strokeWidth={2} />
          </span>
          <div className="mtc-metric-copy">
            <span className="mtc-metric-label">Heading</span>
            <strong className="mtc-metric-value">{Math.round(train.bearing)}°</strong>
          </div>
        </div>
      </div>

      {webglFallbackNotice && (
        <div className="metro-follow-fallback" role="status">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{webglFallbackNotice}</span>
        </div>
      )}

      {/* Action Buttons */}
      <div className="mtc-actions">
        {onStartRide3D && (
          <Button type="button" className="mtc-btn-ride" onClick={onStartRide3D}>
            <TrainFront size={16} strokeWidth={2} aria-hidden="true" />
            <span>Ride in 3D</span>
            <ArrowUpRight size={14} strokeWidth={2.2} aria-hidden="true" />
          </Button>
        )}

        <Button
          type="button"
          variant="outline"
          className={`mtc-btn-follow${following ? ' is-following' : ''}`}
          onClick={onToggleFollow}
          aria-pressed={following}
        >
          <Crosshair size={15} strokeWidth={2} aria-hidden="true" />
          <span>{following ? 'Following' : 'Follow train'}</span>
        </Button>

        {hasOverflowActions && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="mtc-btn-more"
                aria-label="More train actions"
                title="More options"
              >
                <MoreVertical size={16} strokeWidth={2} aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="end" aria-label="Train actions">
              {onResetCamera && (
                <DropdownMenuItem aria-label="Reset camera to train" onSelect={onResetCamera}>
                  <RotateCcw size={14} aria-hidden="true" />
                  <span>Reset camera</span>
                </DropdownMenuItem>
              )}
              {train.nextStationId && nextStation && (
                <DropdownMenuItem onSelect={() => onSelectStation(train.nextStationId!)}>
                  <MapPin size={14} aria-hidden="true" />
                  <span>View {nextStation.name}</span>
                </DropdownMenuItem>
              )}
              {train.currentStationId && currentStation && (
                <DropdownMenuItem onSelect={() => onSelectStation(train.currentStationId!)}>
                  <CircleDot size={14} aria-hidden="true" />
                  <span>View {currentStation.name}</span>
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      {/* Bottom Footer */}
      <footer className="mtc-footer">
        {hasSwitcher && (
          <>
            <div className="mtc-switcher" role="group" aria-label="Switch Metro train">
              <button
                type="button"
                className="mtc-switch-btn"
                onClick={onPrevTrain}
                aria-label="Previous active train"
                title="Previous train"
              >
                <ChevronLeft size={15} strokeWidth={2.2} aria-hidden="true" />
              </button>
              <span className="mtc-switch-count metro-fleet-switch-count">
                {displayIndex} / {totalTrains}
              </span>
              <button
                type="button"
                className="mtc-switch-btn"
                onClick={onNextTrain}
                aria-label="Next active train"
                title="Next train"
              >
                <ChevronRight size={15} strokeWidth={2.2} aria-hidden="true" />
              </button>
            </div>
            <span className="mtc-footer-divider" aria-hidden="true" />
          </>
        )}

        <div className="mtc-disclaimer-row">
          <span className="mtc-disclaimer">
            <TrainFront size={13} strokeWidth={2} aria-hidden="true" />
            <span>Timetable simulation · Not live GPS</span>
          </span>
          <Popover open={infoOpen} onOpenChange={setInfoOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                className="mtc-info-btn"
                aria-label="About timetable simulation"
                title="About this simulation"
              >
                <Info size={14} strokeWidth={2} aria-hidden="true" />
              </button>
            </PopoverTrigger>
            <PopoverContent
              side="top"
              align="end"
              sideOffset={8}
              className="w-64 p-2.5 text-xs leading-relaxed"
            >
              Positions, speeds, and headings are estimated from official BMRCL GTFS schedules and
              track geometry. This is not live GPS telemetry.
            </PopoverContent>
          </Popover>
        </div>
      </footer>
    </section>
  )
}
