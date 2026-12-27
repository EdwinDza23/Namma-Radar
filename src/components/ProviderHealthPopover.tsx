import type { ReactNode } from 'react'
import { Activity, AlertTriangle, CheckCircle2, Clock3, WifiOff, X } from 'lucide-react'
import type {
  DataProvider,
  DataProviderHealth,
  TrackingFreshnessState,
  TrackingStateCounts,
} from '../core/models/index.ts'
import { ago, formatIstTime } from '../core/time.ts'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover.tsx'

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  trigger: ReactNode
  cityName: string
  trackingState: TrackingFreshnessState
  countsByState: TrackingStateCounts
  providers: readonly DataProvider[]
  healthList: readonly DataProviderHealth[]
  clockMs: number
  lastUpdatedAtMs?: number
  droppedDuplicates?: number
  staleRemovedCount?: number
}

const STATE_META: Record<
  TrackingFreshnessState,
  { label: string; tone: 'live' | 'stale' | 'estimated' | 'scheduled' | 'unavailable' }
> = {
  LIVE: { label: 'LIVE', tone: 'live' },
  STALE: { label: 'STALE', tone: 'stale' },
  ESTIMATED: { label: 'ESTIMATED', tone: 'estimated' },
  SCHEDULED: { label: 'SCHEDULED', tone: 'scheduled' },
  UNAVAILABLE: { label: 'UNAVAILABLE', tone: 'unavailable' },
}

export function ProviderHealthPopover({
  open,
  onOpenChange,
  trigger,
  cityName,
  trackingState,
  countsByState,
  providers,
  healthList,
  clockMs,
  lastUpdatedAtMs,
  droppedDuplicates = 0,
  staleRemovedCount = 0,
}: Props) {
  const providerById = new Map(providers.map((p) => [p.id, p]))
  const stateMeta = STATE_META[trackingState]

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        sideOffset={8}
        collisionPadding={12}
        className="provider-health-popover"
        aria-label={`Live tracking health for ${cityName}`}
      >
        <div className="provider-health-head">
          <div className="provider-health-title">
            <Activity size={14} aria-hidden="true" />
            <span>Tracking health · {cityName}</span>
          </div>
          <button
            type="button"
            className="map-layers-close"
            onClick={() => onOpenChange(false)}
            aria-label="Close tracking health"
          >
            <X size={14} />
          </button>
        </div>

        <div className="provider-health-summary">
          <span className={`tracking-state-badge is-${stateMeta.tone}`}>{stateMeta.label}</span>
          {lastUpdatedAtMs ? (
            <small>
              Checked {ago(Math.max(0, (clockMs - lastUpdatedAtMs) / 1000))}
            </small>
          ) : (
            <small>No feed received yet</small>
          )}
        </div>

        <div className="provider-health-counts" role="group" aria-label="Vehicles by freshness state">
          {(['LIVE', 'STALE', 'ESTIMATED', 'SCHEDULED', 'UNAVAILABLE'] as const).map((state) => (
            <div key={state} className={`provider-count-cell is-${STATE_META[state].tone}`}>
              <strong>{countsByState[state].toLocaleString()}</strong>
              <span>{state}</span>
            </div>
          ))}
        </div>

        {(droppedDuplicates > 0 || staleRemovedCount > 0) && (
          <p className="provider-health-note">
            {droppedDuplicates > 0 ? `${droppedDuplicates} duplicate updates merged` : ''}
            {droppedDuplicates > 0 && staleRemovedCount > 0 ? ' · ' : ''}
            {staleRemovedCount > 0 ? `${staleRemovedCount} expired vehicles hidden` : ''}
          </p>
        )}

        <div className="provider-health-list">
          {healthList.length === 0 ? (
            <div className="provider-health-empty">
              <WifiOff size={15} aria-hidden="true" />
              <span>
                No authorized live GPS provider is configured for {cityName}. Static routes and
                stops remain available.
              </span>
            </div>
          ) : (
            healthList.map((health) => {
              const provider = providerById.get(health.providerId)
              const connectivity = health.connectivity ?? 'unavailable'
              const StatusIcon =
                connectivity === 'connected'
                  ? CheckCircle2
                  : connectivity === 'degraded'
                    ? Clock3
                    : connectivity === 'disconnected'
                      ? AlertTriangle
                      : WifiOff
              return (
                <div key={health.providerId} className={`provider-health-item is-${connectivity}`}>
                  <div className="provider-health-item-head">
                    <StatusIcon size={13} aria-hidden="true" />
                    <strong>{provider?.name ?? health.providerId}</strong>
                    {provider && (
                      <span
                        className={`provider-provenance-tag${provider.isOfficial ? ' is-official' : ''}`}
                      >
                        {provider.isOfficial
                          ? 'Official'
                          : provider.isLiveSource
                            ? 'Community'
                            : 'Static'}
                      </span>
                    )}
                    <span className="provider-connectivity-tag">{connectivity}</span>
                  </div>
                  <div className="provider-health-metrics">
                    <span>
                      Vehicles: <strong>{(health.recordCount ?? 0).toLocaleString()}</strong>
                    </span>
                    <span>
                      Latency:{' '}
                      <strong>
                        {health.latencyMs !== undefined ? `${Math.round(health.latencyMs)} ms` : '—'}
                      </strong>
                    </span>
                    <span>
                      Failed: <strong>{health.failedRequestCount ?? 0}</strong>
                    </span>
                  </div>
                  <div className="provider-health-timestamps">
                    <span>
                      Last success:{' '}
                      {health.lastSuccessAtMs
                        ? `${formatIstTime(health.lastSuccessAtMs)} (${ago(Math.max(0, (clockMs - health.lastSuccessAtMs) / 1000))})`
                        : '—'}
                    </span>
                    <span>
                      Last GPS:{' '}
                      {health.lastVehicleGpsAtMs
                        ? formatIstTime(health.lastVehicleGpsAtMs)
                        : health.feedTimestampMs
                          ? formatIstTime(health.feedTimestampMs)
                          : '—'}
                    </span>
                  </div>
                  {health.backoffUntilMs && health.backoffUntilMs > clockMs && (
                    <p className="provider-backoff-note" role="status">
                      Retry backoff active ({Math.ceil((health.backoffUntilMs - clockMs) / 1000)}s)
                    </p>
                  )}
                  {provider && (provider.license || provider.lastVerifiedAt) && (
                    <p className="provider-health-attribution">
                      {provider.license ? provider.license : provider.attribution}
                      {provider.lastVerifiedAt ? ` · Verified ${provider.lastVerifiedAt}` : ''}
                    </p>
                  )}
                  {health.errorMessage && (
                    <p className="provider-health-error" role="alert">
                      {health.errorMessage}
                    </p>
                  )}
                </div>
              )
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
