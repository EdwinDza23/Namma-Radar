import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

export interface RateLimitDecision {
  allowed: boolean
  limit: number
  remaining: number
  resetAtMs: number
  retryAfterSec: number
}

export class FixedWindowRateLimiter {
  private readonly maxRequests: number
  private readonly windowMs: number
  private readonly buckets = new Map<string, { count: number; resetAtMs: number }>()

  constructor(maxRequests: number, windowMs: number) {
    this.maxRequests = Math.max(1, maxRequests)
    this.windowMs = Math.max(1_000, windowMs)
  }

  check(clientKey: string, nowMs = Date.now()): RateLimitDecision {
    // Periodic pruning avoids unbounded memory growth under churn.
    if (this.buckets.size > 2_000) {
      for (const [key, bucket] of this.buckets) {
        if (bucket.resetAtMs <= nowMs) this.buckets.delete(key)
      }
    }
    const existing = this.buckets.get(clientKey)
    if (!existing || existing.resetAtMs <= nowMs) {
      const resetAtMs = nowMs + this.windowMs
      this.buckets.set(clientKey, { count: 1, resetAtMs })
      return {
        allowed: true,
        limit: this.maxRequests,
        remaining: this.maxRequests - 1,
        resetAtMs,
        retryAfterSec: 0,
      }
    }
    if (existing.count >= this.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1000))
      return {
        allowed: false,
        limit: this.maxRequests,
        remaining: 0,
        resetAtMs: existing.resetAtMs,
        retryAfterSec,
      }
    }
    existing.count++
    return {
      allowed: true,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - existing.count),
      resetAtMs: existing.resetAtMs,
      retryAfterSec: 0,
    }
  }
}

export function extractClientIp(req: IncomingMessage): string {
  // Only trust direct socket address by default so spoofed X-Forwarded-For headers cannot bypass limits.
  return req.socket?.remoteAddress || 'unknown'
}

export function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

export function extractPresentedApiKey(req: IncomingMessage): string | undefined {
  const xKey = req.headers['x-proxy-api-key']
  if (typeof xKey === 'string' && xKey.trim()) return xKey.trim()
  const auth = req.headers.authorization
  if (typeof auth === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim())
    if (match?.[1]) return match[1].trim()
  }
  return undefined
}

export function isAuthorizedClient(
  req: IncomingMessage,
  expectedKey: string | undefined,
  requireAuth: boolean,
): boolean {
  if (!expectedKey) return !requireAuth
  const presented = extractPresentedApiKey(req)
  if (!presented) return false
  return constantTimeEquals(presented, expectedKey)
}

export function resolveCorsOrigin(
  req: IncomingMessage,
  allowedOrigins: readonly string[],
): { allowOrigin?: string; originRejected: boolean } {
  const rawOrigin = req.headers.origin
  if (!rawOrigin || typeof rawOrigin !== 'string') {
    return { originRejected: false }
  }
  if (allowedOrigins.length === 0) {
    // Same-origin / non-browser requests only when no cross-origin allowlist is configured.
    return { originRejected: false }
  }
  const normalized = rawOrigin.trim()
  if (allowedOrigins.includes(normalized)) {
    return { allowOrigin: normalized, originRejected: false }
  }
  return { originRejected: true }
}

export function applySecurityHeaders(
  res: ServerResponse,
  options?: { allowOrigin?: string; rateLimit?: RateLimitDecision },
): void {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Cache-Control', 'no-store')
  if (options?.allowOrigin) {
    res.setHeader('Access-Control-Allow-Origin', options.allowOrigin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Accept, Authorization, X-Proxy-Api-Key')
  }
  if (options?.rateLimit) {
    res.setHeader('X-RateLimit-Limit', String(options.rateLimit.limit))
    res.setHeader('X-RateLimit-Remaining', String(options.rateLimit.remaining))
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(options.rateLimit.resetAtMs / 1000)))
  }
}

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  options?: { allowOrigin?: string; rateLimit?: RateLimitDecision; retryAfterSec?: number },
): void {
  applySecurityHeaders(res, options)
  if (options?.retryAfterSec && options.retryAfterSec > 0) {
    res.setHeader('Retry-After', String(options.retryAfterSec))
  }
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}

/** Strips accidental bearer tokens / API keys from any error string before logging or returning. */
export function redactSecrets(message: string, secrets: readonly string[]): string {
  let out = message
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]')
    }
  }
  return out
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/([?&](?:api_?key|access_?token|token|secret|auth)=)[^&\s]+/gi, '$1[REDACTED]')
}
