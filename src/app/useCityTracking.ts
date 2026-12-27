import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getCityBounds, getLiveBusProviders } from '../cities/config-service.ts'
import type { City, DataProvider, DataProviderHealth } from '../core/models/index.ts'
import {
  createLiveTrackingAdapter,
  createMultiProviderOrchestrator,
  type AggregatedTrackingSnapshot,
  type LiveTrackingProviderAdapter,
  type MultiProviderTrackingOrchestrator,
  type RestJsonFieldMapping,
} from '../data/providers/index.ts'

export interface UseCityTrackingOptions {
  city: City
  cityEpoch: number
  enabled: boolean
  /** Optional custom adapters (overrides default registry resolution for tests/extensions). */
  adapters?: readonly LiveTrackingProviderAdapter[]
  /** Optional per-provider REST/JSON field mappings keyed by `provider.id`. */
  providerMappings?: Readonly<Record<string, RestJsonFieldMapping>>
  /** Called whenever a fresh aggregated snapshot is emitted. */
  onSnapshot?: (snapshot: AggregatedTrackingSnapshot) => void
  /** Local wall-clock interval (ms) to reclassify stale GPS without network polling. */
  freshnessTickMs?: number
}

export interface UseCityTrackingResult {
  snapshot: AggregatedTrackingSnapshot | undefined
  providers: readonly DataProvider[]
  healthList: readonly DataProviderHealth[]
  isRefreshing: boolean
  hasLiveProvider: boolean
  refresh: (force?: boolean) => Promise<void>
}

/**
 * Multi-city, multi-provider live tracking hook backed by `createMultiProviderOrchestrator`.
 *
 * - Automatically builds adapters from the active city's live provider configuration.
 * - Never polls when `enabled` is false or the city has no authorized live provider (e.g. Mangaluru).
 * - Cleans up all timers, abort controllers, and stream subscriptions on unmount or city switch.
 * - Uses `cityEpoch` so late responses from an outgoing city can never pollute active state.
 */
export function useCityTracking(options: UseCityTrackingOptions): UseCityTrackingResult {
  const { city, cityEpoch, enabled, onSnapshot, freshnessTickMs = 15_000 } = options
  const epochRef = useRef(cityEpoch)
  epochRef.current = cityEpoch
  const onSnapshotRef = useRef(onSnapshot)
  onSnapshotRef.current = onSnapshot

  const providers = useMemo(() => {
    if (!city.features.hasLiveBusTracking || city.availability.busRealtime !== 'live') {
      return []
    }
    return getLiveBusProviders(city.id)
  }, [city.availability.busRealtime, city.features.hasLiveBusTracking, city.id])

  const adapters = useMemo<readonly LiveTrackingProviderAdapter[]>(() => {
    if (options.adapters) return options.adapters
    if (providers.length === 0) return []
    const bounds = getCityBounds(city)
    return providers.map((provider) =>
      createLiveTrackingAdapter({
        city,
        provider,
        bounds,
        restMapping: options.providerMappings?.[provider.id],
      }),
    )
  }, [city, options.adapters, options.providerMappings, providers])

  const [snapshot, setSnapshot] = useState<AggregatedTrackingSnapshot | undefined>(undefined)
  const orchestratorRef = useRef<MultiProviderTrackingOrchestrator | null>(null)

  useEffect(() => {
    orchestratorRef.current?.dispose()
    orchestratorRef.current = null
    setSnapshot(undefined)

    if (adapters.length === 0) return

    const orchestrator = createMultiProviderOrchestrator({
      cityId: city.id,
      adapters,
      cityEpoch,
      getCurrentEpoch: () => epochRef.current,
      shouldPoll: () => typeof document === 'undefined' || document.visibilityState === 'visible',
      onUpdate: (next) => {
        setSnapshot(next)
        onSnapshotRef.current?.(next)
      },
    })
    orchestratorRef.current = orchestrator
    setSnapshot(orchestrator.getSnapshot())

    if (enabled) {
      orchestrator.start()
    }

    const tickTimer =
      freshnessTickMs > 0
        ? window.setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
            orchestrator.tickFreshness()
          }, freshnessTickMs)
        : undefined

    return () => {
      if (tickTimer !== undefined) window.clearInterval(tickTimer)
      orchestrator.dispose()
      if (orchestratorRef.current === orchestrator) orchestratorRef.current = null
    }
  }, [adapters, city.id, cityEpoch, enabled, freshnessTickMs])

  const refresh = useCallback(async (force = true) => {
    const orchestrator = orchestratorRef.current
    if (!orchestrator) return
    await orchestrator.refreshAll({ force })
  }, [])

  const healthList = useMemo(
    () => (snapshot ? Object.values(snapshot.healthByProvider) : []),
    [snapshot],
  )

  return {
    snapshot,
    providers,
    healthList,
    isRefreshing: snapshot?.isAnyRefreshing ?? false,
    hasLiveProvider: snapshot?.hasLiveProvider ?? false,
    refresh,
  }
}
