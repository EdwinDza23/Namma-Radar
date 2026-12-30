import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import {
  formatValidationReport,
  summarizeMultiSampleRun,
  validateRawFeedPayload,
} from '../../server/mangaluru-proxy/validate-feed.ts'
import { MANGALURU_SENSITIVE_FIELD_DENYLIST } from '../../src/cities/mangaluru/proxy-contract.ts'
import { unpackBusRoutes, type PackedBusRoutes } from '../../src/features/bmtc/bus-network.ts'

const packedMlrRoutes = JSON.parse(
  readFileSync(new URL('../../public/data/cities/mangaluru/bus/routes.json', import.meta.url), 'utf8'),
) as PackedBusRoutes
const mlrRoutes = unpackBusRoutes(packedMlrRoutes).routes

const enc = new TextEncoder()

function toJsonBytes(obj: unknown): Uint8Array {
  return enc.encode(JSON.stringify(obj))
}

describe('Mangaluru Phase 9 real-feed validator', () => {
  const nowMs = Date.parse('2026-12-28T10:00:00Z')

  it('produces GO for clean, fresh, well-mapped JSON payload and proves sensitive fields are stripped', () => {
    const sensitiveExtras: Record<string, string> = {}
    for (const field of MANGALURU_SENSITIVE_FIELD_DENYLIST) {
      sensitiveExtras[field] = `RAW-${field}`
    }

    const payload = {
      timestamp: nowMs - 5_000,
      vehicles: [
        {
          vehicle_id: 'KA19-201',
          route_no: '2C',
          agency: 'DKBOA',
          lat: 12.9141,
          lon: 74.856,
          speed_kmh: 28,
          observed_at: nowMs - 15_000,
          ...sensitiveExtras,
        },
        {
          vehicle_id: 'KA19-202',
          route_id: 'mlr-1a',
          agency: 'KSRTC',
          lat: 12.8703,
          lon: 74.8435,
          speed_kmh: 22,
          observed_at: nowMs - 25_000,
        },
      ],
    }

    const report = validateRawFeedPayload(toJsonBytes(payload), {
      providerId: 'mscl-validation-test',
      fallbackOperatorId: 'dk-private',
      routes: mlrRoutes,
      nowMs,
      expectedFleetSize: 4,
    })

    assert.equal(report.verdict, 'GO')
    assert.equal(report.detectedFormat, 'json')
    assert.equal(report.totals.acceptedVehicles, 2)
    assert.equal(report.totals.rejectedCount, 0)
    assert.equal(report.mapping.mappedRouteCoveragePct, 100)
    assert.equal(report.mapping.operatorBreakdown['dk-private'], 1)
    assert.equal(report.mapping.operatorBreakdown['ksrtc-mangaluru'], 1)
    assert.equal(report.freshness.freshCount, 2)
    assert.equal(report.coverage.freshPctOfExpected, 50)
    assert.equal(report.privacy.piiGatePassed, true)
    assert.ok(report.privacy.sensitiveRawFieldsDetected.length > 0)
    assert.equal(report.privacy.leakedFieldsInNormalizedOutput.length, 0)

    const formatted = formatValidationReport(report)
    assert.match(formatted, /Verdict: GO/)
    assert.match(formatted, /\[PASS\] pii_removal/)
  })

  it('flags NO_GO on stale/low-coverage/unmapped feeds and detects null island & duplicates', () => {
    const payload = {
      timestamp: nowMs - 5_000,
      vehicles: [
        {
          vehicle_id: 'KA19-301',
          route_no: 'UNKNOWN-999Z',
          lat: 12.9141,
          lon: 74.856,
          observed_at: nowMs - 200_000, // aging (not fresh)
        },
        {
          // Duplicate of KA19-301
          vehicle_id: 'KA19-301',
          route_no: 'UNKNOWN-999Z',
          lat: 12.915,
          lon: 74.857,
          observed_at: nowMs - 190_000,
        },
        {
          // Null island (0,0) -> out of bounds
          vehicle_id: 'KA19-000',
          route_no: '2C',
          lat: 0,
          lon: 0,
          observed_at: nowMs - 10_000,
        },
        {
          // Stale > 240s
          vehicle_id: 'KA19-OLD',
          route_no: '2C',
          lat: 12.9141,
          lon: 74.856,
          observed_at: nowMs - 400_000,
        },
      ],
    }

    const report = validateRawFeedPayload(toJsonBytes(payload), {
      providerId: 'mscl-bad-sample',
      fallbackOperatorId: 'dk-private',
      routes: mlrRoutes,
      nowMs,
      expectedFleetSize: 50,
    })

    assert.equal(report.verdict, 'NO_GO')
    assert.equal(report.totals.acceptedVehicles, 1)
    assert.equal(report.totals.droppedDuplicates, 1)
    assert.equal(report.totals.rejectedCount, 2)
    assert.equal(report.coordinates.nullIslandCount, 1)
    assert.equal(report.freshness.staleRejectedCount, 1)
    assert.deepEqual(report.mapping.sampleUnmappedRoutes, ['UNKNOWN-999Z'])
    assert.equal(report.coverage.freshPctOfExpected, 0)
  })

  it('summarizes multi-sample reporting frequency and flags suspected stuck GPS', () => {
    const t0 = nowMs
    const samples = [0, 30_000, 60_000].map((offset) =>
      validateRawFeedPayload(
        toJsonBytes({
          timestamp: t0 + offset,
          vehicles: [
            {
              vehicle_id: 'MOVING-1',
              route_no: '2C',
              lat: 12.9141 + offset / 1_000_000,
              lon: 74.856,
              speed_kmh: 25,
              observed_at: t0 + offset - 5_000,
            },
            {
              vehicle_id: 'STUCK-1',
              route_no: '2C',
              lat: 12.91,
              lon: 74.85,
              speed_kmh: 18, // reports moving but coordinates never change
              observed_at: t0 + offset - 5_000,
            },
          ],
        }),
        {
          providerId: 'mscl-multi',
          fallbackOperatorId: 'dk-private',
          routes: mlrRoutes,
          nowMs: t0 + offset,
          includeSampleVehicles: true,
        },
      ),
    )

    const summary = summarizeMultiSampleRun(samples)
    assert.equal(summary.sampleCount, 3)
    assert.equal(summary.uniqueVehiclesSeen, 2)
    assert.equal(summary.vehiclesInEverySample, 2)
    assert.equal(summary.intermittentVehicles, 0)
    assert.deepEqual(summary.suspectedStuckVehicles, ['mangaluru:dk-private:STUCK-1'])
    assert.equal(summary.observedUpdateIntervalsSec.p50, 30)
  })
})
