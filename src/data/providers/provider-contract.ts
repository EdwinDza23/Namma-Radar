import type {
  City,
  DataProvider,
  DataProviderHealth,
  GeoBounds,
  ProviderMetadata,
} from '../../core/models/index.ts'
import { assertCityEpochCurrent, type NormalizedVehicleFeed } from '../../core/transit/index.ts'

export interface AdapterCallOptions {
  signal?: AbortSignal
  cityEpoch?: number
  getCurrentEpoch?: () => number
  nowMs?: number
  fetchImpl?: typeof fetch
  bounds?: GeoBounds
}

export interface AdapterFeedResult {
  normalized: NormalizedVehicleFeed
  latencyMs: number
}

/**
 * Common provider-independent contract for any authorized live vehicle tracking adapter
 * (GTFS-Realtime protobuf, authorized REST/JSON APIs, streaming feeds via backend proxy, etc.).
 */
export interface LiveTrackingProviderAdapter {
  readonly provider: DataProvider
  readonly metadata: ProviderMetadata
  readonly supportsStreaming?: boolean
  fetchFeed: (options?: AdapterCallOptions) => Promise<AdapterFeedResult>
  /** Optional streaming subscription (e.g. WebSocket / SSE via backend proxy). */
  subscribe?: (
    onUpdate: (result: AdapterFeedResult) => void,
    onError: (error: Error) => void,
    options?: AdapterCallOptions,
  ) => () => void
  /** Validates provider configuration without issuing network requests. */
  isConfigured: () => boolean
}

export interface ProviderPolicyState {
  lastAttemptAtMs: number
  lastSuccessAtMs: number
  successCount: number
  failedRequestCount: number
  consecutiveFailures: number
  backoffUntilMs: number
}

export function createProviderPolicyState(): ProviderPolicyState {
  return {
    lastAttemptAtMs: 0,
    lastSuccessAtMs: 0,
    successCount: 0,
    failedRequestCount: 0,
    consecutiveFailures: 0,
    backoffUntilMs: 0,
  }
}

/**
 * Resolves the effective request endpoint for a provider.
 * When `auth.type === 'backend_proxy'` and `auth.proxyPath` is configured, routes requests
 * through the backend proxy so private API keys never enter browser code.
 */
export function resolveProviderEndpoint(provider: DataProvider): string {
  if (provider.auth?.proxyPath) {
    return provider.auth.proxyPath
  }
  return provider.endpoint
}

/**
 * Checks whether a provider configuration illegally embeds credentials in frontend URLs.
 * Returns a descriptive error string when unsafe, or undefined when safe.
 */
export function validateProviderSecurity(provider: DataProvider): string | undefined {
  if (
    provider.auth &&
    (provider.auth.type === 'api_key_header' || provider.auth.type === 'bearer_token') &&
    !provider.auth.proxyPath
  ) {
    return `Provider "${provider.id}" requires ${provider.auth.type} auth and must use a backend proxy (auth.proxyPath) to avoid exposing credentials in frontend code.`
  }
  const endpoint = resolveProviderEndpoint(provider)
  if (/[?&](api_?key|access_?token|token|secret|auth)=[^&]+/i.test(endpoint)) {
    return `Provider "${provider.id}" embeds credentials in its query string; use a backend proxy instead.`
  }
  return undefined
}

/** Determines whether an HTTP status code or thrown error is worth retrying. */
export function isRetryableProviderError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') return false
  if (error instanceof Error && error.name === 'AbortError') return false
  if (error instanceof HttpStatusError) {
    return error.status === 408 || error.status === 429 || error.status >= 500
  }
  return true
}

export class HttpStatusError extends Error {
  readonly status: number
  readonly retryAfterMs?: number

  constructor(status: number, message: string, retryAfterMs?: number) {
    super(message)
    this.name = 'HttpStatusError'
    this.status = status
    this.retryAfterMs = retryAfterMs
  }
}

export class RateLimitError extends Error {
  readonly retryAfterMs: number

  constructor(providerId: string, retryAfterMs: number) {
    super(`Rate limit active for provider "${providerId}"; retry in ${Math.ceil(retryAfterMs / 1000)}s.`)
    this.name = 'RateLimitError'
    this.retryAfterMs = retryAfterMs
  }
}

/** Computes capped exponential backoff delay for retry attempt `attempt` (0-indexed). */
export function computeBackoffDelayMs(
  attempt: number,
  options?: { baseDelayMs?: number; maxDelayMs?: number; jitterRatio?: number },
): number {
  const base = options?.baseDelayMs ?? 1_000
  const max = options?.maxDelayMs ?? 30_000
  const jitter = options?.jitterRatio ?? 0.2
  const exp = Math.min(max, base * 2 ** Math.max(0, attempt))
  if (jitter <= 0) return Math.round(exp)
  const factor = 1 + (Math.random() * 2 - 1) * jitter
  return Math.max(0, Math.min(max, Math.round(exp * factor)))
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('Aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export interface ExecuteWithPolicyOptions {
  provider: DataProvider
  policyState?: ProviderPolicyState
  signal?: AbortSignal
  cityEpoch?: number
  getCurrentEpoch?: () => number
  nowMs?: () => number
  /** Deterministic jitter override for tests (0 disables jitter). */
  jitterRatio?: number
}

/**
 * Wraps an outbound provider request with:
 * - Rate-limit minimum interval & active backoff window checks
 * - Per-attempt abort timeout linked to caller AbortSignal
 * - Retry with exponential backoff on transient failures
 * - `cityEpoch` protection across awaits
 * - Latency & reliability telemetry updates
 */
export async function executeWithProviderPolicy<T>(
  operation: (attemptSignal: AbortSignal) => Promise<T>,
  options: ExecuteWithPolicyOptions,
): Promise<{ result: T; latencyMs: number; attempts: number }> {
  const { provider, policyState, signal, cityEpoch, getCurrentEpoch } = options
  const now = options.nowMs ?? (() => Date.now())
  const securityError = validateProviderSecurity(provider)
  if (securityError) {
    throw new Error(securityError)
  }

  const startAttemptMs = now()
  if (policyState) {
    if (policyState.backoffUntilMs > startAttemptMs) {
      throw new RateLimitError(provider.id, policyState.backoffUntilMs - startAttemptMs)
    }
    const minInterval = provider.rateLimitMinIntervalMs ?? 0
    if (
      minInterval > 0 &&
      policyState.lastAttemptAtMs > 0 &&
      startAttemptMs - policyState.lastAttemptAtMs < minInterval
    ) {
      throw new RateLimitError(
        provider.id,
        minInterval - (startAttemptMs - policyState.lastAttemptAtMs),
      )
    }
    policyState.lastAttemptAtMs = startAttemptMs
  }

  const maxRetries = Math.max(0, provider.maxRetries ?? 2)
  const timeoutMs = Math.max(500, provider.timeoutMs ?? 12_000)

  let attempt = 0
  while (true) {
    assertCityEpochCurrent(cityEpoch, getCurrentEpoch, signal)
    const attemptController = new AbortController()
    const onParentAbort = () => attemptController.abort(signal?.reason)
    signal?.addEventListener('abort', onParentAbort, { once: true })
    const timeoutId = setTimeout(
      () => attemptController.abort(new Error(`Request timed out after ${timeoutMs}ms`)),
      timeoutMs,
    )
    const startedMs = now()

    try {
      const result = await operation(attemptController.signal)
      assertCityEpochCurrent(cityEpoch, getCurrentEpoch, signal)
      const latencyMs = Math.max(0, now() - startedMs)
      if (policyState) {
        policyState.lastSuccessAtMs = now()
        policyState.successCount++
        policyState.consecutiveFailures = 0
        policyState.backoffUntilMs = 0
      }
      return { result, latencyMs, attempts: attempt + 1 }
    } catch (error) {
      const callerAborted = Boolean(signal?.aborted)
      if (callerAborted) throw error
      if (error instanceof Error && error.name === 'AbortError' && !attemptController.signal.aborted) {
        throw error
      }
      const isLast = attempt >= maxRetries
      if (isLast || !isRetryableProviderError(error)) {
        if (policyState) {
          policyState.failedRequestCount++
          policyState.consecutiveFailures++
          const retryAfter = error instanceof HttpStatusError ? error.retryAfterMs : undefined
          const delay =
            retryAfter ??
            computeBackoffDelayMs(policyState.consecutiveFailures - 1, {
              baseDelayMs: provider.retryBaseDelayMs,
              maxDelayMs: provider.retryMaxDelayMs,
              jitterRatio: options.jitterRatio,
            })
          policyState.backoffUntilMs = now() + delay
        }
        throw error
      }
      const retryAfter = error instanceof HttpStatusError ? error.retryAfterMs : undefined
      const delayMs =
        retryAfter ??
        computeBackoffDelayMs(attempt, {
          baseDelayMs: provider.retryBaseDelayMs,
          maxDelayMs: provider.retryMaxDelayMs,
          jitterRatio: options.jitterRatio,
        })
      if (policyState) {
        policyState.failedRequestCount++
      }
      await sleepAbortable(delayMs, signal)
      attempt++
    } finally {
      clearTimeout(timeoutId)
      signal?.removeEventListener('abort', onParentAbort)
    }
  }
}

/** Merges policy counters into a `DataProviderHealth` snapshot. */
export function attachPolicyMetricsToHealth(
  health: DataProviderHealth,
  state: ProviderPolicyState,
): DataProviderHealth {
  return {
    ...health,
    successCount: state.successCount,
    failedRequestCount: state.failedRequestCount,
    consecutiveFailures: state.consecutiveFailures,
    backoffUntilMs: state.backoffUntilMs || undefined,
    lastSuccessAtMs: health.lastSuccessAtMs ?? (state.lastSuccessAtMs || undefined),
  }
}

export interface CreateProviderAdapterContext {
  city: City
  provider: DataProvider
  bounds?: GeoBounds
  fetchImpl?: typeof fetch
}
