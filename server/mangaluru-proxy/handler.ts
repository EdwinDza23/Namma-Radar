import type { IncomingMessage, ServerResponse } from 'node:http'
import { MANGALURU_PROXY_ROUTES } from '../../src/cities/mangaluru/proxy-contract.ts'
import type { Route } from '../../src/types.ts'
import {
  buildUpstreamHeaders,
  type MangaluruProxyConfig,
  type MangaluruProxyProviderKey,
  type UpstreamProviderConfig,
} from './config.ts'
import {
  normalizeUpstreamJsonPayload,
  normalizeUpstreamProtobufPayload,
  type NormalizedProxyResult,
} from './normalizers.ts'
import {
  extractClientIp,
  FixedWindowRateLimiter,
  isAuthorizedClient,
  redactSecrets,
  resolveCorsOrigin,
  sendJson,
} from './security.ts'

export const MANGALURU_HEALTH_ROUTE = '/api/proxy/mangaluru/health'

const ROUTE_TO_PROVIDER: Record<string, MangaluruProxyProviderKey> = {
  [MANGALURU_PROXY_ROUTES.mscl]: 'mscl',
  [MANGALURU_PROXY_ROUTES.ksrtc]: 'ksrtc',
  [MANGALURU_PROXY_ROUTES.chalo]: 'chalo',
}

interface ProviderRuntimeHealth {
  configured: boolean
  status: 'unconfigured' | 'idle' | 'healthy' | 'degraded' | 'error'
  upstreamFormat: 'json' | 'protobuf'
  lastAttemptAtMs?: number
  lastSuccessAtMs?: number
  lastVehicleGpsAtMs?: number
  lastFeedTimestampMs?: number
  lastLatencyMs?: number
  lastVehicleCount: number
  lastRejectedCount: number
  lastUnmappedRouteCount: number
  lastDroppedDuplicates: number
  consecutiveFailures: number
  totalRequests: number
  totalFailures: number
  lastErrorCode?: string
}

interface CacheEntry {
  result: NormalizedProxyResult
  expiresAtMs: number
}

export interface MangaluruProxyHandlerOptions {
  config: MangaluruProxyConfig
  routes: readonly Pick<Route, 'id' | 'number'>[]
  fetchImpl?: typeof fetch
  nowMs?: () => number
}

async function readResponseBytesBounded(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  const lenHeader = response.headers?.get?.('content-length')
  if (lenHeader) {
    const declared = Number(lenHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error('upstream_payload_too_large')
    }
  }
  const buf = new Uint8Array(await response.arrayBuffer())
  if (buf.byteLength > maxBytes) {
    throw new Error('upstream_payload_too_large')
  }
  return buf
}

export function createMangaluruProxyHandler(options: MangaluruProxyHandlerOptions) {
  const { config, routes, fetchImpl = fetch, nowMs = () => Date.now() } = options
  const limiter = new FixedWindowRateLimiter(
    config.rateLimitMaxRequests,
    config.rateLimitWindowMs,
  )
  const cache = new Map<MangaluruProxyProviderKey, CacheEntry>()
  const inFlight = new Map<MangaluruProxyProviderKey, Promise<NormalizedProxyResult>>()
  const secretValues = [
    config.clientApiKey ?? '',
    config.providers.mscl.credential,
    config.providers.ksrtc.credential,
    config.providers.chalo.credential,
  ].filter(Boolean)

  const healthByKey: Record<MangaluruProxyProviderKey, ProviderRuntimeHealth> = {
    mscl: createInitialHealth(config.providers.mscl),
    ksrtc: createInitialHealth(config.providers.ksrtc),
    chalo: createInitialHealth(config.providers.chalo),
  }

  function createInitialHealth(provider: UpstreamProviderConfig): ProviderRuntimeHealth {
    return {
      configured: provider.configured,
      status: provider.configured ? 'idle' : 'unconfigured',
      upstreamFormat: provider.upstreamFormat,
      lastVehicleCount: 0,
      lastRejectedCount: 0,
      lastUnmappedRouteCount: 0,
      lastDroppedDuplicates: 0,
      consecutiveFailures: 0,
      totalRequests: 0,
      totalFailures: 0,
    }
  }

  async function fetchAndNormalize(
    provider: UpstreamProviderConfig,
  ): Promise<NormalizedProxyResult> {
    const startedMs = nowMs()
    const health = healthByKey[provider.key]
    health.lastAttemptAtMs = startedMs
    health.totalRequests++

    const controller = new AbortController()
    const timeoutId = setTimeout(
      () => controller.abort(new Error('upstream_timeout')),
      config.upstreamTimeoutMs,
    )

    try {
      const response = await fetchImpl(provider.upstreamUrl, {
        method: 'GET',
        cache: 'no-store',
        headers: buildUpstreamHeaders(provider),
        signal: controller.signal,
      })

      if (!response.ok) {
        const status = response.status
        if (status === 401 || status === 403) {
          throw new ProxyUpstreamError(502, 'upstream_auth_failed', 'Upstream authentication failed.')
        }
        if (status === 429) {
          const retryAfter = Number(response.headers?.get?.('retry-after'))
          throw new ProxyUpstreamError(
            503,
            'upstream_rate_limited',
            'Upstream rate limit reached.',
            Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(300, Math.ceil(retryAfter)) : 30,
          )
        }
        throw new ProxyUpstreamError(502, 'upstream_http_error', `Upstream returned HTTP ${status}.`)
      }

      const bytes = await readResponseBytesBounded(response, config.maxUpstreamBytes)
      const evaluatedAtMs = nowMs()
      const contentType = response.headers?.get?.('content-type')?.toLowerCase() ?? ''
      const treatAsProtobuf =
        provider.upstreamFormat === 'protobuf' && !contentType.includes('application/json')

      let result: NormalizedProxyResult
      try {
        if (treatAsProtobuf) {
          result = normalizeUpstreamProtobufPayload(bytes, {
            providerId: provider.providerId,
            fallbackOperatorId: provider.fallbackOperatorId,
            routes,
            nowMs: evaluatedAtMs,
            staleAfterMs: provider.staleAfterMs,
          })
        } else {
          const text = new TextDecoder().decode(bytes)
          const parsed = JSON.parse(text) as unknown
          result = normalizeUpstreamJsonPayload(parsed, {
            providerId: provider.providerId,
            fallbackOperatorId: provider.fallbackOperatorId,
            routes,
            nowMs: evaluatedAtMs,
            staleAfterMs: provider.staleAfterMs,
          })
        }
      } catch {
        throw new ProxyUpstreamError(
          502,
          'invalid_upstream_payload',
          'Upstream response could not be parsed or validated.',
        )
      }

      health.lastSuccessAtMs = evaluatedAtMs
      health.lastLatencyMs = Math.max(0, evaluatedAtMs - startedMs)
      health.lastFeedTimestampMs = result.payload.feedTimestampMs
      health.lastVehicleGpsAtMs = result.newestVehicleGpsAtMs
      health.lastVehicleCount = result.payload.vehicles.length
      health.lastRejectedCount = result.payload.rejectedCount
      health.lastUnmappedRouteCount = result.payload.unmappedRouteCount
      health.lastDroppedDuplicates = result.payload.droppedDuplicates
      health.consecutiveFailures = 0
      health.lastErrorCode = undefined

      const ageMs = result.newestVehicleGpsAtMs
        ? evaluatedAtMs - result.newestVehicleGpsAtMs
        : Infinity
      health.status =
        result.payload.vehicles.length > 0 && ageMs <= provider.delayedThresholdMs
          ? 'healthy'
          : 'degraded'

      if (config.cacheTtlMs > 0) {
        cache.set(provider.key, {
          result,
          expiresAtMs: evaluatedAtMs + config.cacheTtlMs,
        })
      }
      return result
    } catch (error) {
      health.totalFailures++
      health.consecutiveFailures++
      health.status = 'error'
      health.lastLatencyMs = Math.max(0, nowMs() - startedMs)

      if (error instanceof ProxyUpstreamError) {
        health.lastErrorCode = error.code
        throw error
      }
      if (error instanceof Error && error.message === 'upstream_payload_too_large') {
        health.lastErrorCode = 'upstream_payload_too_large'
        throw new ProxyUpstreamError(
          502,
          'upstream_payload_too_large',
          'Upstream response exceeded maximum allowed size.',
        )
      }
      if (
        controller.signal.aborted ||
        (error instanceof Error && (error.name === 'AbortError' || error.message === 'upstream_timeout'))
      ) {
        health.lastErrorCode = 'upstream_timeout'
        throw new ProxyUpstreamError(504, 'upstream_timeout', 'Upstream request timed out.')
      }
      health.lastErrorCode = 'upstream_network_error'
      const safeDetail = error instanceof Error ? redactSecrets(error.message, secretValues) : ''
      if (safeDetail && config.nodeEnv !== 'test') {
        console.warn(`[mangaluru-proxy:${provider.key}] upstream error: ${safeDetail}`)
      }
      throw new ProxyUpstreamError(
        502,
        'upstream_network_error',
        'Unable to reach authorized upstream feed.',
      )
    } finally {
      clearTimeout(timeoutId)
    }
  }

  return async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const cors = resolveCorsOrigin(req, config.allowedOrigins)
    if (cors.originRejected) {
      sendJson(res, 403, { error: 'origin_forbidden', message: 'Origin is not permitted.' })
      return
    }

    if (req.method === 'OPTIONS') {
      sendJson(res, 204, {}, { allowOrigin: cors.allowOrigin })
      return
    }

    if (req.method !== 'GET') {
      sendJson(
        res,
        405,
        { error: 'method_not_allowed', message: 'Only GET requests are supported.' },
        { allowOrigin: cors.allowOrigin },
      )
      return
    }

    const rawUrl = req.url ?? '/'
    if (rawUrl.length > 512) {
      sendJson(
        res,
        400,
        { error: 'invalid_request', message: 'Request URL exceeds allowed length.' },
        { allowOrigin: cors.allowOrigin },
      )
      return
    }

    let pathname: string
    let searchParams: URLSearchParams
    try {
      const parsed = new URL(rawUrl, 'http://localhost')
      pathname = parsed.pathname
      searchParams = parsed.searchParams
    } catch {
      sendJson(
        res,
        400,
        { error: 'invalid_request', message: 'Malformed request URL.' },
        { allowOrigin: cors.allowOrigin },
      )
      return
    }

    // Reject unexpected query parameters to prevent credential-in-query leaks and injection.
    if ([...searchParams.keys()].length > 0) {
      sendJson(
        res,
        400,
        {
          error: 'unexpected_query_parameters',
          message: 'Query parameters are not accepted by this endpoint.',
        },
        { allowOrigin: cors.allowOrigin },
      )
      return
    }

    const rateLimit = limiter.check(extractClientIp(req), nowMs())
    if (!rateLimit.allowed) {
      sendJson(
        res,
        429,
        { error: 'rate_limit_exceeded', message: 'Too many requests. Please retry later.' },
        {
          allowOrigin: cors.allowOrigin,
          rateLimit,
          retryAfterSec: rateLimit.retryAfterSec,
        },
      )
      return
    }

    if (pathname === MANGALURU_HEALTH_ROUTE) {
      const evaluationMs = nowMs()
      const providers = (Object.keys(healthByKey) as MangaluruProxyProviderKey[]).map((key) => {
        const h = healthByKey[key]
        const p = config.providers[key]
        const freshnessAgeMs =
          h.lastVehicleGpsAtMs !== undefined ? Math.max(0, evaluationMs - h.lastVehicleGpsAtMs) : undefined
        return {
          key,
          providerId: p.providerId,
          displayName: p.displayName,
          configured: p.configured,
          status: h.status,
          upstreamFormat: h.upstreamFormat,
          freshnessAgeMs,
          lastAttemptAtMs: h.lastAttemptAtMs,
          lastSuccessAtMs: h.lastSuccessAtMs,
          lastVehicleGpsAtMs: h.lastVehicleGpsAtMs,
          lastFeedTimestampMs: h.lastFeedTimestampMs,
          lastLatencyMs: h.lastLatencyMs,
          lastVehicleCount: h.lastVehicleCount,
          lastRejectedCount: h.lastRejectedCount,
          lastUnmappedRouteCount: h.lastUnmappedRouteCount,
          lastDroppedDuplicates: h.lastDroppedDuplicates,
          consecutiveFailures: h.consecutiveFailures,
          totalRequests: h.totalRequests,
          totalFailures: h.totalFailures,
          lastErrorCode: h.lastErrorCode,
          ...(p.disabledReason ? { disabledReason: p.disabledReason } : {}),
        }
      })

      sendJson(
        res,
        200,
        {
          service: 'mangaluru-gps-proxy',
          cityId: 'mangaluru',
          checkedAtMs: evaluationMs,
          catalogRouteCount: routes.length,
          anyConfigured: providers.some((p) => p.configured),
          providers,
        },
        { allowOrigin: cors.allowOrigin, rateLimit },
      )
      return
    }

    const providerKey = ROUTE_TO_PROVIDER[pathname]
    if (!providerKey) {
      sendJson(
        res,
        404,
        { error: 'not_found', message: 'Endpoint not found.' },
        { allowOrigin: cors.allowOrigin, rateLimit },
      )
      return
    }

    if (!isAuthorizedClient(req, config.clientApiKey, config.requireClientAuth)) {
      sendJson(
        res,
        401,
        { error: 'unauthorized', message: 'Valid client authentication is required.' },
        { allowOrigin: cors.allowOrigin, rateLimit },
      )
      return
    }

    const provider = config.providers[providerKey]
    if (!provider.configured) {
      // Strictly zero upstream network requests when unconfigured / unauthorized.
      sendJson(
        res,
        503,
        {
          error: 'provider_not_configured',
          providerId: provider.providerId,
          message:
            provider.disabledReason ??
            `Provider "${provider.displayName}" is not configured or authorized.`,
        },
        { allowOrigin: cors.allowOrigin, rateLimit },
      )
      return
    }

    const cached = cache.get(providerKey)
    if (cached && cached.expiresAtMs > nowMs()) {
      sendJson(res, 200, cached.result.payload, { allowOrigin: cors.allowOrigin, rateLimit })
      return
    }

    try {
      let pending = inFlight.get(providerKey)
      if (!pending) {
        pending = fetchAndNormalize(provider).finally(() => {
          inFlight.delete(providerKey)
        })
        inFlight.set(providerKey, pending)
      }
      const result = await pending
      sendJson(res, 200, result.payload, { allowOrigin: cors.allowOrigin, rateLimit })
    } catch (error) {
      if (error instanceof ProxyUpstreamError) {
        sendJson(
          res,
          error.status,
          { error: error.code, providerId: provider.providerId, message: error.message },
          { allowOrigin: cors.allowOrigin, rateLimit, retryAfterSec: error.retryAfterSec },
        )
        return
      }
      sendJson(
        res,
        502,
        { error: 'upstream_error', providerId: provider.providerId, message: 'Upstream proxy failure.' },
        { allowOrigin: cors.allowOrigin, rateLimit },
      )
    }
  }
}

class ProxyUpstreamError extends Error {
  readonly status: number
  readonly code: string
  readonly retryAfterSec?: number

  constructor(status: number, code: string, message: string, retryAfterSec?: number) {
    super(message)
    this.name = 'ProxyUpstreamError'
    this.status = status
    this.code = code
    this.retryAfterSec = retryAfterSec
  }
}
