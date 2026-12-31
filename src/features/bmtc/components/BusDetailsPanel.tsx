import type { CSSProperties } from 'react'
import {
  AlertTriangle,
  BusFront,
  Check,
  Clock3,
  Compass,
  Gauge,
  LocateFixed,
  MapPin,
  Navigation,
  Route as RouteIcon,
  ShieldCheck,
  Users,
} from 'lucide-react'
import type { Route, Stop, Vehicle } from '../../../types'
import type { BusTripProgress } from '../../../routeProgress'
import {
  formatOccupancyStatus,
  formatVehicleStopStatus,
  type TrackingFreshnessState,
} from '../../../core/models/index.ts'
import { formatEtaLabel } from '../../../core/transit/eta-engine.ts'
import { ago, formatIstTime } from '../../../core/time'
import { formatDistanceLabel } from '../bmtc-helpers'
import type { BusPose } from '../bus-motion'
import {
  FLAG_TEXT,
  formatIsoDateCompact,
  type MangaluruEstimatedTripDetails,
} from '../../mangaluru-timetable/index.ts'

type Props = {
  vehicle: Vehicle
  route?: Route
  progress?: BusTripProgress
  /** How the drawn bus moves; the feed repeats old positions, so it is often an estimate. */
  drawn?: Pick<BusPose, 'movesBy' | 'sinceFixMs'>
  clockMs: number
  isFollowing: boolean
  isLoadingRoute: boolean
  /** Enables the "Ride in 3D" action only when the active city supports 3D bus rides. */
  canRide3D?: boolean
  operatorName?: string
  cityName?: string
  providerAttribution?: string
  /** Optional timetable-estimated trip metadata (used when `trackingState === 'ESTIMATED'` without live GPS). */
  scheduledTrip?: MangaluruEstimatedTripDetails
  /** Optional callback to check whether a stop ID exists in the active city's stop map. */
  canOpenStop?: (stop: Stop) => boolean
  onToggleFollow: () => void
  onStartRide: () => void
  onOpenRoute?: () => void
  onOpenStop: (stop: Stop) => void
}

/** The feed brings new positions about every two minutes; a fresh one needs no remark. */
const ESTIMATED_AFTER_SEC = 45

function compassLabel(degrees: number | undefined): string {
  if (degrees === undefined || !Number.isFinite(degrees)) return '—'
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const
  const index = Math.round((((degrees % 360) + 360) % 360) / 45) % 8
  return `${Math.round(((degrees % 360) + 360) % 360)}° ${dirs[index]}`
}

export function BusDetailsPanel({
  vehicle,
  route,
  progress,
  drawn,
  clockMs,
  isFollowing,
  isLoadingRoute,
  canRide3D = true,
  operatorName,
  cityName,
  providerAttribution,
  scheduledTrip,
  canOpenStop,
  onToggleFollow,
  onStartRide,
  onOpenRoute,
  onOpenStop,
}: Props) {
  const isTimetableEstimate = Boolean(scheduledTrip) && vehicle.isLiveSource === false
  const ageSec = Math.max(0, clockMs / 1000 - vehicle.timestamp)
  const freshness =
    progress?.freshness ?? (ageSec <= 60 ? 'live' : ageSec <= 150 ? 'delayed' : 'stale')
  const trackingState: TrackingFreshnessState =
    isTimetableEstimate
      ? 'ESTIMATED'
      : (progress?.trackingState ??
        vehicle.trackingState ??
        (freshness === 'stale' ? 'STALE' : 'LIVE'))
  const pillTone = isTimetableEstimate ? 'estimated' : freshness
  const freshnessLabel =
    trackingState === 'SCHEDULED'
      ? 'SCHEDULED ONLY'
      : trackingState === 'ESTIMATED'
        ? 'TIMETABLE ESTIMATE'
        : trackingState === 'UNAVAILABLE'
          ? 'UNAVAILABLE'
          : freshness === 'live'
            ? 'LIVE VEHICLE'
            : freshness === 'delayed'
              ? 'DELAYED UPDATE'
              : 'STALE POSITION'
  const routeColor = `#${route?.color || '136e55'}`
  const roundedPct = Math.round(scheduledTrip?.progressPercent ?? progress?.progressPercent ?? 0)
  const totalStops = scheduledTrip?.stopStates.length ?? progress?.stopStates.length ?? 0
  const stopNumber = scheduledTrip
    ? Math.min(totalStops, scheduledTrip.nextStopIndex + 1)
    : progress?.nextStop && totalStops > 0
      ? Math.min(totalStops, progress.completedCount + 1)
      : progress?.status === 'completed'
        ? totalStops
        : 0
  const displayOperator = operatorName || scheduledTrip?.agency || vehicle.operatorId || 'Transit Operator'
  const displayAttribution =
    providerAttribution || vehicle.sourceAttribution || 'Authorized live transit feed'
  const occupancyLabel = formatOccupancyStatus(vehicle.occupancyStatus)
  const stopStatusLabel = formatVehicleStopStatus(vehicle.vehicleStatus)
  const nextEta = progress?.nextStopEta
  const sinceFixSec = (drawn?.sinceFixMs ?? 0) / 1000
  const originStop = scheduledTrip?.originStop ?? progress?.originStop
  const destinationStop = scheduledTrip?.destinationStop ?? progress?.destinationStop
  const nextStopObj = scheduledTrip?.nextStop ?? progress?.nextStop
  const nextStopDistMeters = scheduledTrip
    ? scheduledTrip.stopStates[scheduledTrip.nextStopIndex]?.distanceFromBusMeters
    : progress?.nextStopDistanceMeters
  const distanceTraveledMeters =
    scheduledTrip?.distanceTraveledMeters ?? progress?.distanceTraveledMeters ?? 0
  const totalDistanceMeters = scheduledTrip?.totalDistanceMeters ?? progress?.totalDistanceMeters ?? 0
  const speedKmh = scheduledTrip ? scheduledTrip.speedKmh : progress?.speedKmh
  const heading = scheduledTrip ? scheduledTrip.bearing : (progress?.heading ?? vehicle.bearing)
  const completedCount = scheduledTrip
    ? scheduledTrip.stopStates.filter((s) => s.state === 'completed').length
    : (progress?.completedCount ?? 0)
  const geometrySource = scheduledTrip?.geometrySource ?? progress?.geometrySource ?? nextEta?.geometrySource

  return (
    <section
      className="bus-detail-card"
      style={{ '--bus-accent': routeColor } as CSSProperties}
      aria-label={`Live details for ${displayOperator} ${route?.number ?? vehicle.id}`}
    >
      {/* Header identity + freshness */}
      <header className="bus-detail-head">
        <div className="bus-detail-title-row">
          <span className="bus-detail-badge" aria-hidden="true">
            {route?.number ?? 'BUS'}
          </span>
          <div className="bus-detail-title-copy">
            <span className={`bus-freshness-pill is-${pillTone}`}>
              <span className="bus-freshness-dot" aria-hidden="true" />
              <span>{freshnessLabel}</span>
              <span aria-hidden="true">·</span>
              <span>
                {isTimetableEstimate && scheduledTrip
                  ? `${scheduledTrip.confidence} confidence`
                  : ago(ageSec)}
              </span>
            </span>
            <h1>{route?.number ? `Route ${route.number}` : `${displayOperator} Bus`}</h1>
          </div>
        </div>
        <p className="bus-detail-corridor">
          {originStop && destinationStop ? (
            <>
              <span>{originStop.name}</span>
              <span className="bus-corridor-arrow" aria-hidden="true">
                →
              </span>
              <span>{destinationStop.name}</span>
            </>
          ) : (
            route?.name || `${cityName ? `${cityName} · ` : ''}Origin and destination unverified`
          )}
        </p>
        <div className="bus-detail-meta-ids">
          <span title={vehicle.vehicleKey ? `Composite ID: ${vehicle.vehicleKey}` : undefined}>
            {vehicle.label ? `${vehicle.label} (${vehicle.id})` : `Vehicle ${vehicle.id}`}
          </span>
          {vehicle.licensePlate && (
            <>
              <span aria-hidden="true">·</span>
              <span>Plate {vehicle.licensePlate}</span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span>{displayOperator}</span>
          {vehicle.routeId && (
            <>
              <span aria-hidden="true">·</span>
              <span>Route {vehicle.routeId}</span>
            </>
          )}
          {vehicle.tripId && (
            <>
              <span aria-hidden="true">·</span>
              <span>Trip {vehicle.tripId}</span>
            </>
          )}
        </div>
      </header>

      {/* Off-route, timetable estimate, or stale advisory */}
      {isTimetableEstimate && scheduledTrip && (
        <div className="bus-advisory is-estimated" role="note">
          <Clock3 size={14} aria-hidden="true" />
          <span>
            Estimated from the local timetable (not live GPS). Buses may be early, late, or not
            running.
            {scheduledTrip.calendarExpired
              ? ` Feed dates (${formatIsoDateCompact(scheduledTrip.validFrom)} to ${formatIsoDateCompact(scheduledTrip.validTo)}) have passed; running weekday schedule.`
              : ''}
            {scheduledTrip.flags.length > 0
              ? ` Note: ${scheduledTrip.flags.map((f) => FLAG_TEXT[f]).join('; ')}.`
              : ''}
          </span>
        </div>
      )}
      {!isTimetableEstimate && progress?.status === 'off_route' && (
        <div className="bus-advisory is-warn" role="status">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>Vehicle appears off the matched route shape (possible diversion or depot trip).</span>
        </div>
      )}
      {!isTimetableEstimate && drawn?.movesBy && freshness !== 'stale' && sinceFixSec >= ESTIMATED_AFTER_SEC && (
        <div className="bus-advisory" role="note">
          <Clock3 size={14} aria-hidden="true" />
          <span>
            {drawn.movesBy === 'timetable'
              ? 'Position estimated from the BMTC timetable'
              : 'Position estimated from a typical bus speed'}{' '}
            until the next GPS position arrives.
          </span>
        </div>
      )}
      {!isTimetableEstimate && freshness === 'stale' && (
        <div className="bus-advisory" role="status">
          <Clock3 size={14} aria-hidden="true" />
          <span>
            Last GPS report was {ago(ageSec)} at {formatIstTime(vehicle.timestamp * 1000)} IST. ETA is
            paused until a fresh update arrives.
          </span>
        </div>
      )}

      {/* Next upcoming stop spotlight */}
      {(scheduledTrip || (progress && (progress.nextStop || progress.status === 'completed'))) && (
        <div className="bus-next-spotlight">
          <div className="bus-next-copy">
            <span className="bus-next-eyebrow">
              {!isTimetableEstimate && progress?.status === 'completed'
                ? 'END OF ROUTE'
                : !isTimetableEstimate && progress?.status === 'at_stop'
                  ? 'AT STOP'
                  : !isTimetableEstimate && progress?.status === 'approaching'
                    ? 'APPROACHING NEXT STOP'
                    : isTimetableEstimate
                      ? 'NEXT SCHEDULED STOP'
                      : 'NEXT STOP'}
            </span>
            <strong>
              {!isTimetableEstimate && progress?.status === 'completed'
                ? (destinationStop?.name ?? 'Terminus')
                : nextStopObj?.name}
            </strong>
            <small>
              {!isTimetableEstimate && progress?.status === 'completed' ? (
                'Near final destination'
              ) : isTimetableEstimate && scheduledTrip ? (
                <>
                  {nextStopDistMeters !== undefined
                    ? `${formatDistanceLabel(nextStopDistMeters)} ahead`
                    : 'Scheduled stop'}
                  {` · due ${formatIstTime(scheduledTrip.nextStopTime)} IST (timetable)`}
                </>
              ) : (
                <>
                  {nextStopDistMeters !== undefined
                    ? `${formatDistanceLabel(nextStopDistMeters)} ahead`
                    : 'Distance updating'}
                  {nextEta?.available
                    ? ` · ${formatEtaLabel(nextEta)} (${nextEta.confidence} confidence)`
                    : progress?.nextStopEtaMinutes !== undefined
                      ? ` · ~${progress.nextStopEtaMinutes} min est.`
                      : freshness === 'stale'
                        ? ' · ETA unavailable (stale)'
                        : ' · ETA awaiting speed'}
                </>
              )}
            </small>
          </div>
          {nextStopObj && (!canOpenStop || canOpenStop(nextStopObj)) && (
            <button
              type="button"
              className="bus-next-open"
              onClick={() => onOpenStop(nextStopObj)}
              aria-label={`Inspect ${nextStopObj.name}`}
              title={`View ${nextStopObj.name}`}
            >
              <MapPin size={16} />
            </button>
          )}
        </div>
      )}

      {/* Journey progress bar */}
      {(scheduledTrip || (progress && progress.status !== 'off_route')) && totalStops > 0 && (
        <div className="bus-progress-block">
          <div className="bus-progress-meta">
            <span>
              Stop <strong>{stopNumber}</strong> of <strong>{totalStops}</strong>
            </span>
            <span>
              {formatDistanceLabel(distanceTraveledMeters)} /{' '}
              {formatDistanceLabel(totalDistanceMeters)} · {roundedPct}%
            </span>
          </div>
          <div
            className="bus-progress-track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={roundedPct}
            aria-label="Bus journey progress"
          >
            <div className="bus-progress-fill" style={{ width: `${Math.max(2, roundedPct)}%` }} />
            <span
              className="bus-progress-thumb"
              style={{ left: `${Math.max(2, Math.min(98, roundedPct))}%` }}
              aria-hidden="true"
            />
          </div>
        </div>
      )}

      {/* Current location & telemetry grid */}
      <div className="bus-telemetry-grid">
        <div className="bus-telemetry-cell">
          <Navigation size={13} aria-hidden="true" />
          <div>
            <span>Current area</span>
            <strong>
              {scheduledTrip
                ? scheduledTrip.nextStop.name
                : progress?.nearestStop
                  ? progress.nearestStop.name
                  : `${vehicle.lat.toFixed(4)}, ${vehicle.lon.toFixed(4)}`}
            </strong>
          </div>
        </div>
        <div className="bus-telemetry-cell">
          <Gauge size={13} aria-hidden="true" />
          <div>
            <span>{isTimetableEstimate ? 'Est. speed' : 'Speed'}</span>
            <strong>
              {speedKmh !== undefined ? `${Math.round(speedKmh)} km/h` : 'Unavailable'}
            </strong>
          </div>
        </div>
        <div className="bus-telemetry-cell">
          <Compass size={13} aria-hidden="true" />
          <div>
            <span>Heading</span>
            <strong>{compassLabel(heading)}</strong>
          </div>
        </div>
        <div className="bus-telemetry-cell">
          <Clock3 size={13} aria-hidden="true" />
          <div>
            <span>{isTimetableEstimate ? 'Evaluated (IST)' : 'Last GPS (IST)'}</span>
            <strong>{formatIstTime(vehicle.timestamp * 1000)}</strong>
          </div>
        </div>
        {isTimetableEstimate && scheduledTrip && (
          <div className="bus-telemetry-cell">
            <AlertTriangle size={13} aria-hidden="true" />
            <div>
              <span>Confidence</span>
              <strong>{scheduledTrip.confidence}</strong>
            </div>
          </div>
        )}
        {stopStatusLabel && (
          <div className="bus-telemetry-cell">
            <MapPin size={13} aria-hidden="true" />
            <div>
              <span>Stop status</span>
              <strong>{stopStatusLabel}</strong>
            </div>
          </div>
        )}
        {occupancyLabel && (
          <div className="bus-telemetry-cell">
            <Users size={13} aria-hidden="true" />
            <div>
              <span>Occupancy</span>
              <strong>{occupancyLabel}</strong>
            </div>
          </div>
        )}
        <div className="bus-telemetry-cell">
          <ShieldCheck size={13} aria-hidden="true" />
          <div>
            <span>Source</span>
            <strong>{displayAttribution}</strong>
          </div>
        </div>
      </div>

      {/* Primary actions */}
      <div className="bus-detail-actions">
        <button
          type="button"
          className={`secondary-button${isFollowing ? ' is-active' : ''}`}
          onClick={onToggleFollow}
          aria-pressed={isFollowing}
        >
          <LocateFixed size={15} />
          {isFollowing ? 'Stop following' : 'Follow bus'}
        </button>
        {canRide3D && (
          <button type="button" className="primary-button" onClick={onStartRide}>
            <BusFront size={15} />
            Ride in 3D
          </button>
        )}
      </div>
      {onOpenRoute && (
        <button type="button" className="bus-open-route-btn" onClick={onOpenRoute}>
          <RouteIcon size={14} />
          <span>View full route & schedule stops</span>
        </button>
      )}

      {/* Complete ordered intermediate stop sequence */}
      <div className="bus-stops-section">
        <div className="stops-heading">
          <span>Route stops ({totalStops || '…'})</span>
          <small>
            {scheduledTrip
              ? `${completedCount} passed · ${Math.max(0, totalStops - completedCount)} remaining (scheduled)`
              : isLoadingRoute
                ? 'Loading road geometry…'
                : progress
                  ? `${completedCount} completed · ${Math.max(0, totalStops - completedCount)} remaining`
                  : 'Waiting for route pattern'}
          </small>
        </div>

        {scheduledTrip && scheduledTrip.stopStates.length > 0 ? (
          <ol className="bus-stop-timeline">
            {scheduledTrip.stopStates.map(
              ({ stop, index, state, distanceFromBusMeters, scheduledArrivalMs }) => {
                const isOrigin = index === 0
                const isDest = index === scheduledTrip.stopStates.length - 1
                const openable = !canOpenStop || canOpenStop(stop)
                const content = (
                  <>
                    <span
                      className={`bus-stop-node is-${state}${isOrigin ? ' is-origin' : ''}${isDest ? ' is-dest' : ''}`}
                    >
                      {state === 'completed' ? (
                        <Check size={10} strokeWidth={2.8} aria-hidden="true" />
                      ) : (
                        <span className="bus-stop-inner-dot" aria-hidden="true" />
                      )}
                    </span>
                    <span className="bus-stop-copy">
                      <strong>
                        {stop.name}
                        {isOrigin && <em className="bus-stop-tag">Start</em>}
                        {isDest && <em className="bus-stop-tag is-end">End</em>}
                      </strong>
                      <small>
                        {state === 'completed'
                          ? `Passed · sched. ${formatIstTime(scheduledArrivalMs)}`
                          : state === 'next'
                            ? `Next · ${formatIstTime(scheduledArrivalMs)} IST${distanceFromBusMeters !== undefined ? ` · ${formatDistanceLabel(distanceFromBusMeters)}` : ''}`
                            : `Sched. ${formatIstTime(scheduledArrivalMs)} IST${distanceFromBusMeters !== undefined ? ` · ${formatDistanceLabel(distanceFromBusMeters)}` : ''}`}
                      </small>
                    </span>
                  </>
                )
                return (
                  <li key={`${stop.id}-${index}`} className={`is-${state}`}>
                    {openable ? (
                      <button type="button" onClick={() => onOpenStop(stop)}>
                        {content}
                      </button>
                    ) : (
                      <div className="bus-stop-static-row">{content}</div>
                    )}
                  </li>
                )
              },
            )}
          </ol>
        ) : progress && progress.stopStates.length > 0 ? (
          <ol className="bus-stop-timeline">
            {progress.stopStates.map(({ stop, index, state, distanceFromBusMeters, eta, etaMinutes }) => {
              const isOrigin = index === 0
              const isDest = index === progress.stopStates.length - 1
              const stopEtaText = eta?.available
                ? formatEtaLabel(eta)
                : etaMinutes !== undefined
                  ? `~${etaMinutes} min`
                  : undefined
              return (
                <li key={`${stop.id}-${index}`} className={`is-${state}`}>
                  <button type="button" onClick={() => onOpenStop(stop)}>
                    <span className={`bus-stop-node is-${state}${isOrigin ? ' is-origin' : ''}${isDest ? ' is-dest' : ''}`}>
                      {state === 'completed' ? (
                        <Check size={10} strokeWidth={2.8} aria-hidden="true" />
                      ) : (
                        <span className="bus-stop-inner-dot" aria-hidden="true" />
                      )}
                    </span>
                    <span className="bus-stop-copy">
                      <strong>
                        {stop.name}
                        {isOrigin && <em className="bus-stop-tag">Start</em>}
                        {isDest && <em className="bus-stop-tag is-end">End</em>}
                      </strong>
                      <small>
                        {state === 'completed'
                          ? 'Passed'
                          : state === 'next'
                            ? distanceFromBusMeters !== undefined
                              ? `Next stop · ${formatDistanceLabel(distanceFromBusMeters)}${stopEtaText ? ` (${stopEtaText})` : ''}`
                              : 'Next stop'
                            : distanceFromBusMeters !== undefined
                              ? `${formatDistanceLabel(distanceFromBusMeters)}${stopEtaText ? ` · ${stopEtaText}` : ''}`
                              : `Stop ${index + 1}`}
                      </small>
                    </span>
                  </button>
                </li>
              )
            })}
          </ol>
        ) : (
          <div className="empty-card">
            <MapPin size={16} />
            <span>
              {isLoadingRoute
                ? 'Loading stops for this route…'
                : 'No stop sequence is matched to this vehicle yet.'}
            </span>
          </div>
        )}
      </div>

      <p className="bus-honesty-note">
        {isTimetableEstimate
          ? geometrySource === 'stop_sequence'
            ? 'Positions are estimated from a local timetable using stop-sequence interpolation (no usable road shape for this trip). Buses may be early, late, or not running — this is not live GPS.'
            : 'Positions are estimated from a local timetable along the matched route shape. Buses may be early, late, or not running — this is not live GPS.'
          : geometrySource === 'stop_sequence'
            ? `Verified road-snapped route geometry is not yet available. Positions from ${displayAttribution} use stop-sequence interpolation rather than road-snapped tracking, without indefinite extrapolation. ${nextEta?.basis ?? 'ETAs are shown only when fresh position, route geometry, and speed allow.'}`
            : `Positions from ${displayAttribution} are smoothly interpolated along matched route shapes between updates without indefinite extrapolation. ${nextEta?.basis ?? 'ETAs are shown only when fresh position, route geometry, and speed allow.'}`}
      </p>
    </section>
  )
}
