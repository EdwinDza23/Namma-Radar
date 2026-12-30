import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, it } from 'node:test'
import { loadMangaluruProxyConfig, validateUpstreamUrl } from '../../server/mangaluru-proxy/config.ts'
import {
  createMangaluruProxyHandler,
  MANGALURU_HEALTH_ROUTE,
} from '../../server/mangaluru-proxy/handler.ts'
import {
  redactSecrets,
  FixedWindowRateLimiter,
} from '../../server/mangaluru-proxy/security.ts'
import {
  MANGALURU_PROXY_ROUTES,
  MANGALURU_SENSITIVE_FIELD_DENYLIST,
  type MangaluruNormalizedProxyPayload,
} from '../../src/cities/mangaluru/proxy-contract.ts'
import { MANGALURU_CITY } from '../../src/cities/mangaluru/config.ts'
import { MANGALURU_FUTURE_PROVIDER_CONTRACTS, MANGALURU_PROVIDERS } from '../../src/cities/mangaluru/providers.ts'
import { unpackBusRoutes, type PackedBusRoutes } from '../../src/features/bmtc/bus-network.ts'
import { computeBusTripProgress } from '../../src/routeProgress.ts'
import type { Pattern, Stop, Vehicle } from '../../src/types.ts'

const packedMlrRoutes = JSON.parse(
  readFileSync(new URL('../../public/data/cities/mangaluru/bus/routes.json', import.meta.url), 'utf8'),
) as PackedBusRoutes
const mlrRoutes = unpackBusRoutes(packedMlrRoutes).routes

interface MockResponse {
  statusCode: number
  headers: Map<string, string>
  rawBody: string
  json: <T = Record<string, unknown>>() => T
}

async function invokeHandler(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
  options: {
    method?: string
    url: string
    headers?: Record<string, string>
    remoteAddress?: string
  },
): Promise<MockResponse> {
  const headers = new Map<string, string>()
  let rawBody = ''
  let statusCode = 200
  const req = {
    method: options.method ?? 'GET',
    url: options.url,
    headers: Object.fromEntries(
      Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
    ),
    socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1' },
  } as unknown as IncomingMessage

  const res = {
    get statusCode() {
      return statusCode
    },
    set statusCode(code: number) {
      statusCode = code
    },
    setHeader(name: string, value: string | number | readonly string[]) {
      headers.set(name.toLowerCase(), Array.isArray(value) ? value.join(', ') : String(value))
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase())
    },
    end(chunk?: string | Buffer) {
      if (chunk) rawBody += String(chunk)
    },
  } as unknown as ServerResponse

  await handler(req, res)
  return {
    statusCode,
    headers,
    rawBody,
    json: <T = Record<string, unknown>>() => JSON.parse(rawBody) as T,
  }
}

// Minimal protobuf encoder helpers for GTFS-RT VehiclePositions tests.
function encodeVarint(value: number): number[] {
  const bytes: number[] = []
  let v = value >>> 0
  if (value > 0xffffffff) {
    let big = BigInt(Math.floor(value))
    while (big >= 0x80n) {
      bytes.push(Number((big & 0x7fn) | 0x80n))
      big >>= 7n
    }
    bytes.push(Number(big))
    return bytes
  }
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80)
    v >>>= 7
  }
  bytes.push(v)
  return bytes
}

function tag(field: number, wire: number): number[] {
  return encodeVarint(field * 8 + wire)
}

function bytesField(field: number, data: Uint8Array | number[]): number[] {
  const arr = data instanceof Uint8Array ? [...data] : data
  return [...tag(field, 2), ...encodeVarint(arr.length), ...arr]
}

function stringField(field: number, value: string): number[] {
  return bytesField(field, new TextEncoder().encode(value))
}

function float32Field(field: number, value: number): number[] {
  const buf = new ArrayBuffer(4)
  new DataView(buf).setFloat32(0, value, true)
  return [...tag(field, 5), ...new Uint8Array(buf)]
}

function uintField(field: number, value: number): number[] {
  return [...tag(field, 0), ...encodeVarint(value)]
}

function buildGtfsRtFixture(
  feedTimestampSec: number,
  entities: Array<{
    id: string
    routeId: string
    lat: number
    lon: number
    bearing?: number
    speed?: number
    timestampSec?: number
    label?: string
    licensePlate?: string
  }>,
): Uint8Array {
  const header = [...stringField(1, '2.0'), ...uintField(3, feedTimestampSec)]
  const out: number[] = [...bytesField(1, header)]
  for (const e of entities) {
    const trip = [...stringField(5, e.routeId)]
    const pos = [
      ...float32Field(1, e.lat),
      ...float32Field(2, e.lon),
      ...(e.bearing !== undefined ? float32Field(3, e.bearing) : []),
      ...(e.speed !== undefined ? float32Field(5, e.speed) : []),
    ]
    const desc = [
      ...(e.label ? stringField(2, e.label) : []),
      ...(e.licensePlate ? stringField(3, e.licensePlate) : []),
    ]
    const vehicle = [
      ...bytesField(1, trip),
      ...bytesField(2, pos),
      ...(e.timestampSec !== undefined ? uintField(6, e.timestampSec) : []),
      ...(desc.length > 0 ? bytesField(8, desc) : []),
    ]
    const entity = [...stringField(1, e.id), ...bytesField(4, vehicle)]
    out.push(...bytesField(2, entity))
  }
  return new Uint8Array(out)
}

describe('Mangaluru backend proxy: config & secret safety', () => {
  it('refuses VITE_-prefixed credentials and enforces HTTPS outside loopback', () => {
    assert.throws(
      () =>
        loadMangaluruProxyConfig({
          VITE_MSCL_API_KEY: 'should-fail',
        }),
      /must not use the VITE_ prefix/i,
    )

    assert.equal(validateUpstreamUrl('https://mscl.example.gov.in/feed').valid, true)
    assert.equal(validateUpstreamUrl('http://mscl.example.gov.in/feed').valid, false)
    assert.equal(validateUpstreamUrl('https://user:pass@mscl.example.gov.in/feed').valid, false)
    assert.equal(
      validateUpstreamUrl('http://127.0.0.1:9999/feed', { allowInsecureHttpForLoopback: true }).valid,
      true,
    )
    assert.equal(
      validateUpstreamUrl('http://127.0.0.1:9999/feed', { allowInsecureHttpForLoopback: false }).valid,
      false,
    )
    assert.equal(
      redactSecrets('Failed calling https://x.test?api_key=TOPSECRET123 with Bearer abc.def.ghi', [
        'TOPSECRET123',
      ]),
      'Failed calling https://x.test?api_key=[REDACTED] with Bearer [REDACTED]',
    )
  })

  it('keeps all unconfigured/disabled providers silent (zero upstream requests) and exposes safe health', async () => {
    let fetchCalls = 0
    const config = loadMangaluruProxyConfig({ NODE_ENV: 'test' })
    const handler = createMangaluruProxyHandler({
      config,
      routes: mlrRoutes,
      fetchImpl: async () => {
        fetchCalls++
        throw new Error('Should never be called')
      },
    })

    for (const path of Object.values(MANGALURU_PROXY_ROUTES)) {
      const res = await invokeHandler(handler, { url: path })
      assert.equal(res.statusCode, 503)
      assert.equal(res.json().error, 'provider_not_configured')
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
      assert.equal(res.headers.get('cache-control'), 'no-store')
    }
    assert.equal(fetchCalls, 0)

    const health = await invokeHandler(handler, { url: MANGALURU_HEALTH_ROUTE })
    assert.equal(health.statusCode, 200)
    const body = health.json<{ anyConfigured: boolean; catalogRouteCount: number; providers: Array<{ configured: boolean; status: string }> }>()
    assert.equal(body.anyConfigured, false)
    assert.equal(body.catalogRouteCount, mlrRoutes.length)
    assert.equal(body.providers.length, 3)
    assert.ok(body.providers.every((p) => !p.configured && p.status === 'unconfigured'))
    assert.equal(fetchCalls, 0)
  })
})

describe('Mangaluru backend proxy: normalization, sanitization & multi-operator safety', () => {
  const nowMs = Date.parse('2026-12-27T12:00:00Z')

  it('normalizes MSCL JSON, strips ALL AIS-140 PII/tokens, deduplicates latest-wins, and caches fan-out', async () => {
    const secret = 'ULTRA-SECRET-MSCL-KEY'
    let upstreamHits = 0
    const observedHeaders: Array<string | null> = []

    const config = loadMangaluruProxyConfig({
      NODE_ENV: 'test',
      PROXY_CLIENT_API_KEY: 'CLIENT-KEY-123',
      PROXY_ALLOWED_ORIGINS: 'https://app.example',
      PROXY_CACHE_TTL_MS: '30000',
      MSCL_ICCC_UPSTREAM_URL: 'https://upstream.mscl.example/v1/vehicles',
      MSCL_ICCC_API_KEY: secret,
    })

    const sensitiveExtras: Record<string, string> = {}
    for (const field of MANGALURU_SENSITIVE_FIELD_DENYLIST) {
      sensitiveExtras[field] = `LEAK-${field}`
    }

    const upstreamPayload = {
      timestamp: nowMs - 4_000,
      data: {
        vehicles: [
          {
            vehicle_id: 'KA19-101',
            route_no: '02-c',
            agency: 'DKBOA',
            reg_no: 'KA19AA1010',
            latitude: 12.9141,
            longitude: 74.856,
            heading: 380,
            speed_kmh: 36,
            observed_at: nowMs - 30_000,
            status: 'IN_TRANSIT_TO',
            occupancy_status: 'FEW_SEATS_AVAILABLE',
            ...sensitiveExtras,
          },
          {
            // Duplicate of KA19-101 with newer timestamp — MUST win.
            vehicle_id: 'KA19-101',
            route_no: '2C',
            agency: 'MSCL',
            reg_no: 'KA19AA1010',
            latitude: 12.916,
            longitude: 74.858,
            heading: 90,
            speed_kmh: 27,
            observed_at: nowMs - 5_000,
            ...sensitiveExtras,
          },
          {
            // Out-of-bounds (Bengaluru) — MUST be rejected.
            vehicle_id: 'BLR-999',
            route_no: '2C',
            latitude: 12.9716,
            longitude: 77.5946,
            observed_at: nowMs - 5_000,
          },
          {
            // Stale GPS (>240s) — MUST be rejected.
            vehicle_id: 'STALE-1',
            route_no: '2C',
            latitude: 12.9141,
            longitude: 74.856,
            observed_at: nowMs - 300_000,
          },
        ],
      },
    }

    const handler = createMangaluruProxyHandler({
      config,
      routes: mlrRoutes,
      nowMs: () => nowMs,
      fetchImpl: async (_url, init) => {
        upstreamHits++
        const hdrs = new Headers(init?.headers)
        observedHeaders.push(hdrs.get('x-api-key'))
        return new Response(JSON.stringify(upstreamPayload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      },
    })

    // Missing client key -> 401 and zero upstream hits.
    const unauth = await invokeHandler(handler, {
      url: MANGALURU_PROXY_ROUTES.mscl,
      headers: { origin: 'https://app.example' },
    })
    assert.equal(unauth.statusCode, 401)
    assert.equal(upstreamHits, 0)

    // Authorized requests fan out from 1 upstream hit (single-flight + cache).
    const [r1, r2] = await Promise.all([
      invokeHandler(handler, {
        url: MANGALURU_PROXY_ROUTES.mscl,
        headers: { 'x-proxy-api-key': 'CLIENT-KEY-123', origin: 'https://app.example' },
      }),
      invokeHandler(handler, {
        url: MANGALURU_PROXY_ROUTES.mscl,
        headers: { authorization: 'Bearer CLIENT-KEY-123', origin: 'https://app.example' },
      }),
    ])

    assert.equal(r1.statusCode, 200)
    assert.equal(r2.statusCode, 200)
    assert.equal(upstreamHits, 1)
    assert.equal(observedHeaders[0], secret)
    assert.equal(r1.headers.get('access-control-allow-origin'), 'https://app.example')

    const body = r1.json<MangaluruNormalizedProxyPayload & { droppedDuplicates: number }>()
    assert.equal(body.vehicles.length, 1)
    assert.equal(body.droppedDuplicates, 1)
    assert.equal(body.rejectedCount, 2)
    assert.equal(body.vehicles[0]!.vehicleId, 'KA19-101')
    assert.equal(body.vehicles[0]!.routeId, 'mlr-2c')
    assert.equal(body.vehicles[0]!.operatorId, 'dk-private')
    assert.equal(body.vehicles[0]!.lat, 12.916) // newer duplicate won
    assert.equal(body.vehicles[0]!.speedMps, 7.5)

    // Zero sensitive values or upstream credentials in response body.
    assert.equal(r1.rawBody.includes(secret), false)
    assert.equal(r1.rawBody.includes('upstream.mscl.example'), false)
    for (const field of MANGALURU_SENSITIVE_FIELD_DENYLIST) {
      assert.equal(r1.rawBody.includes(`LEAK-${field}`), false, `Leaked ${field}`)
      assert.equal(field in body.vehicles[0]!, false, `Key ${field} present`)
    }

    // Health endpoint reports healthy metrics without exposing secrets or upstream URL.
    const health = await invokeHandler(handler, { url: MANGALURU_HEALTH_ROUTE })
    assert.equal(health.statusCode, 200)
    assert.equal(health.rawBody.includes(secret), false)
    assert.equal(health.rawBody.includes('upstream.mscl.example'), false)
    const healthBody = health.json<{
      providers: Array<{ key: string; status: string; lastVehicleCount: number; lastDroppedDuplicates: number; lastRejectedCount: number }>
    }>()
    const msclHealth = healthBody.providers.find((p) => p.key === 'mscl')!
    assert.equal(msclHealth.status, 'healthy')
    assert.equal(msclHealth.lastVehicleCount, 1)
    assert.equal(msclHealth.lastDroppedDuplicates, 1)
    assert.equal(msclHealth.lastRejectedCount, 2)
  })

  it('decodes KSRTC GTFS-RT protobuf and isolates operators sharing identical vehicle IDs', async () => {
    const feedSec = Math.floor((nowMs - 10_000) / 1000)
    const pb = buildGtfsRtFixture(feedSec, [
      {
        id: '101',
        routeId: 'mlr-1a',
        lat: 12.9141,
        lon: 74.856,
        bearing: 120,
        speed: 8,
        timestampSec: feedSec,
        licensePlate: 'KA19F0101',
      },
    ])

    const config = loadMangaluruProxyConfig({
      NODE_ENV: 'test',
      KSRTC_GTFS_RT_UPSTREAM_URL: 'https://ksrtc.example.gov.in/rt/vehicles.pb',
      KSRTC_GTFS_RT_TOKEN: 'KSRTC-SECRET',
      MSCL_ICCC_UPSTREAM_URL: 'https://mscl.example.gov.in/vehicles',
      MSCL_ICCC_API_KEY: 'MSCL-SECRET',
    })
    const handler = createMangaluruProxyHandler({
      config,
      routes: mlrRoutes,
      nowMs: () => nowMs,
      fetchImpl: async (url) => {
        if (String(url).includes('ksrtc')) {
          return new Response(new Uint8Array(pb), {
            status: 200,
            headers: { 'content-type': 'application/x-protobuf' },
          })
        }
        return new Response(
          JSON.stringify({
            vehicles: [
              {
                vehicleId: '101', // same bare ID as KSRTC
                routeNumber: '2C',
                operatorId: 'dk-private',
                lat: 12.92,
                lon: 74.86,
                observedAtMs: nowMs - 8_000,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      },
    })

    const ksrtcRes = await invokeHandler(handler, { url: MANGALURU_PROXY_ROUTES.ksrtc })
    const msclRes = await invokeHandler(handler, { url: MANGALURU_PROXY_ROUTES.mscl })
    assert.equal(ksrtcRes.statusCode, 200)
    assert.equal(msclRes.statusCode, 200)
    const ksrtcVeh = ksrtcRes.json<MangaluruNormalizedProxyPayload>().vehicles[0]!
    const msclVeh = msclRes.json<MangaluruNormalizedProxyPayload>().vehicles[0]!
    assert.equal(ksrtcVeh.operatorId, 'ksrtc-mangaluru')
    assert.equal(ksrtcVeh.licensePlate, 'KA19F0101')
    assert.equal(msclVeh.operatorId, 'dk-private')
    assert.notEqual(
      `mangaluru:${ksrtcVeh.operatorId}:${ksrtcVeh.vehicleId}`,
      `mangaluru:${msclVeh.operatorId}:${msclVeh.vehicleId}`,
    )
  })
})

describe('Mangaluru backend proxy: errors, timeouts, rate limits, CORS & request validation', () => {
  const nowMs = Date.parse('2026-12-27T12:00:00Z')

  it('handles upstream auth failures, timeouts, rate limits, malformed payloads safely', async () => {
    const makeHandler = (fetchImpl: typeof fetch, extraEnv?: Record<string, string>) =>
      createMangaluruProxyHandler({
        config: loadMangaluruProxyConfig({
          NODE_ENV: 'test',
          PROXY_CACHE_TTL_MS: '0',
          PROXY_UPSTREAM_TIMEOUT_MS: '500',
          CHALO_PARTNER_UPSTREAM_URL: 'https://chalo.example/vehicles',
          CHALO_PARTNER_API_KEY: 'SUPER-SECRET-CHALO',
          ...extraEnv,
        }),
        routes: mlrRoutes,
        nowMs: () => nowMs,
        fetchImpl,
      })

    const authFail = await invokeHandler(
      makeHandler(async () => new Response('Forbidden SUPER-SECRET-CHALO', { status: 403 })),
      { url: MANGALURU_PROXY_ROUTES.chalo },
    )
    assert.equal(authFail.statusCode, 502)
    assert.equal(authFail.json().error, 'upstream_auth_failed')
    assert.equal(authFail.rawBody.includes('SUPER-SECRET-CHALO'), false)

    const upstream429 = await invokeHandler(
      makeHandler(
        async () => new Response('Too many', { status: 429, headers: { 'retry-after': '12' } }),
      ),
      { url: MANGALURU_PROXY_ROUTES.chalo },
    )
    assert.equal(upstream429.statusCode, 503)
    assert.equal(upstream429.json().error, 'upstream_rate_limited')
    assert.equal(upstream429.headers.get('retry-after'), '12')

    const malformed = await invokeHandler(
      makeHandler(async () => new Response('not-json', { status: 200 })),
      { url: MANGALURU_PROXY_ROUTES.chalo },
    )
    assert.equal(malformed.statusCode, 502)
    assert.equal(malformed.json().error, 'invalid_upstream_payload')

    const wrongShape = await invokeHandler(
      makeHandler(async () => new Response(JSON.stringify({ hello: 'world' }), { status: 200 })),
      { url: MANGALURU_PROXY_ROUTES.chalo },
    )
    assert.equal(wrongShape.statusCode, 502)
    assert.equal(wrongShape.json().error, 'invalid_upstream_payload')

    const timeout = await invokeHandler(
      makeHandler(async (_u, init) => {
        await new Promise<void>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        })
        return new Response('{}')
      }),
      { url: MANGALURU_PROXY_ROUTES.chalo },
    )
    assert.equal(timeout.statusCode, 504)
    assert.equal(timeout.json().error, 'upstream_timeout')
  })

  it('enforces rate limiting, CORS allowlist, HTTP method, and query-param validation', async () => {
    const config = loadMangaluruProxyConfig({
      NODE_ENV: 'test',
      PROXY_ALLOWED_ORIGINS: 'https://trusted.example',
      PROXY_RATE_LIMIT_MAX: '2',
      PROXY_RATE_LIMIT_WINDOW_MS: '60000',
    })
    const handler = createMangaluruProxyHandler({
      config,
      routes: mlrRoutes,
      nowMs: () => nowMs,
      fetchImpl: async () => new Response('{}'),
    })

    const badOrigin = await invokeHandler(handler, {
      url: MANGALURU_HEALTH_ROUTE,
      headers: { origin: 'https://evil.example' },
    })
    assert.equal(badOrigin.statusCode, 403)

    const badMethod = await invokeHandler(handler, {
      method: 'POST',
      url: MANGALURU_PROXY_ROUTES.mscl,
    })
    assert.equal(badMethod.statusCode, 405)

    const badQuery = await invokeHandler(handler, {
      url: `${MANGALURU_PROXY_ROUTES.mscl}?api_key=leak`,
    })
    assert.equal(badQuery.statusCode, 400)
    assert.equal(badQuery.json().error, 'unexpected_query_parameters')

    // Rate limiter triggers on 3rd valid request within window (max=2).
    const r1 = await invokeHandler(handler, { url: MANGALURU_HEALTH_ROUTE })
    assert.equal(r1.statusCode, 200)
    const r2 = await invokeHandler(handler, { url: MANGALURU_HEALTH_ROUTE })
    assert.equal(r2.statusCode, 200)
    const r3 = await invokeHandler(handler, { url: MANGALURU_HEALTH_ROUTE })
    assert.equal(r3.statusCode, 429)
    assert.ok(Number(r3.headers.get('retry-after')) >= 1)

    const limiter = new FixedWindowRateLimiter(1, 10_000)
    assert.equal(limiter.check('ip1', 0).allowed, true)
    assert.equal(limiter.check('ip1', 100).allowed, false)
    assert.equal(limiter.check('ip1', 10_001).allowed, true)
  })
})

describe('Mangaluru map accuracy disclosure & disabled flags', () => {
  it('discloses stop-sequence interpolation when road-snapped route shapes are unavailable', () => {
    const stops = new Map<string, Stop>([
      ['s1', { id: 's1', name: 'State Bank', lat: 12.8669, lon: 74.8421 }],
      ['s2', { id: 's2', name: 'Hampankatta', lat: 12.8703, lon: 74.8435 }],
      ['s3', { id: 's3', name: 'Jyothi', lat: 12.8732, lon: 74.8474 }],
    ])
    const pattern: Pattern = {
      id: 'p1',
      routeId: 'mlr-1a',
      directionId: 0,
      headsign: 'Jyothi',
      shapeId: '',
      stopIds: ['s1', 's2', 's3'],
    }
    const vehicle: Vehicle = {
      id: '101',
      routeId: 'mlr-1a',
      tripId: '',
      lat: 12.8703,
      lon: 74.8435,
      speed: 7,
      timestamp: 1000,
    }
    const progress = computeBusTripProgress(pattern, undefined, stops, vehicle, { nowSec: 1010 })
    assert.equal(progress?.geometrySource, 'stop_sequence')
    assert.equal(progress?.nextStopEta?.geometrySource, 'stop_sequence')

    const panelSrc = readFileSync('src/features/bmtc/components/BusDetailsPanel.tsx', 'utf8')
    assert.ok(panelSrc.includes('stop-sequence interpolation rather than road-snapped tracking'))

    // Confirm Mangaluru live flags remain strictly disabled.
    assert.equal(MANGALURU_CITY.availability.busRealtime, 'unavailable')
    assert.equal(MANGALURU_CITY.features.hasLiveBusTracking, false)
    assert.equal(MANGALURU_PROVIDERS.some((p) => p.isLiveSource), false)
    assert.ok(MANGALURU_FUTURE_PROVIDER_CONTRACTS.every((c) => !c.enabled && !c.endpoint))
  })
})
