import { distanceMeters, headingDifference } from '../geo.ts'
import type { GeoPoint, TrackingFreshnessState } from '../models/index.ts'

export type EtaConfidence = 'high' | 'medium' | 'low' | 'none'

export type EtaGeometrySource = 'route_shape' | 'stop_sequence' | 'straight_line_fallback' | 'none'

export type EtaEvidenceSource =
  | 'live_gps_speed'
  | 'historical_speed'
  | 'schedule_timetable'
  | 'unavailable'

export interface EtaCalculationInput {
  /** Current vehicle position (when available). */
  vehiclePosition?: GeoPoint
  /** Current target stop position (used for straight-line fallback when route distance is missing). */
  targetStopPosition?: GeoPoint
  /** Along-route remaining distance in metres (preferred over straight-line distance). */
  routeDistanceMeters?: number
  /** Geometry source for `routeDistanceMeters` or fallback. */
  geometrySource?: EtaGeometrySource
  /** Vehicle tracking freshness state. */
  trackingState: TrackingFreshnessState
  /** GPS timestamp (epoch ms) of the vehicle report, if live. */
  observedAtMs?: number
  /** Evaluation timestamp (epoch ms). */
  nowMs?: number
  /** Freshness threshold in seconds beyond which GPS is considered aged (uncertainty grows). */
  freshThresholdSec?: number
  /** Stale threshold in seconds beyond which live GPS ETA is withheld. */
  staleThresholdSec?: number
  /** Current reported or smoothed speed in m/s (only supply real measurements). */
  speedMps?: number
  /** Vehicle heading in degrees [0, 360) when supplied. */
  headingDeg?: number
  /** Expected route heading in degrees [0, 360) at vehicle position, if matched. */
  routeHeadingDeg?: number
  /** True when the vehicle is off the matched route shape. */
  isOffRoute?: boolean
  /** Number of intermediate stops remaining before the target stop (accounts for dwell uncertainty). */
  stopsRemaining?: number
  /** Optional historical mean speed in m/s from a verified dataset (never fabricate!). */
  historicalSpeedMps?: number
  /** Attribution label for the historical dataset when supplied. */
  historicalSourceLabel?: string
  /** Optional scheduled arrival time (epoch ms) from an official timetable/calendar. */
  scheduledArrivalAtMs?: number
  /** Whether to emit an explicitly labelled straight-line fallback when route geometry is missing. */
  allowStraightLineFallback?: boolean
  /** Minimum plausible vehicle speed (m/s) for live speed projection. */
  minSpeedMps?: number
  /** Maximum plausible urban vehicle speed (m/s) clamping outliers. */
  maxSpeedMps?: number
}

export interface EtaResult {
  /** Whether a usable ETA was calculated. */
  available: boolean
  /** Point estimate in rounded whole minutes (undefined when unavailable). */
  minutes?: number
  /** Lower bound of uncertainty interval (whole minutes). */
  minMinutes?: number
  /** Upper bound of uncertainty interval (whole minutes). */
  maxMinutes?: number
  /** Whether uncertainty is high enough that UI should display the range (e.g. "4–7 min"). */
  showRange: boolean
  /** Distance used for the calculation (metres). */
  distanceMeters?: number
  /** Whether `distanceMeters` came from a verified route shape, stop sequence, or straight-line fallback. */
  geometrySource: EtaGeometrySource
  /** Highest-priority evidence actually used to produce the ETA. */
  evidenceSource: EtaEvidenceSource
  /** Canonical freshness/provenance label for display (never upgrades scheduled/estimated to LIVE). */
  trackingState: TrackingFreshnessState
  /** Reliability rating. */
  confidence: EtaConfidence
  /** Timestamp (epoch ms) of the underlying vehicle GPS report or timetable evaluation. */
  lastUpdatedAtMs?: number
  /** Plain-language explanation of the evidence used or why ETA is unavailable. */
  basis: string
}

const DEFAULT_MIN_SPEED_MPS = 1.5
const DEFAULT_MAX_SPEED_MPS = 14.0
const DEFAULT_FRESH_SEC = 60
const DEFAULT_STALE_SEC = 180
/** Typical per-stop uncertainty buffer (seconds) added to range spread only, not fabricated dwell. */
const PER_STOP_UNCERTAINTY_SEC = 18

function unavailableEta(
  trackingState: TrackingFreshnessState,
  basis: string,
  lastUpdatedAtMs?: number,
  geometrySource: EtaGeometrySource = 'none',
): EtaResult {
  return {
    available: false,
    showRange: false,
    geometrySource,
    evidenceSource: 'unavailable',
    trackingState,
    confidence: 'none',
    lastUpdatedAtMs,
    basis,
  }
}

function clampMinutes(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 1
  return Math.max(1, Math.round(seconds / 60))
}

/**
 * Shared, evidence-based ETA engine across cities, operators, and modes.
 *
 * Evidence priority:
 * 1. Actual live vehicle position + verified speed along route geometry (`LIVE`).
 * 2. Historical speed dataset along route geometry (`ESTIMATED`, only when explicitly supplied).
 * 3. Verified timetable/schedule arrival time (`SCHEDULED`, never labeled as live).
 * 4. Explicitly labelled straight-line fallback (`ESTIMATED`, low confidence, wide range).
 *
 * Invariants:
 * - Never fabricates speeds, traffic conditions, or live ETAs when GPS is stale or off-route.
 * - Withholds live ETA when vehicle speed is missing/stopped unless verified historical/schedule
 *   evidence is explicitly supplied.
 */
export function calculateEta(input: EtaCalculationInput): EtaResult {
  const nowMs = input.nowMs ?? Date.now()
  const freshThresholdSec = input.freshThresholdSec ?? DEFAULT_FRESH_SEC
  const staleThresholdSec = input.staleThresholdSec ?? DEFAULT_STALE_SEC
  const minSpeedMps = input.minSpeedMps ?? DEFAULT_MIN_SPEED_MPS
  const maxSpeedMps = input.maxSpeedMps ?? DEFAULT_MAX_SPEED_MPS
  const lastUpdatedAtMs = input.observedAtMs

  // 1. Check off-route or wrong-direction conditions for live vehicles.
  if (input.isOffRoute) {
    if (input.scheduledArrivalAtMs !== undefined && Number.isFinite(input.scheduledArrivalAtMs)) {
      const remainingSec = (input.scheduledArrivalAtMs - nowMs) / 1000
      if (remainingSec > -60) {
        const mins = Math.max(0, Math.round(remainingSec / 60))
        return {
          available: true,
          minutes: mins,
          minMinutes: Math.max(0, mins - 2),
          maxMinutes: mins + 3,
          showRange: true,
          geometrySource: input.geometrySource ?? 'none',
          evidenceSource: 'schedule_timetable',
          trackingState: 'SCHEDULED',
          confidence: 'low',
          lastUpdatedAtMs,
          basis: 'Vehicle appears off-route; showing timetable schedule only.',
        }
      }
    }
    return unavailableEta(
      input.trackingState,
      'Vehicle appears off the matched route; ETA unavailable.',
      lastUpdatedAtMs,
      input.geometrySource ?? 'none',
    )
  }

  // Wrong-direction check when both headings are available.
  if (
    input.headingDeg !== undefined &&
    input.routeHeadingDeg !== undefined &&
    Number.isFinite(input.headingDeg) &&
    Number.isFinite(input.routeHeadingDeg) &&
    headingDifference(input.headingDeg, input.routeHeadingDeg) > 120
  ) {
    return unavailableEta(
      input.trackingState,
      'Vehicle heading opposes matched route direction; ETA unavailable.',
      lastUpdatedAtMs,
      input.geometrySource ?? 'none',
    )
  }

  // 2. Determine distance and geometry provenance.
  let usedDistanceMeters: number | undefined
  let geometrySource: EtaGeometrySource = 'none'

  if (
    input.routeDistanceMeters !== undefined &&
    Number.isFinite(input.routeDistanceMeters) &&
    input.routeDistanceMeters >= 0
  ) {
    usedDistanceMeters = input.routeDistanceMeters
    geometrySource = input.geometrySource && input.geometrySource !== 'none'
      ? input.geometrySource
      : 'route_shape'
  } else if (
    input.allowStraightLineFallback !== false &&
    input.vehiclePosition &&
    input.targetStopPosition
  ) {
    usedDistanceMeters = distanceMeters(
      input.vehiclePosition.lat,
      input.vehiclePosition.lon,
      input.targetStopPosition.lat,
      input.targetStopPosition.lon,
    )
    geometrySource = 'straight_line_fallback'
  }

  const ageSec =
    input.observedAtMs !== undefined && Number.isFinite(input.observedAtMs)
      ? Math.max(0, (nowMs - input.observedAtMs) / 1000)
      : undefined
  const isStaleLive =
    input.trackingState === 'STALE' ||
    (input.trackingState === 'LIVE' && ageSec !== undefined && ageSec > staleThresholdSec)

  // 3. Priority 1: Live GPS position + fresh reliable speed.
  if (
    input.trackingState === 'LIVE' &&
    !isStaleLive &&
    usedDistanceMeters !== undefined &&
    input.speedMps !== undefined &&
    Number.isFinite(input.speedMps) &&
    input.speedMps >= minSpeedMps
  ) {
    const clampedSpeed = Math.min(maxSpeedMps, input.speedMps)
    const rawSec = usedDistanceMeters / clampedSpeed
    // Account for elapsed time since the GPS fix was observed.
    const effectiveSec = ageSec !== undefined ? Math.max(15, rawSec - ageSec * 0.5) : rawSec
    const isStraightLine = geometrySource === 'straight_line_fallback'
    const isAged = ageSec !== undefined && ageSec > freshThresholdSec
    const stopsUncertaintySec = Math.max(0, (input.stopsRemaining ?? 0) * PER_STOP_UNCERTAINTY_SEC)

    // Uncertainty spread grows with age, straight-line geometry, low speed, and intermediate stops.
    let spreadFraction = isStraightLine ? 0.35 : isAged ? 0.25 : 0.15
    if (clampedSpeed < 3.5) spreadFraction += 0.12
    const minSec = Math.max(30, effectiveSec * (1 - spreadFraction * 0.6))
    const maxSec = effectiveSec * (1 + spreadFraction) + stopsUncertaintySec

    const minutes = clampMinutes(effectiveSec)
    const minMinutes = clampMinutes(minSec)
    const maxMinutes = Math.max(minutes, clampMinutes(maxSec))

    const confidence: EtaConfidence = isStraightLine
      ? 'low'
      : isAged || clampedSpeed < 3.5
        ? 'medium'
        : 'high'
    const showRange = confidence !== 'high' || maxMinutes - minMinutes >= 2

    return {
      available: true,
      minutes,
      minMinutes,
      maxMinutes,
      showRange,
      distanceMeters: usedDistanceMeters,
      geometrySource,
      evidenceSource: 'live_gps_speed',
      trackingState: isStraightLine ? 'ESTIMATED' : 'LIVE',
      confidence,
      lastUpdatedAtMs,
      basis: isStraightLine
        ? 'Estimated from straight-line distance and live speed (route geometry unavailable).'
        : isAged
          ? 'Calculated along route using delayed GPS speed report.'
          : 'Calculated along route using recent GPS position and speed.',
    }
  }

  // 4. Priority 2: Explicitly supplied historical travel-time speed dataset.
  if (
    !isStaleLive &&
    usedDistanceMeters !== undefined &&
    input.historicalSpeedMps !== undefined &&
    Number.isFinite(input.historicalSpeedMps) &&
    input.historicalSpeedMps >= minSpeedMps
  ) {
    const clampedHistSpeed = Math.min(maxSpeedMps, input.historicalSpeedMps)
    const effectiveSec = usedDistanceMeters / clampedHistSpeed
    const stopsUncertaintySec = Math.max(0, (input.stopsRemaining ?? 0) * PER_STOP_UNCERTAINTY_SEC)
    const isStraightLine = geometrySource === 'straight_line_fallback'
    const spread = isStraightLine ? 0.4 : 0.28
    const minutes = clampMinutes(effectiveSec)
    const minMinutes = clampMinutes(effectiveSec * (1 - spread * 0.5))
    const maxMinutes = Math.max(minutes + 1, clampMinutes(effectiveSec * (1 + spread) + stopsUncertaintySec))
    return {
      available: true,
      minutes,
      minMinutes,
      maxMinutes,
      showRange: true,
      distanceMeters: usedDistanceMeters,
      geometrySource,
      evidenceSource: 'historical_speed',
      trackingState: 'ESTIMATED',
      confidence: 'low',
      lastUpdatedAtMs,
      basis: input.historicalSourceLabel
        ? `Estimated from historical speed (${input.historicalSourceLabel}); live speed unavailable.`
        : 'Estimated from historical travel-time dataset; live speed unavailable.',
    }
  }

  // 5. Priority 3: Verified timetable / schedule arrival time (never presented as live GPS).
  if (
    input.scheduledArrivalAtMs !== undefined &&
    Number.isFinite(input.scheduledArrivalAtMs)
  ) {
    const remainingSec = (input.scheduledArrivalAtMs - nowMs) / 1000
    if (remainingSec >= -60) {
      const minutes = Math.max(0, Math.round(remainingSec / 60))
      return {
        available: true,
        minutes,
        minMinutes: minutes,
        maxMinutes: minutes,
        showRange: false,
        distanceMeters: usedDistanceMeters,
        geometrySource,
        evidenceSource: 'schedule_timetable',
        trackingState: 'SCHEDULED',
        confidence: 'medium',
        lastUpdatedAtMs: input.scheduledArrivalAtMs,
        basis: 'Timetable schedule only (not a live GPS ETA).',
      }
    }
  }

  // 6. Honest unavailable states explaining why no ETA can be emitted.
  if (input.trackingState === 'UNAVAILABLE') {
    return unavailableEta('UNAVAILABLE', 'Live tracking is unavailable.', lastUpdatedAtMs, geometrySource)
  }
  if (isStaleLive) {
    return unavailableEta(
      'STALE',
      'Last GPS update is stale; ETA paused until a fresh report arrives.',
      lastUpdatedAtMs,
      geometrySource,
    )
  }
  if (usedDistanceMeters === undefined) {
    return unavailableEta(
      input.trackingState,
      'Route geometry and stop coordinates are unavailable for ETA calculation.',
      lastUpdatedAtMs,
      'none',
    )
  }
  return unavailableEta(
    input.trackingState,
    'Reliable vehicle speed is unavailable; ETA withheld.',
    lastUpdatedAtMs,
    geometrySource,
  )
}

/** Formats an ETA result concisely for UI readouts (e.g. "~4 min", "4–7 min", or "Unavailable"). */
export function formatEtaLabel(eta: EtaResult | undefined): string {
  if (!eta || !eta.available || eta.minutes === undefined) return 'ETA unavailable'
  const prefix = eta.evidenceSource === 'schedule_timetable' ? 'Sched. ' : '~'
  if (eta.showRange && eta.minMinutes !== undefined && eta.maxMinutes !== undefined && eta.maxMinutes > eta.minMinutes) {
    return `${prefix}${eta.minMinutes}–${eta.maxMinutes} min`
  }
  return `${prefix}${eta.minutes} min`
}
