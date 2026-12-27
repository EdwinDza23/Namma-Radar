import {
  createEmptyTrackingStateCounts,
  type CityId,
  type DataProviderHealth,
  type ProviderId,
  type TrackingFreshnessState,
  type TrackingStateCounts,
  type VehiclePosition,
} from '../../core/models/index.ts'
import {
  computeProviderHealth,
  countVehiclesByState,
  isCityEpochCurrent,
  reclassifyVehicleFreshness,
} from '../../core/transit/index.ts'
import { cityCacheManager, type CityCacheManager } from '../cache.ts'
import {
  attachPolicyMetricsToHealth,
  createProviderPolicyState,
  type AdapterCallOptions,
  type AdapterFeedResult,
  type LiveTrackingProviderAdapter,
  type ProviderPolicyState,
} from './provider-contract.ts'
import type { Vehicle } from '../../types.ts'

export interface AggregatedTrackingSnapshot {
  cityId: CityId
  vehicles: VehiclePosition[]
  /** Compatibility view mapped to legacy `Vehicle[]` for MapLibre and existing components. */
  legacyVehicles: Vehicle[]
  healthByProvider: Record<ProviderId, DataProviderHealth>
  countsByState: TrackingStateCounts
  trackingState: TrackingFreshnessState
  feedTimestampMs: number
  lastUpdatedAtMs: number
  droppedDuplicates: number
  staleRemovedCount: number
  hasLiveProvider: boolean
  isAnyRefreshing: boolean
}

export interface TrackingOrchestratorOptions {
  cityId: CityId
  adapters: readonly LiveTrackingProviderAdapter[]
  cache?: CityCacheManager
  cityEpoch?: number
  getCurrentEpoch?: () => number
  onUpdate?: (snapshot: AggregatedTrackingSnapshot) => void
  shouldPoll?: () => boolean
  nowMs?: () => number
}

export interface MultiProviderTrackingOrchestrator {
  getSnapshot: () => AggregatedTrackingSnapshot
  refreshAll: (options?: { force?: boolean; signal?: AbortSignal }) => Promise<AggregatedTrackingSnapshot>
  refreshProvider: (
    providerId: ProviderId,
    options?: { force?: boolean; signal?: AbortSignal },
  ) => Promise<void>
  /** Re-evaluates freshness states locally against wall clock without network requests. */
  tickFreshness: () => AggregatedTrackingSnapshot
  /** Starts configurable polling intervals & streaming subscriptions for enabled adapters. */
  start: () => void
  /** Stops all timers, aborts in-flight requests, and unsubscribes streams. */
  stop: () => void
  /** Disposes orchestrator completely. */
  dispose: () => void
}

function toLegacyVehicle(pos: VehiclePosition): Vehicle {
  return {
    id: pos.vehicleId,
    routeId: pos.routeId,
    tripId: pos.tripId ?? '',
    lat: pos.lat,
    lon: pos.lon,
    bearing: pos.bearing,
    speed: pos.speedMps,
    timestamp: Math.round(pos.observedAtMs / 1000),
    vehicleKey: pos.vehicleKey,
    operatorId: pos.operatorId,
    providerId: pos.providerId,
    label: pos.label,
    licensePlate: pos.licensePlate,
    currentStopSequence: pos.currentStopSequence,
    currentStopId: pos.currentStopId,
    vehicleStatus: pos.vehicleStatus,
    occupancyStatus: pos.occupancyStatus,
    trackingState: pos.trackingState,
    sourceAttribution: pos.sourceAttribution,
    isLiveSource: pos.isLiveSource,
  }
}

function cacheKeyForProvider(providerId: ProviderId): string {
  return `live-tracking:${providerId}`
}

/**
 * Multi-provider, multi-operator live tracking orchestrator.
 *
 * Responsibilities:
 * - Polls or subscribes to multiple independent adapters per city concurrently.
 * - Enforces city/provider cache isolation and `cityEpoch` stale-response rejection.
 * - Deduplicates vehicles by composite key (`cityId:operatorId:vehicleId`), keeping freshest GPS.
 * - Tracks independent provider health (latency, error count, connectivity, backoff, state counts).
 * - Cleans up timers, abort controllers, and stream subscriptions on `stop()` / `dispose()`.
 * - Never makes network calls for disabled or unavailable adapters.
 */
export function createMultiProviderOrchestrator(
  options: TrackingOrchestratorOptions,
): MultiProviderTrackingOrchestrator {
  const {
    cityId,
    adapters,
    cache = cityCacheManager,
    cityEpoch,
    getCurrentEpoch,
    onUpdate,
    shouldPoll = () => true,
    nowMs = () => Date.now(),
  } = options

  const adapterMap = new Map<ProviderId, LiveTrackingProviderAdapter>()
  const policyStates = new Map<ProviderId, ProviderPolicyState>()
  const inFlight = new Map<ProviderId, Promise<void>>()
  const abortControllers = new Map<ProviderId, AbortController>()
  const vehiclesByProvider = new Map<ProviderId, VehiclePosition[]>()
  const healthByProvider = new Map<ProviderId, DataProviderHealth>()
  const timers = new Map<ProviderId, ReturnType<typeof setInterval>>()
  const unsubscribers = new Map<ProviderId, () => void>()
  let disposed = false
  let lastDroppedDuplicates = 0
  let lastStaleRemovedCount = 0

  for (const adapter of adapters) {
    const id = adapter.provider.id
    adapterMap.set(id, adapter)
    policyStates.set(id, createProviderPolicyState())
    const configured = adapter.isConfigured()
    healthByProvider.set(id, {
      providerId: id,
      cityId,
      status: configured ? 'idle' : 'unavailable',
      connectivity: configured ? 'disconnected' : 'unavailable',
      trackingState: configured ? 'UNAVAILABLE' : 'UNAVAILABLE',
      recordCount: 0,
      countsByState: createEmptyTrackingStateCounts(),
      successCount: 0,
      failedRequestCount: 0,
      consecutiveFailures: 0,
      errorMessage: configured ? undefined : `${adapter.provider.name} is unavailable or disabled.`,
    })
  }

  const hasLiveProvider = adapters.some((adapter) => adapter.isConfigured())

  const buildSnapshot = (): AggregatedTrackingSnapshot => {
    const currentMs = nowMs()
    const mergedByKey = new Map<string, VehiclePosition>()
    let droppedDuplicates = 0
    let staleRemovedCount = 0
    let newestFeedMs = 0

    for (const adapter of adapters) {
      const id = adapter.provider.id
      const providerVehicles = vehiclesByProvider.get(id) ?? []
      const health = healthByProvider.get(id)
      if (health?.feedTimestampMs && health.feedTimestampMs > newestFeedMs) {
        newestFeedMs = health.feedTimestampMs
      }
      const staleAfterMs = adapter.provider.staleAfterMs ?? 240_000
      const freshThresholdMs = adapter.provider.freshThresholdMs ?? 90_000
      const delayedThresholdMs = adapter.provider.delayedThresholdMs ?? 180_000

      const reclassified = reclassifyVehicleFreshness(providerVehicles, currentMs, {
        freshThresholdMs,
        delayedThresholdMs,
      })

      for (const vehicle of reclassified) {
        // Drop vehicles beyond the hard expiry window (staleAfterMs) or far-future timestamps.
        if (vehicle.isLiveSource) {
          if (currentMs - vehicle.observedAtMs > staleAfterMs || vehicle.observedAtMs > currentMs + 60_000) {
            staleRemovedCount++
            continue
          }
        }
        const existing = mergedByKey.get(vehicle.vehicleKey)
        if (existing) {
          droppedDuplicates++
          if (vehicle.observedAtMs > existing.observedAtMs) {
            mergedByKey.set(vehicle.vehicleKey, vehicle)
          }
          continue
        }
        mergedByKey.set(vehicle.vehicleKey, vehicle)
      }
    }

    lastDroppedDuplicates = droppedDuplicates
    lastStaleRemovedCount = staleRemovedCount

    const vehicles = [...mergedByKey.values()]
    const countsByState = countVehiclesByState(vehicles)
    const healthSnapshot: Record<ProviderId, DataProviderHealth> = {}
    for (const [id, health] of healthByProvider) {
      healthSnapshot[id] = { ...health }
    }

    let trackingState: TrackingFreshnessState = 'UNAVAILABLE'
    if (countsByState.LIVE > 0) trackingState = 'LIVE'
    else if (countsByState.STALE > 0) trackingState = 'STALE'
    else if (countsByState.ESTIMATED > 0) trackingState = 'ESTIMATED'
    else if (countsByState.SCHEDULED > 0) trackingState = 'SCHEDULED'
    else if (hasLiveProvider) {
      const anyError = [...healthByProvider.values()].some((h) => h.status === 'error')
      trackingState = anyError ? 'STALE' : 'UNAVAILABLE'
    }

    return {
      cityId,
      vehicles,
      legacyVehicles: vehicles.map(toLegacyVehicle),
      healthByProvider: healthSnapshot,
      countsByState,
      trackingState,
      feedTimestampMs: newestFeedMs,
      lastUpdatedAtMs: currentMs,
      droppedDuplicates: lastDroppedDuplicates,
      staleRemovedCount: lastStaleRemovedCount,
      hasLiveProvider,
      isAnyRefreshing: inFlight.size > 0,
    }
  }

  let currentSnapshot = buildSnapshot()

  const emit = () => {
    if (disposed || !isCityEpochCurrent(cityEpoch, getCurrentEpoch)) return
    currentSnapshot = buildSnapshot()
    onUpdate?.(currentSnapshot)
  }

  const applyAdapterResult = (
    adapter: LiveTrackingProviderAdapter,
    result: AdapterFeedResult,
    options?: { skipEmit?: boolean },
  ) => {
    if (disposed || !isCityEpochCurrent(cityEpoch, getCurrentEpoch)) return
    const id = adapter.provider.id
    const state = policyStates.get(id)!
    const { normalized, latencyMs } = result
    vehiclesByProvider.set(id, normalized.vehicles)
    cache.set(cityId, cacheKeyForProvider(id), normalized)
    healthByProvider.set(
      id,
      attachPolicyMetricsToHealth(
        { ...normalized.health, latencyMs },
        state,
      ),
    )
    if (!options?.skipEmit) emit()
  }

  const refreshProvider = async (
    providerId: ProviderId,
    callOptions?: { force?: boolean; signal?: AbortSignal },
  ): Promise<void> => {
    const adapter = adapterMap.get(providerId)
    if (!adapter || disposed) return
    if (!adapter.isConfigured()) {
      const unavailable = healthByProvider.get(providerId)
      if (unavailable) {
        healthByProvider.set(providerId, {
          ...unavailable,
          status: 'unavailable',
          connectivity: 'unavailable',
          trackingState: 'UNAVAILABLE',
        })
      }
      return
    }
    // Deduplicate concurrent polls unless explicitly forced.
    const existing = inFlight.get(providerId)
    if (existing && !callOptions?.force) return existing

    if (callOptions?.force) {
      abortControllers.get(providerId)?.abort()
    }
    const controller = new AbortController()
    abortControllers.set(providerId, controller)
    const linkParent = () => controller.abort(callOptions?.signal?.reason)
    callOptions?.signal?.addEventListener('abort', linkParent, { once: true })

    const prevHealth = healthByProvider.get(providerId)
    if (prevHealth && prevHealth.status === 'idle') {
      healthByProvider.set(providerId, { ...prevHealth, status: 'loading' })
      emit()
    }

    const requestOptions: AdapterCallOptions = {
      signal: controller.signal,
      cityEpoch,
      getCurrentEpoch,
      nowMs: nowMs(),
    }

    let task: Promise<void> | undefined
    task = (async () => {
      try {
        const result = await adapter.fetchFeed(requestOptions)
        if (controller.signal.aborted || disposed || !isCityEpochCurrent(cityEpoch, getCurrentEpoch)) {
          return
        }
        applyAdapterResult(adapter, result, { skipEmit: true })
      } catch (error) {
        if (
          controller.signal.aborted ||
          disposed ||
          !isCityEpochCurrent(cityEpoch, getCurrentEpoch)
        ) {
          return
        }
        if (error instanceof Error && error.name === 'AbortError') return
        const state = policyStates.get(providerId)!
        const existingVehicles = vehiclesByProvider.get(providerId) ?? []
        const errorMessage =
          error instanceof Error ? error.message : `${adapter.provider.name} failed to update.`
        healthByProvider.set(
          providerId,
          attachPolicyMetricsToHealth(
            computeProviderHealth({
              provider: adapter.provider,
              feedTimestampMs: prevHealth?.feedTimestampMs,
              lastVehicleGpsAtMs: prevHealth?.lastVehicleGpsAtMs,
              receivedAtMs: nowMs(),
              recordCount: existingVehicles.length,
              countsByState: countVehiclesByState(existingVehicles),
              errorMessage,
            }),
            state,
          ),
        )
      } finally {
        callOptions?.signal?.removeEventListener('abort', linkParent)
        if (abortControllers.get(providerId) === controller) {
          abortControllers.delete(providerId)
        }
        if (task && inFlight.get(providerId) === task) {
          inFlight.delete(providerId)
          emit()
        }
      }
    })()

    inFlight.set(providerId, task)
    return task
  }

  const refreshAll = async (callOptions?: { force?: boolean; signal?: AbortSignal }) => {
    const activeAdapters = adapters.filter((adapter) => adapter.isConfigured())
    await Promise.all(
      activeAdapters.map((adapter) => refreshProvider(adapter.provider.id, callOptions)),
    )
    currentSnapshot = buildSnapshot()
    return currentSnapshot
  }

  const tickFreshness = (): AggregatedTrackingSnapshot => {
    if (disposed || !isCityEpochCurrent(cityEpoch, getCurrentEpoch)) return currentSnapshot
    const prev = currentSnapshot
    const next = buildSnapshot()
    const changed =
      next.trackingState !== prev.trackingState ||
      next.vehicles.length !== prev.vehicles.length ||
      next.staleRemovedCount !== prev.staleRemovedCount ||
      next.countsByState.LIVE !== prev.countsByState.LIVE ||
      next.countsByState.STALE !== prev.countsByState.STALE ||
      next.countsByState.ESTIMATED !== prev.countsByState.ESTIMATED ||
      next.countsByState.SCHEDULED !== prev.countsByState.SCHEDULED ||
      next.countsByState.UNAVAILABLE !== prev.countsByState.UNAVAILABLE
    if (!changed) return prev
    currentSnapshot = next
    onUpdate?.(currentSnapshot)
    return currentSnapshot
  }

  const stop = () => {
    for (const timer of timers.values()) clearInterval(timer)
    timers.clear()
    for (const unsub of unsubscribers.values()) unsub()
    unsubscribers.clear()
    for (const controller of abortControllers.values()) controller.abort()
    abortControllers.clear()
    inFlight.clear()
  }

  const start = () => {
    if (disposed) return
    stop()
    for (const adapter of adapters) {
      if (!adapter.isConfigured()) continue
      const id = adapter.provider.id
      if (adapter.supportsStreaming && adapter.subscribe) {
        const unsub = adapter.subscribe(
          (result) => applyAdapterResult(adapter, result),
          (error) => {
            if (disposed || !isCityEpochCurrent(cityEpoch, getCurrentEpoch)) return
            const state = policyStates.get(id)!
            state.failedRequestCount++
            state.consecutiveFailures++
            const prev = vehiclesByProvider.get(id) ?? []
            healthByProvider.set(
              id,
              attachPolicyMetricsToHealth(
                computeProviderHealth({
                  provider: adapter.provider,
                  receivedAtMs: nowMs(),
                  recordCount: prev.length,
                  countsByState: countVehiclesByState(prev),
                  errorMessage: error.message,
                }),
                state,
              ),
            )
            emit()
          },
          { cityEpoch, getCurrentEpoch },
        )
        unsubscribers.set(id, unsub)
        continue
      }

      void refreshProvider(id)
      const intervalMs = Math.max(5_000, adapter.provider.pollIntervalMs ?? 20_000)
      const timer = setInterval(() => {
        if (!disposed && shouldPoll()) void refreshProvider(id)
      }, intervalMs)
      timers.set(id, timer)
    }
  }

  const dispose = () => {
    disposed = true
    stop()
    vehiclesByProvider.clear()
  }

  return {
    getSnapshot: () => currentSnapshot,
    refreshAll,
    refreshProvider,
    tickFreshness,
    start,
    stop,
    dispose,
  }
}
