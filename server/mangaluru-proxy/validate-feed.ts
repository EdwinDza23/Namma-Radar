import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MANGALURU_SENSITIVE_FIELD_DENYLIST,
  MANGALURU_VALIDATION_BOUNDS,
  resolveMangaluruRouteId,
} from '../../src/cities/mangaluru/proxy-contract.ts'
import type { OperatorId } from '../../src/core/models/index.ts'
import { unpackBusRoutes, type PackedBusRoutes } from '../../src/features/bmtc/bus-network.ts'
import type { Route } from '../../src/types.ts'
import {
  buildUpstreamHeaders,
  loadMangaluruProxyConfig,
  type MangaluruProxyProviderKey,
  type UpstreamFormat,
} from './config.ts'
import {
  normalizeUpstreamJsonPayload,
  normalizeUpstreamProtobufPayload,
  type NormalizedProxyResult,
} from './normalizers.ts'
import { redactSecrets } from './security.ts'

export type ValidationGateStatus = 'pass' | 'warn' | 'fail'
export type OnboardingVerdict = 'GO' | 'CONDITIONAL' | 'NO_GO'

export interface ValidationGateResult {
  id: string
  status: ValidationGateStatus
  summary: string
}

export interface FeedValidationReport {
  checkedAtMs: number
  providerId: string
  detectedFormat: UpstreamFormat
  feedTimestampMs: number
  feedAgeMs: number
  totals: {
    rawJsonItems?: number
    acceptedVehicles: number
    rejectedCount: number
    droppedDuplicates: number
    unmappedRouteCount: number
  }
  rejectedReasons: Record<string, number>
  coordinates: {
    nullIslandCount: number
    bounds: typeof MANGALURU_VALIDATION_BOUNDS
    observedBounds?: {
      south: number
      west: number
      north: number
      east: number
    }
    nearEdgeCount: number
  }
  mapping: {
    routeMatchExact: number
    routeMatchNormalized: number
    routeUnmapped: number
    mappedRouteCoveragePct: number
    uniqueCatalogRoutesCovered: number
    totalCatalogRoutes: number
    sampleUnmappedRoutes: string[]
    operatorBreakdown: Record<string, number>
  }
  freshness: {
    freshCount: number
    delayedCount: number
    agingCount: number
    staleRejectedCount: number
    futureRejectedCount: number
    ageMinMs?: number
    ageP50Ms?: number
    ageP95Ms?: number
    ageMaxMs?: number
    freshPctOfAccepted: number
  }
  privacy: {
    sensitiveRawFieldsDetected: string[]
    leakedFieldsInNormalizedOutput: string[]
    piiGatePassed: boolean
  }
  coverage: {
    expectedFleetSize?: number
    acceptedPctOfExpected?: number
    freshPctOfExpected?: number
  }
  gates: ValidationGateResult[]
  verdict: OnboardingVerdict
  /** Accepted vehicles retained only in-memory for optional multi-sample frequency analysis. */
  _sampleVehicles?: Array<{
    vehicleKey: string
    lat: number
    lon: number
    observedAtMs: number
    speedMps?: number
  }>
}

export interface MultiSampleSummary {
  sampleCount: number
  totalDurationMs: number
  uniqueVehiclesSeen: number
  vehiclesInEverySample: number
  intermittentVehicles: number
  suspectedStuckVehicles: string[]
  observedUpdateIntervalsSec: {
    count: number
    min?: number
    p50?: number
    p95?: number
    max?: number
  }
}

export interface ValidateRawFeedOptions {
  providerId: string
  fallbackOperatorId: OperatorId
  routes: readonly Pick<Route, 'id' | 'number'>[]
  format?: UpstreamFormat | 'auto'
  nowMs?: number
  staleAfterMs?: number
  freshThresholdMs?: number
  delayedThresholdMs?: number
  expectedFleetSize?: number
  includeSampleVehicles?: boolean
}

const DENYLIST_NORMALIZED = new Set(
  MANGALURU_SENSITIVE_FIELD_DENYLIST.map((field) => field.toLowerCase().replace(/[^a-z0-9]/g, '')),
)

const SENSITIVE_KEY_PATTERN = /(imei|iccid|imsi|msisdn|sim_?no|driver|conductor|panic|sos|emergency|phone|mobile|email|token|api_?key|secret|password|auth)/i

function normalizeKeyForDenylist(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function scanSensitiveKeys(value: unknown, found: Set<string>, depth = 0): void {
  if (depth > 8 || value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    // Bound scan cost on very large feeds while still catching schema-level leaks.
    const limit = Math.min(value.length, 250)
    for (let i = 0; i < limit; i++) {
      scanSensitiveKeys(value[i], found, depth + 1)
    }
    return
  }
  const obj = value as Record<string, unknown>
  for (const key of Object.keys(obj)) {
    if (DENYLIST_NORMALIZED.has(normalizeKeyForDenylist(key)) || SENSITIVE_KEY_PATTERN.test(key)) {
      found.add(key)
    }
    scanSensitiveKeys(obj[key], found, depth + 1)
  }
}

function extractRawJsonItems(rawPayload: unknown): Record<string, unknown>[] | undefined {
  if (Array.isArray(rawPayload)) {
    return rawPayload.filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null)
  }
  if (typeof rawPayload !== 'object' || rawPayload === null) return undefined
  const root = rawPayload as Record<string, unknown>
  const data = root.data && typeof root.data === 'object' ? (root.data as Record<string, unknown>) : undefined
  const result =
    root.result && typeof root.result === 'object' ? (root.result as Record<string, unknown>) : undefined
  const candidates = [
    root.vehicles,
    root.items,
    root.records,
    root.data,
    data?.vehicles,
    data?.items,
    result?.vehicles,
  ]
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate.filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null)
    }
  }
  return undefined
}

function percentile(sorted: readonly number[], p: number): number | undefined {
  if (sorted.length === 0) return undefined
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function detectFormat(bytes: Uint8Array, requested: UpstreamFormat | 'auto'): UpstreamFormat {
  if (requested === 'json' || requested === 'protobuf') return requested
  for (let i = 0; i < Math.min(bytes.length, 32); i++) {
    const b = bytes[i]!
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue
    if (b === 0x7b /* { */ || b === 0x5b /* [ */) return 'json'
    return 'protobuf'
  }
  return 'json'
}

function countNullIslandItems(items: readonly Record<string, unknown>[]): number {
  let count = 0
  for (const item of items) {
    const lat = Number(item.lat ?? item.latitude)
    const lon = Number(item.lon ?? item.lng ?? item.longitude)
    if (Number.isFinite(lat) && Number.isFinite(lon) && lat === 0 && lon === 0) {
      count++
    }
  }
  return count
}

function collectRawRouteHints(items: readonly Record<string, unknown>[]): string[] {
  const hints: string[] = []
  for (const item of items) {
    const val = item.routeId ?? item.route_id ?? item.routeNumber ?? item.route_number ?? item.routeNo ?? item.route_no ?? item.route
    if (typeof val === 'string' && val.trim()) hints.push(val.trim())
    else if (typeof val === 'number' && Number.isFinite(val)) hints.push(String(val))
  }
  return hints
}

export function validateRawFeedPayload(
  rawBytes: Uint8Array,
  options: ValidateRawFeedOptions,
): FeedValidationReport {
  const nowMs = options.nowMs ?? Date.now()
  const staleAfterMs = options.staleAfterMs ?? 240_000
  const freshThresholdMs = options.freshThresholdMs ?? 90_000
  const delayedThresholdMs = options.delayedThresholdMs ?? 180_000
  const detectedFormat = detectFormat(rawBytes, options.format ?? 'auto')

  const sensitiveRawSet = new Set<string>()
  let rawJsonItems: Record<string, unknown>[] | undefined
  let nullIslandCount = 0
  let normalized: NormalizedProxyResult

  if (detectedFormat === 'json') {
    const text = new TextDecoder().decode(rawBytes)
    const parsed = JSON.parse(text) as unknown
    scanSensitiveKeys(parsed, sensitiveRawSet)
    rawJsonItems = extractRawJsonItems(parsed)
    if (rawJsonItems) {
      nullIslandCount = countNullIslandItems(rawJsonItems)
    }
    normalized = normalizeUpstreamJsonPayload(parsed, {
      providerId: options.providerId,
      fallbackOperatorId: options.fallbackOperatorId,
      routes: options.routes,
      nowMs,
      staleAfterMs,
    })
  } else {
    normalized = normalizeUpstreamProtobufPayload(rawBytes, {
      providerId: options.providerId,
      fallbackOperatorId: options.fallbackOperatorId,
      routes: options.routes,
      nowMs,
      staleAfterMs,
    })
  }

  const vehicles = normalized.payload.vehicles
  const leakedFieldsSet = new Set<string>()
  for (const vehicle of vehicles) {
    scanSensitiveKeys(vehicle, leakedFieldsSet)
  }

  const operatorBreakdown: Record<string, number> = {}
  const coveredRoutes = new Set<string>()
  let routeMatchExact = 0
  let routeMatchNormalized = 0
  let routeUnmapped = 0

  let south = Infinity
  let west = Infinity
  let north = -Infinity
  let east = -Infinity
  let nearEdgeCount = 0
  const edgeMargin = 0.01

  let freshCount = 0
  let delayedCount = 0
  let agingCount = 0
  const ages: number[] = []

  for (const v of vehicles) {
    operatorBreakdown[v.operatorId] = (operatorBreakdown[v.operatorId] ?? 0) + 1
    if (v.routeId) {
      coveredRoutes.add(v.routeId)
      const match = resolveMangaluruRouteId(v.routeId, options.routes)
      if (match.status === 'exact') routeMatchExact++
      else if (match.status === 'normalized_number') routeMatchNormalized++
    } else {
      routeUnmapped++
    }

    south = Math.min(south, v.lat)
    west = Math.min(west, v.lon)
    north = Math.max(north, v.lat)
    east = Math.max(east, v.lon)
    if (
      Math.abs(v.lat - MANGALURU_VALIDATION_BOUNDS.south) < edgeMargin ||
      Math.abs(v.lat - MANGALURU_VALIDATION_BOUNDS.north) < edgeMargin ||
      Math.abs(v.lon - MANGALURU_VALIDATION_BOUNDS.west) < edgeMargin ||
      Math.abs(v.lon - MANGALURU_VALIDATION_BOUNDS.east) < edgeMargin
    ) {
      nearEdgeCount++
    }

    const age = Math.max(0, nowMs - v.observedAtMs)
    ages.push(age)
    if (age <= freshThresholdMs) freshCount++
    else if (age <= delayedThresholdMs) delayedCount++
    else agingCount++
  }

  ages.sort((a, b) => a - b)

  const sampleUnmappedRoutesSet = new Set<string>()
  if (rawJsonItems) {
    for (const hint of collectRawRouteHints(rawJsonItems)) {
      if (resolveMangaluruRouteId(hint, options.routes).status === 'unmapped') {
        sampleUnmappedRoutesSet.add(hint)
      }
      if (sampleUnmappedRoutesSet.size >= 20) break
    }
  }

  const accepted = vehicles.length
  const totalEvaluated = accepted + normalized.payload.rejectedCount
  const mappedCount = routeMatchExact + routeMatchNormalized
  const mappedRouteCoveragePct = accepted > 0 ? round1((mappedCount / accepted) * 100) : 0
  const freshPctOfAccepted = accepted > 0 ? round1((freshCount / accepted) * 100) : 0
  const outOfBoundsCount = normalized.payload.rejectedReasons.out_of_bounds ?? 0
  const outOfBoundsPct = totalEvaluated > 0 ? round1((outOfBoundsCount / totalEvaluated) * 100) : 0

  const expectedFleetSize =
    options.expectedFleetSize && options.expectedFleetSize > 0
      ? Math.floor(options.expectedFleetSize)
      : undefined
  const acceptedPctOfExpected =
    expectedFleetSize !== undefined ? round1((accepted / expectedFleetSize) * 100) : undefined
  const freshPctOfExpected =
    expectedFleetSize !== undefined ? round1((freshCount / expectedFleetSize) * 100) : undefined

  const leakedFieldsInNormalizedOutput = [...leakedFieldsSet].sort()
  const piiGatePassed = leakedFieldsInNormalizedOutput.length === 0

  const gates: ValidationGateResult[] = [
    {
      id: 'pii_removal',
      status: piiGatePassed ? 'pass' : 'fail',
      summary: piiGatePassed
        ? sensitiveRawSet.size > 0
          ? `PASS — stripped ${sensitiveRawSet.size} sensitive raw field(s) (${[...sensitiveRawSet].sort().join(', ')})`
          : 'PASS — zero sensitive fields detected or emitted'
        : `FAIL — leaked sensitive field(s): ${leakedFieldsInNormalizedOutput.join(', ')}`,
    },
    {
      id: 'accepted_vehicles',
      status: accepted > 0 ? 'pass' : 'fail',
      summary:
        accepted > 0
          ? `PASS — ${accepted} valid deduplicated vehicle(s)`
          : 'FAIL — zero valid vehicles survived normalization',
    },
    {
      id: 'freshness',
      status: freshPctOfAccepted >= 70 ? 'pass' : freshPctOfAccepted >= 40 ? 'warn' : 'fail',
      summary: `${freshCount}/${accepted} (${freshPctOfAccepted}%) fresh (<=${freshThresholdMs / 1000}s); stale rejected=${normalized.payload.rejectedReasons.stale_timestamp ?? 0}`,
    },
    {
      id: 'geo_bounds',
      status: outOfBoundsPct <= 5 ? 'pass' : outOfBoundsPct <= 15 ? 'warn' : 'fail',
      summary: `out_of_bounds=${outOfBoundsCount}/${totalEvaluated} (${outOfBoundsPct}%); null_island=${nullIslandCount}; near_edge=${nearEdgeCount}`,
    },
    {
      id: 'route_mapping',
      status:
        mappedRouteCoveragePct >= 80
          ? 'pass'
          : mappedRouteCoveragePct >= 50
            ? 'warn'
            : 'fail',
      summary: `${mappedCount}/${accepted} (${mappedRouteCoveragePct}%) mapped to ${coveredRoutes.size}/${options.routes.length} catalog routes`,
    },
  ]

  if (expectedFleetSize !== undefined && freshPctOfExpected !== undefined) {
    gates.push({
      id: 'fleet_coverage',
      status: freshPctOfExpected >= 50 ? 'pass' : freshPctOfExpected >= 25 ? 'warn' : 'fail',
      summary: `${freshCount}/${expectedFleetSize} (${freshPctOfExpected}%) fresh vs reported fleet size (${acceptedPctOfExpected}% accepted)`,
    })
  }

  const hasFail = gates.some((g) => g.status === 'fail')
  const hasWarn = gates.some((g) => g.status === 'warn')
  const verdict: OnboardingVerdict = hasFail ? 'NO_GO' : hasWarn ? 'CONDITIONAL' : 'GO'

  return {
    checkedAtMs: nowMs,
    providerId: options.providerId,
    detectedFormat,
    feedTimestampMs: normalized.payload.feedTimestampMs,
    feedAgeMs: Math.max(0, nowMs - normalized.payload.feedTimestampMs),
    totals: {
      ...(rawJsonItems ? { rawJsonItems: rawJsonItems.length } : {}),
      acceptedVehicles: accepted,
      rejectedCount: normalized.payload.rejectedCount,
      droppedDuplicates: normalized.payload.droppedDuplicates,
      unmappedRouteCount: normalized.payload.unmappedRouteCount,
    },
    rejectedReasons: normalized.payload.rejectedReasons,
    coordinates: {
      nullIslandCount,
      bounds: MANGALURU_VALIDATION_BOUNDS,
      ...(accepted > 0 ? { observedBounds: { south, west, north, east } } : {}),
      nearEdgeCount,
    },
    mapping: {
      routeMatchExact,
      routeMatchNormalized,
      routeUnmapped,
      mappedRouteCoveragePct,
      uniqueCatalogRoutesCovered: coveredRoutes.size,
      totalCatalogRoutes: options.routes.length,
      sampleUnmappedRoutes: [...sampleUnmappedRoutesSet],
      operatorBreakdown,
    },
    freshness: {
      freshCount,
      delayedCount,
      agingCount,
      staleRejectedCount: normalized.payload.rejectedReasons.stale_timestamp ?? 0,
      futureRejectedCount: normalized.payload.rejectedReasons.future_timestamp ?? 0,
      ageMinMs: ages[0],
      ageP50Ms: percentile(ages, 50),
      ageP95Ms: percentile(ages, 95),
      ageMaxMs: ages[ages.length - 1],
      freshPctOfAccepted,
    },
    privacy: {
      sensitiveRawFieldsDetected: [...sensitiveRawSet].sort(),
      leakedFieldsInNormalizedOutput,
      piiGatePassed,
    },
    coverage: {
      ...(expectedFleetSize !== undefined
        ? { expectedFleetSize, acceptedPctOfExpected, freshPctOfExpected }
        : {}),
    },
    gates,
    verdict,
    ...(options.includeSampleVehicles
      ? {
          _sampleVehicles: vehicles.map((v) => ({
            vehicleKey: `mangaluru:${v.operatorId}:${v.vehicleId}`,
            lat: v.lat,
            lon: v.lon,
            observedAtMs: v.observedAtMs,
            speedMps: v.speedMps,
          })),
        }
      : {}),
  }
}

export function summarizeMultiSampleRun(
  reports: readonly FeedValidationReport[],
): MultiSampleSummary {
  const seenCounts = new Map<string, number>()
  const tracks = new Map<
    string,
    Array<{ lat: number; lon: number; observedAtMs: number; speedMps?: number }>
  >()

  for (const report of reports) {
    for (const v of report._sampleVehicles ?? []) {
      seenCounts.set(v.vehicleKey, (seenCounts.get(v.vehicleKey) ?? 0) + 1)
      const list = tracks.get(v.vehicleKey) ?? []
      list.push({
        lat: v.lat,
        lon: v.lon,
        observedAtMs: v.observedAtMs,
        speedMps: v.speedMps,
      })
      tracks.set(v.vehicleKey, list)
    }
  }

  let vehiclesInEverySample = 0
  const suspectedStuckVehicles: string[] = []
  const intervalsSec: number[] = []

  for (const [vehicleKey, count] of seenCounts) {
    if (count === reports.length) vehiclesInEverySample++
    const samples = tracks.get(vehicleKey) ?? []
    if (samples.length >= 3) {
      const first = samples[0]!
      const allSameCoords = samples.every(
        (s) => Math.abs(s.lat - first.lat) < 1e-6 && Math.abs(s.lon - first.lon) < 1e-6,
      )
      const reportsMoving = samples.some((s) => (s.speedMps ?? 0) > 1.0)
      if (allSameCoords && reportsMoving) {
        suspectedStuckVehicles.push(vehicleKey)
      }
    }
    for (let i = 1; i < samples.length; i++) {
      const deltaSec = (samples[i]!.observedAtMs - samples[i - 1]!.observedAtMs) / 1000
      if (deltaSec > 0 && deltaSec <= 3600) {
        intervalsSec.push(round1(deltaSec))
      }
    }
  }

  intervalsSec.sort((a, b) => a - b)
  const firstAt = reports[0]?.checkedAtMs ?? 0
  const lastAt = reports[reports.length - 1]?.checkedAtMs ?? 0

  return {
    sampleCount: reports.length,
    totalDurationMs: Math.max(0, lastAt - firstAt),
    uniqueVehiclesSeen: seenCounts.size,
    vehiclesInEverySample,
    intermittentVehicles: seenCounts.size - vehiclesInEverySample,
    suspectedStuckVehicles: suspectedStuckVehicles.sort(),
    observedUpdateIntervalsSec: {
      count: intervalsSec.length,
      min: intervalsSec[0],
      p50: percentile(intervalsSec, 50),
      p95: percentile(intervalsSec, 95),
      max: intervalsSec[intervalsSec.length - 1],
    },
  }
}

export function formatValidationReport(
  report: FeedValidationReport,
  multiSample?: MultiSampleSummary,
): string {
  const lines: string[] = [
    `Mangaluru Feed Validation Report — ${report.providerId} (${report.detectedFormat})`,
    `Verdict: ${report.verdict}`,
    `Checked at: ${new Date(report.checkedAtMs).toISOString()}`,
    `Feed age: ${Math.round(report.feedAgeMs / 1000)}s`,
    '',
    `Totals: accepted=${report.totals.acceptedVehicles}, rejected=${report.totals.rejectedCount}, droppedDuplicates=${report.totals.droppedDuplicates}, unmappedRoutes=${report.totals.unmappedRouteCount}`,
    `Freshness: fresh=${report.freshness.freshCount} (${report.freshness.freshPctOfAccepted}%), delayed=${report.freshness.delayedCount}, aging=${report.freshness.agingCount}, staleRejected=${report.freshness.staleRejectedCount}, futureRejected=${report.freshness.futureRejectedCount}`,
    `Route mapping: exact=${report.mapping.routeMatchExact}, normalized=${report.mapping.routeMatchNormalized}, unmapped=${report.mapping.routeUnmapped} (${report.mapping.mappedRouteCoveragePct}% mapped, ${report.mapping.uniqueCatalogRoutesCovered}/${report.mapping.totalCatalogRoutes} catalog routes)`,
    `Operators: ${Object.entries(report.mapping.operatorBreakdown).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'}`,
    `Coordinates: nullIsland=${report.coordinates.nullIslandCount}, nearEdge=${report.coordinates.nearEdgeCount}`,
    `Privacy: rawSensitiveDetected=${report.privacy.sensitiveRawFieldsDetected.length}, leakedInOutput=${report.privacy.leakedFieldsInNormalizedOutput.length}`,
  ]

  if (report.mapping.sampleUnmappedRoutes.length > 0) {
    lines.push(`Sample unmapped routes: ${report.mapping.sampleUnmappedRoutes.join(', ')}`)
  }
  if (Object.keys(report.rejectedReasons).length > 0) {
    lines.push(
      `Rejected reasons: ${Object.entries(report.rejectedReasons)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ')}`,
    )
  }

  lines.push('', 'Gates:')
  for (const gate of report.gates) {
    lines.push(`  [${gate.status.toUpperCase()}] ${gate.id}: ${gate.summary}`)
  }

  if (multiSample) {
    lines.push(
      '',
      `Multi-sample (${multiSample.sampleCount} samples over ${Math.round(multiSample.totalDurationMs / 1000)}s):`,
      `  Unique vehicles: ${multiSample.uniqueVehiclesSeen} (always present=${multiSample.vehiclesInEverySample}, intermittent=${multiSample.intermittentVehicles})`,
      `  Suspected stuck GPS: ${multiSample.suspectedStuckVehicles.length}`,
      `  Update interval (sec): p50=${multiSample.observedUpdateIntervalsSec.p50 ?? 'n/a'}, p95=${multiSample.observedUpdateIntervalsSec.p95 ?? 'n/a'}`,
    )
  }

  return lines.join('\n')
}

interface CliArgs {
  file?: string
  provider?: MangaluruProxyProviderKey
  format: UpstreamFormat | 'auto'
  operator: OperatorId
  routesPath: string
  expectedFleetSize?: number
  samples: number
  intervalMs: number
  jsonOut?: string
}

const defaultRoutesPath = fileURLToPath(
  new URL('../../public/data/cities/mangaluru/bus/routes.json', import.meta.url),
)

function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    format: 'auto',
    operator: 'dk-private',
    routesPath: defaultRoutesPath,
    samples: 1,
    intervalMs: 15_000,
  }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    const next = argv[i + 1]
    switch (flag) {
      case '--file':
        args.file = next
        i++
        break
      case '--provider':
        if (next === 'mscl' || next === 'ksrtc' || next === 'chalo') {
          args.provider = next
          i++
        } else {
          throw new Error(`Invalid --provider "${next}". Expected mscl, ksrtc, or chalo.`)
        }
        break
      case '--format':
        if (next === 'json' || next === 'protobuf' || next === 'auto') {
          args.format = next
          i++
        } else {
          throw new Error(`Invalid --format "${next}". Expected json, protobuf, or auto.`)
        }
        break
      case '--operator':
        if (next === 'dk-private' || next === 'ksrtc-mangaluru') {
          args.operator = next
          i++
        } else {
          throw new Error(`Invalid --operator "${next}". Expected dk-private or ksrtc-mangaluru.`)
        }
        break
      case '--routes':
        args.routesPath = next ?? args.routesPath
        i++
        break
      case '--expected-fleet-size':
        args.expectedFleetSize = Number(next)
        i++
        break
      case '--samples':
        args.samples = Math.max(1, Math.min(20, Math.floor(Number(next) || 1)))
        i++
        break
      case '--interval-ms':
        args.intervalMs = Math.max(1_000, Math.min(300_000, Math.floor(Number(next) || 15_000)))
        i++
        break
      case '--json-out':
        args.jsonOut = next
        i++
        break
      case '--help':
      case '-h':
        printUsage()
        process.exit(0)
        break
      default:
        throw new Error(`Unknown flag: ${flag}`)
    }
  }
  return args
}

function printUsage(): void {
  console.log(`Usage:
  node server/mangaluru-proxy/validate-feed.ts --file <payload.json|payload.pb> [--format auto|json|protobuf] [--operator dk-private|ksrtc-mangaluru] [--expected-fleet-size N] [--json-out report.json]
  node server/mangaluru-proxy/validate-feed.ts --provider <mscl|ksrtc|chalo> [--samples N] [--interval-ms M] [--expected-fleet-size N] [--json-out report.json]`)
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

async function runCli(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  if ((!args.file && !args.provider) || (args.file && args.provider)) {
    printUsage()
    process.exit(1)
  }

  const packed = JSON.parse(readFileSync(args.routesPath, 'utf8')) as PackedBusRoutes
  const routes = unpackBusRoutes(packed).routes

  if (args.file) {
    const rawBytes = new Uint8Array(readFileSync(args.file))
    const report = validateRawFeedPayload(rawBytes, {
      providerId: `file:${args.file}`,
      fallbackOperatorId: args.operator,
      routes,
      format: args.format,
      expectedFleetSize: args.expectedFleetSize,
    })
    if (args.jsonOut) {
      writeFileSync(args.jsonOut, JSON.stringify(report, null, 2))
    }
    console.log(formatValidationReport(report))
    process.exit(report.verdict === 'NO_GO' ? 1 : 0)
  }

  const config = loadMangaluruProxyConfig(process.env)
  const provider = config.providers[args.provider!]
  if (!provider.configured) {
    console.error(
      `[validate-feed] Provider "${provider.key}" is disabled/unconfigured: ${provider.disabledReason ?? 'missing credentials'}`,
    )
    process.exit(1)
  }

  const secrets = [provider.credential].filter(Boolean)
  const reports: FeedValidationReport[] = []
  for (let i = 0; i < args.samples; i++) {
    if (i > 0) await sleep(args.intervalMs)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), config.upstreamTimeoutMs)
    try {
      const res = await fetch(provider.upstreamUrl, {
        method: 'GET',
        cache: 'no-store',
        headers: buildUpstreamHeaders(provider),
        signal: controller.signal,
      })
      if (!res.ok) {
        throw new Error(`Upstream HTTP ${res.status}`)
      }
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.byteLength > config.maxUpstreamBytes) {
        throw new Error(`Upstream response exceeded max bytes (${config.maxUpstreamBytes})`)
      }
      reports.push(
        validateRawFeedPayload(bytes, {
          providerId: provider.providerId,
          fallbackOperatorId: provider.fallbackOperatorId,
          routes,
          format: args.format === 'auto' ? provider.upstreamFormat : args.format,
          expectedFleetSize: args.expectedFleetSize,
          includeSampleVehicles: args.samples > 1,
        }),
      )
    } catch (error) {
      const msg = error instanceof Error ? redactSecrets(error.message, secrets) : 'fetch_failed'
      console.error(`[validate-feed] Sample ${i + 1}/${args.samples} failed: ${msg}`)
      process.exit(1)
    } finally {
      clearTimeout(timer)
    }
  }

  const finalReport = reports[reports.length - 1]!
  const multiSample = reports.length > 1 ? summarizeMultiSampleRun(reports) : undefined
  const cleanReport = { ...finalReport }
  delete cleanReport._sampleVehicles

  if (args.jsonOut) {
    writeFileSync(args.jsonOut, JSON.stringify({ report: cleanReport, multiSample }, null, 2))
  }
  console.log(formatValidationReport(cleanReport, multiSample))
  process.exit(cleanReport.verdict === 'NO_GO' ? 1 : 0)
}

const isDirectExecution =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectExecution) {
  runCli().catch((error) => {
    console.error(`[validate-feed] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}
