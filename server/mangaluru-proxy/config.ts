import { MANGALURU_PROXY_ENV_VARS } from '../../src/cities/mangaluru/proxy-contract.ts'
import type { OperatorId } from '../../src/core/models/index.ts'

export type MangaluruProxyProviderKey = 'mscl' | 'ksrtc' | 'chalo'
export type UpstreamFormat = 'json' | 'protobuf'
export type UpstreamAuthMode = 'api_key_header' | 'bearer_token' | 'x_api_key'

export interface UpstreamProviderConfig {
  key: MangaluruProxyProviderKey
  providerId: string
  displayName: string
  fallbackOperatorId: OperatorId
  upstreamUrl: string
  credential: string
  authHeader: string
  authMode: UpstreamAuthMode
  upstreamFormat: UpstreamFormat
  configured: boolean
  disabledReason?: string
  staleAfterMs: number
  freshThresholdMs: number
  delayedThresholdMs: number
}

export interface MangaluruProxyConfig {
  host: string
  port: number
  nodeEnv: string
  clientApiKey?: string
  requireClientAuth: boolean
  allowedOrigins: readonly string[]
  rateLimitMaxRequests: number
  rateLimitWindowMs: number
  upstreamTimeoutMs: number
  cacheTtlMs: number
  maxUpstreamBytes: number
  providers: Record<MangaluruProxyProviderKey, UpstreamProviderConfig>
}

export const PROXY_PROVIDER_META: Record<
  MangaluruProxyProviderKey,
  {
    providerId: string
    displayName: string
    fallbackOperatorId: OperatorId
    urlEnv: string
    credentialEnv: string
    defaultAuthHeader: string
    defaultAuthMode: UpstreamAuthMode
    defaultFormat: UpstreamFormat
  }
> = {
  mscl: {
    providerId: 'mangaluru-mscl-iccc-rt-pending',
    displayName: 'MSCL ICCC / ITMS',
    fallbackOperatorId: 'dk-private',
    urlEnv: MANGALURU_PROXY_ENV_VARS.mscl.endpoint,
    credentialEnv: MANGALURU_PROXY_ENV_VARS.mscl.apiKey,
    defaultAuthHeader: 'X-API-Key',
    defaultAuthMode: 'x_api_key',
    defaultFormat: 'json',
  },
  ksrtc: {
    providerId: 'mangaluru-ksrtc-rt-pending',
    displayName: 'KSRTC Mangaluru Division',
    fallbackOperatorId: 'ksrtc-mangaluru',
    urlEnv: MANGALURU_PROXY_ENV_VARS.ksrtc.endpoint,
    credentialEnv: MANGALURU_PROXY_ENV_VARS.ksrtc.token,
    defaultAuthHeader: 'Authorization',
    defaultAuthMode: 'bearer_token',
    defaultFormat: 'protobuf',
  },
  chalo: {
    providerId: 'mangaluru-chalo-partner-pending',
    displayName: 'Chalo Partner Feed',
    fallbackOperatorId: 'dk-private',
    urlEnv: MANGALURU_PROXY_ENV_VARS.chalo.endpoint,
    credentialEnv: MANGALURU_PROXY_ENV_VARS.chalo.apiKey,
    defaultAuthHeader: 'X-API-Key',
    defaultAuthMode: 'x_api_key',
    defaultFormat: 'json',
  },
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

function parsePositiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw) return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || n < min || n > max) return fallback
  return Math.floor(n)
}

function parseAllowedOrigins(raw: string | undefined): string[] {
  if (!raw) return []
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => {
      if (!origin || origin === '*') return false
      try {
        const parsed = new URL(origin)
        return parsed.protocol === 'https:' || parsed.protocol === 'http:'
      } catch {
        return false
      }
    })
}

export function validateUpstreamUrl(
  rawUrl: string,
  options?: { allowInsecureHttpForLoopback?: boolean },
): { valid: true } | { valid: false; reason: string } {
  const trimmed = rawUrl.trim()
  if (!trimmed) return { valid: false, reason: 'Upstream URL is not configured.' }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { valid: false, reason: 'Upstream URL is malformed.' }
  }
  if (parsed.protocol === 'https:') {
    if (parsed.username || parsed.password) {
      return { valid: false, reason: 'Upstream URL must not embed credentials.' }
    }
    return { valid: true }
  }
  if (
    parsed.protocol === 'http:' &&
    (options?.allowInsecureHttpForLoopback ?? true) &&
    LOOPBACK_HOSTS.has(parsed.hostname)
  ) {
    return { valid: true }
  }
  return { valid: false, reason: 'Upstream URL must use HTTPS (HTTP allowed only for loopback).' }
}

function loadProviderConfig(
  key: MangaluruProxyProviderKey,
  env: Record<string, string | undefined>,
  nodeEnv: string,
): UpstreamProviderConfig {
  const meta = PROXY_PROVIDER_META[key]
  const upstreamUrl = env[meta.urlEnv]?.trim() ?? ''
  const credential = env[meta.credentialEnv]?.trim() ?? ''
  const explicitFormat = env[`${key.toUpperCase()}_UPSTREAM_FORMAT`]?.trim().toLowerCase()
  const upstreamFormat: UpstreamFormat =
    explicitFormat === 'protobuf' || explicitFormat === 'json'
      ? explicitFormat
      : meta.defaultFormat
  const explicitAuthHeader = env[`${key.toUpperCase()}_AUTH_HEADER`]?.trim()
  const authHeader = explicitAuthHeader || meta.defaultAuthHeader
  const authMode: UpstreamAuthMode =
    authHeader.toLowerCase() === 'authorization' ? 'bearer_token' : meta.defaultAuthMode

  // Never allow insecure http:// in production unless explicitly pointed at loopback
  const allowLoopbackHttp = nodeEnv !== 'production'
  let configured = false
  let disabledReason: string | undefined

  if (!upstreamUrl || !credential) {
    disabledReason = `Authorization pending: ${meta.urlEnv} and ${meta.credentialEnv} are not configured.`
  } else {
    const urlCheck = validateUpstreamUrl(upstreamUrl, {
      allowInsecureHttpForLoopback: allowLoopbackHttp,
    })
    if (!urlCheck.valid) {
      disabledReason = urlCheck.reason
    } else {
      configured = true
    }
  }

  return {
    key,
    providerId: meta.providerId,
    displayName: meta.displayName,
    fallbackOperatorId: meta.fallbackOperatorId,
    upstreamUrl: configured ? upstreamUrl : '',
    credential: configured ? credential : '',
    authHeader,
    authMode,
    upstreamFormat,
    configured,
    disabledReason,
    staleAfterMs: 240_000,
    freshThresholdMs: 90_000,
    delayedThresholdMs: 180_000,
  }
}

/**
 * Loads strictly server-side configuration from environment variables.
 * Never reads or forwards `VITE_*` prefixed credentials.
 */
export function loadMangaluruProxyConfig(
  env: Record<string, string | undefined> = process.env,
): MangaluruProxyConfig {
  const nodeEnv = env.NODE_ENV?.trim() || 'development'
  const clientApiKey = env.PROXY_CLIENT_API_KEY?.trim() || undefined
  const requireClientAuth =
    env.PROXY_REQUIRE_CLIENT_AUTH === 'true' ||
    (nodeEnv === 'production' && Boolean(clientApiKey))

  // Refuse accidental exposure of proxy secrets via Vite client env prefix.
  for (const name of Object.keys(env)) {
    if (
      /^VITE_.*(MSCL|KSRTC|CHALO|PROXY).*(KEY|TOKEN|SECRET|AUTH|PASSWORD|URL)/i.test(name) &&
      env[name]?.trim()
    ) {
      throw new Error(
        `Insecure environment configuration: "${name}" must not use the VITE_ prefix.`,
      )
    }
  }

  return {
    host: env.PROXY_HOST?.trim() || '127.0.0.1',
    port: parsePositiveInt(env.PROXY_PORT, 8787, 1, 65535),
    nodeEnv,
    clientApiKey,
    requireClientAuth,
    allowedOrigins: parseAllowedOrigins(env.PROXY_ALLOWED_ORIGINS),
    rateLimitMaxRequests: parsePositiveInt(env.PROXY_RATE_LIMIT_MAX, 60, 1, 10_000),
    rateLimitWindowMs: parsePositiveInt(env.PROXY_RATE_LIMIT_WINDOW_MS, 60_000, 1_000, 3_600_000),
    upstreamTimeoutMs: parsePositiveInt(env.PROXY_UPSTREAM_TIMEOUT_MS, 10_000, 500, 30_000),
    cacheTtlMs: parsePositiveInt(env.PROXY_CACHE_TTL_MS, 10_000, 0, 120_000),
    maxUpstreamBytes: parsePositiveInt(env.PROXY_MAX_UPSTREAM_BYTES, 4 * 1024 * 1024, 1024, 20 * 1024 * 1024),
    providers: {
      mscl: loadProviderConfig('mscl', env, nodeEnv),
      ksrtc: loadProviderConfig('ksrtc', env, nodeEnv),
      chalo: loadProviderConfig('chalo', env, nodeEnv),
    },
  }
}

/** Builds upstream authorization header strictly server-side. */
export function buildUpstreamHeaders(provider: UpstreamProviderConfig): Record<string, string> {
  const accept =
    provider.upstreamFormat === 'protobuf'
      ? 'application/x-protobuf, application/octet-stream, application/json;q=0.5'
      : 'application/json'
  const headers: Record<string, string> = {
    Accept: accept,
    'User-Agent': 'NammaRadar-MangaluruProxy/1.0',
  }
  if (provider.credential) {
    if (provider.authMode === 'bearer_token') {
      headers[provider.authHeader] = /^Bearer\s+/i.test(provider.credential)
        ? provider.credential
        : `Bearer ${provider.credential}`
    } else {
      headers[provider.authHeader] = provider.credential
    }
  }
  return headers
}
