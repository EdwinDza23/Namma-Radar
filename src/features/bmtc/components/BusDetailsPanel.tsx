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
  onToggleFollow,
  onStartRide,
  onOpenRoute,
  onOpenStop,
}: Props) {
  const ageSec = Math.max(0, clockMs / 1000 - vehicle.timestamp)
  const freshness =
    progress?.freshness ?? (ageSec <= 60 ? 'live' : ageSec <= 150 ? 'delayed' : 'stale')
  const trackingState: TrackingFreshnessState =
    progress?.trackingState ??
    vehicle.trackingState ??
    (freshness === 'stale' ? 'STALE' : 'LIVE')
  const freshnessLabel =
    trackingState === 'SCHEDULED'
      ? 'SCHEDULED ONLY'
      : trackingState === 'ESTIMATED'
        ? 'ESTIMATED POSITION'
        : trackingState === 'UNAVAILABLE'
          ? 'UNAVAILABLE'
          : freshness === 'live'
            ? 'LIVE VEHICLE'
            : freshness === 'delayed'
              ? 'DELAYED UPDATE'
              : 'STALE POSITION'
  const routeColor = `#${route?.color || '136e55'}`
  const roundedPct = Math.round(progress?.progressPercent ?? 0)
  const totalStops = progress?.stopStates.length ?? 0
  const stopNumber =
    progress?.nextStop && totalStops > 0
      ? Math.min(totalStops, progress.completedCount + 1)
      : progress?.status === 'completed'
        ? totalStops
        : 0
  const displayOperator = operatorName || vehicle.operatorId || 'Transit Operator'
  const displayAttribution =
    providerAttribution || vehicle.sourceAttribution || 'Authorized live transit feed'
  const occupancyLabel = formatOccupancyStatus(vehicle.occupancyStatus)
  const stopStatusLabel = formatVehicleStopStatus(vehicle.vehicleStatus)
  const nextEta = progress?.nextStopEta
  const sinceFixSec = (drawn?.sinceFixMs ?? 0) / 1000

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
            <span className={`bus-freshness-pill is-${freshness}`}>
              <span className="bus-freshness-dot" aria-hidden="true" />
              <span>{freshnessLabel}</span>
              <span aria-hidden="true">·</span>
              <span>{ago(ageSec)}</span>
            </span>
            <h1>{route?.number ? `Route ${route.number}` : `${displayOperator} Bus`}</h1>
          </div>
        </div>
        <p className="bus-detail-corridor">
          {progress?.originStop && progress?.destinationStop ? (
            <>
              <span>{progress.originStop.name}</span>
              <span className="bus-corridor-arrow" aria-hidden="true">
                →
              </span>
              <span>{progress.destinationStop.name}</span>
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

      {/* Off-route or stale advisory */}
      {progress?.status === 'off_route' && (
        <div className="bus-advisory is-warn" role="status">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>Vehicle appears off the matched route shape (possible diversion or depot trip).</span>
        </div>
      )}
      {drawn?.movesBy && freshness !== 'stale' && sinceFixSec >= ESTIMATED_AFTER_SEC && (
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
      {freshness === 'stale' && (
        <div className="bus-advisory" role="status">
          <Clock3 size={14} aria-hidden="true" />
          <span>
            Last GPS report was {ago(ageSec)} at {formatIstTime(vehicle.timestamp * 1000)} IST. ETA is
            paused until a fresh update arrives.
          </span>
        </div>
      )}

      {/* Next upcoming stop spotlight */}
      {progress && (progress.nextStop || progress.status === 'completed') && (
        <div className="bus-next-spotlight">
          <div className="bus-next-copy">
            <span className="bus-next-eyebrow">
              {progress.status === 'completed'
                ? 'END OF ROUTE'
                : progress.status === 'at_stop'
                  ? 'AT STOP'
                  : progress.status === 'approaching'
                    ? 'APPROACHING NEXT STOP'
                    : 'NEXT STOP'}
            </span>
            <strong>
              {progress.status === 'completed'
                ? (progress.destinationStop?.name ?? 'Terminus')
                : progress.nextStop?.name}
            </strong>
            <small>
              {progress.status === 'completed' ? (
                'Near final destination'
              ) : (
                <>
                  {progress.nextStopDistanceMeters !== undefined
                    ? `${formatDistanceLabel(progress.nextStopDistanceMeters)} ahead`
                    : 'Distance updating'}
                  {nextEta?.available
                    ? ` · ${formatEtaLabel(nextEta)} (${nextEta.confidence} confidence)`
                    : progress.nextStopEtaMinutes !== undefined
                      ? ` · ~${progress.nextStopEtaMinutes} min est.`
                      : freshness === 'stale'
                        ? ' · ETA unavailable (stale)'
                        : ' · ETA awaiting speed'}
                </>
              )}
            </small>
          </div>
          {progress.nextStop && (
            <button
              type="button"
              className="bus-next-open"
              onClick={() => onOpenStop(progress.nextStop!)}
              aria-label={`Inspect ${progress.nextStop.name}`}
              title={`View ${progress.nextStop.name}`}
            >
              <MapPin size={16} />
            </button>
          )}
        </div>
      )}

      {/* Journey progress bar */}
      {progress && progress.status !== 'off_route' && totalStops > 0 && (
        <div className="bus-progress-block">
          <div className="bus-progress-meta">
            <span>
              Stop <strong>{stopNumber}</strong> of <strong>{totalStops}</strong>
            </span>
            <span>
              {formatDistanceLabel(progress.distanceTraveledMeters)} /{' '}
              {formatDistanceLabel(progress.totalDistanceMeters)} · {roundedPct}%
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
              {progress?.nearestStop
                ? progress.nearestStop.name
                : `${vehicle.lat.toFixed(4)}, ${vehicle.lon.toFixed(4)}`}
            </strong>
          </div>
        </div>
        <div className="bus-telemetry-cell">
          <Gauge size={13} aria-hidden="true" />
          <div>
            <span>Speed</span>
            <strong>
              {progress?.speedKmh !== undefined
                ? `${Math.round(progress.speedKmh)} km/h`
                : 'Unavailable'}
            </strong>
          </div>
        </div>
        <div className="bus-telemetry-cell">
          <Compass size={13} aria-hidden="true" />
          <div>
            <span>Heading</span>
            <strong>{compassLabel(progress?.heading ?? vehicle.bearing)}</strong>
          </div>
        </div>
        <div className="bus-telemetry-cell">
          <Clock3 size={13} aria-hidden="true" />
          <div>
            <span>Last GPS (IST)</span>
            <strong>{formatIstTime(vehicle.timestamp * 1000)}</strong>
          </div>
        </div>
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
            {isLoadingRoute
              ? 'Loading road geometry…'
              : progress
                ? `${progress.completedCount} completed · ${Math.max(0, totalStops - progress.completedCount)} remaining`
                : 'Waiting for route pattern'}
          </small>
        </div>

        {progress && progress.stopStates.length > 0 ? (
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
        {(progress?.geometrySource ?? nextEta?.geometrySource) === 'stop_sequence'
          ? `Verified road-snapped route geometry is not yet available. Positions from ${displayAttribution} use stop-sequence interpolation rather than road-snapped tracking, without indefinite extrapolation.`
          : `Positions from ${displayAttribution} are smoothly interpolated along matched route shapes between updates without indefinite extrapolation.`}{' '}
        {nextEta?.basis ?? 'ETAs are shown only when fresh position, route geometry, and speed allow.'}
      </p>
    </section>
  )
}
