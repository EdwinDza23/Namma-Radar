import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import {
  classifyBusFreshness,
  computeBusTripProgress,
} from '../../src/routeProgress.ts'
import {
  computeJourneyMetrics,
  findNearestStopPlace,
  formatDistanceLabel,
  type JourneyOption,
} from '../../src/features/bmtc/bmtc-helpers.ts'
import type { Pattern, Route, Stop, Vehicle } from '../../src/types.ts'

const stopsList: Stop[] = [
  { id: 'S1', name: 'Majestic', lat: 12.9767, lon: 77.5713, routes: ['R1'] },
  { id: 'S2', name: 'Corporation', lat: 12.9767, lon: 77.5863, routes: ['R1'] },
  { id: 'S3', name: 'MG Road', lat: 12.9767, lon: 77.6063, routes: ['R1', 'R2'] },
  { id: 'S4', name: 'Indiranagar', lat: 12.9767, lon: 77.6383, routes: ['R1', 'R2'] },
  { id: 'S5', name: 'Whitefield', lat: 12.9767, lon: 77.7000, routes: ['R2'] },
]
const stopMap = new Map(stopsList.map((s) => [s.id, s]))

const routeR1: Route = {
  id: 'R1',
  number: '500-A',
  name: 'Majestic ⇔ Indiranagar',
  color: '136e55',
  patternCount: 1,
  patternBucket: 0,
}
const routeR2: Route = {
  id: 'R2',
  number: '335-E',
  name: 'MG Road ⇔ Whitefield',
  color: '1479c9',
  patternCount: 1,
  patternBucket: 0,
}
const pattern1: Pattern = {
  id: 'P1',
  routeId: 'R1',
  direction: '0',
  headsign: 'Indiranagar',
  shapeId: 'SH1',
  stopIds: ['S1', 'S2', 'S3', 'S4'],
}
const pattern2: Pattern = {
  id: 'P2',
  routeId: 'R2',
  direction: '0',
  headsign: 'Whitefield',
  shapeId: 'SH2',
  stopIds: ['S3', 'S4', 'S5'],
}

const corridorLine: [number, number][] = [
  [77.5713, 12.9767],
  [77.5863, 12.9767],
  [77.6063, 12.9767],
  [77.6383, 12.9767],
]

describe('BMTC live bus freshness classification', () => {
  test('classifies live, delayed, and stale thresholds accurately', () => {
    assert.equal(classifyBusFreshness(0), 'live')
    assert.equal(classifyBusFreshness(60), 'live')
    assert.equal(classifyBusFreshness(61), 'delayed')
    assert.equal(classifyBusFreshness(150), 'delayed')
    assert.equal(classifyBusFreshness(151), 'stale')
  })
})

describe('BMTC trip progress and honest ETA gating', () => {
  test('tracks completed, next, and upcoming stops with progress percentage and ETA', () => {
    const nowSec = 1_700_000_000
    const vehicle: Vehicle = {
      id: 'BUS-101',
      routeId: 'R1',
      tripId: 'T1',
      lat: 12.9767,
      lon: 77.5963, // midway between Corporation (S2) and MG Road (S3)
      bearing: 90,
      speed: 6.5, // ~23.4 km/h
      timestamp: nowSec - 12,
    }
    const progress = computeBusTripProgress(pattern1, corridorLine, stopMap, vehicle, {
      nowSec,
    })
    assert(progress)
    assert.equal(progress.freshness, 'live')
    assert.equal(progress.isFreshLive, true)
    assert.equal(progress.status, 'on_route')
    assert.equal(progress.originStop?.id, 'S1')
    assert.equal(progress.destinationStop?.id, 'S4')
    assert.equal(progress.nextStop?.id, 'S3')
    assert.equal(progress.completedCount, 2)
    assert.deepEqual(
      progress.stopStates.map((s) => s.state),
      ['completed', 'completed', 'next', 'upcoming'],
    )
    assert(progress.progressPercent > 30 && progress.progressPercent < 45)
    assert(progress.nextStopEtaMinutes !== undefined && progress.nextStopEtaMinutes >= 1)
    assert.equal(progress.stopStates[0]?.etaMinutes, undefined)
    assert(progress.stopStates[2]?.distanceFromBusMeters! > 900)
  })

  test('never fabricates ETAs when data is stale or vehicle is stopped', () => {
    const nowSec = 1_700_000_000
    const staleBus: Vehicle = {
      id: 'BUS-STALE',
      routeId: 'R1',
      tripId: 'T1',
      lat: 12.9767,
      lon: 77.5963,
      speed: 7,
      timestamp: nowSec - 210,
    }
    const staleProgress = computeBusTripProgress(pattern1, corridorLine, stopMap, staleBus, {
      nowSec,
    })
    assert(staleProgress)
    assert.equal(staleProgress.freshness, 'stale')
    assert.equal(staleProgress.isFreshLive, false)
    assert.equal(staleProgress.nextStopEtaMinutes, undefined)

    const stoppedBus: Vehicle = { ...staleBus, timestamp: nowSec - 10, speed: 0 }
    const stoppedProgress = computeBusTripProgress(pattern1, corridorLine, stopMap, stoppedBus, {
      nowSec,
    })
    assert(stoppedProgress)
    assert.equal(stoppedProgress.freshness, 'live')
    assert.equal(stoppedProgress.nextStopEtaMinutes, undefined)
  })

  test('detects off-route vehicles without marking stops completed or inventing ETAs', () => {
    const nowSec = 1_700_000_000
    const offRoute: Vehicle = {
      id: 'BUS-OFF',
      routeId: 'R1',
      tripId: 'T1',
      lat: 12.9900, // ~1.5 km north of corridor
      lon: 77.5963,
      speed: 8,
      timestamp: nowSec - 8,
    }
    const progress = computeBusTripProgress(pattern1, corridorLine, stopMap, offRoute, {
      nowSec,
    })
    assert(progress)
    assert.equal(progress.status, 'off_route')
    assert.equal(progress.completedCount, 0)
    assert.equal(progress.nextStop, undefined)
    assert.equal(progress.nextStopEtaMinutes, undefined)
  })

  test('marks bus completed once past the final stop', () => {
    const nowSec = 1_700_000_000
    const arrived: Vehicle = {
      id: 'BUS-END',
      routeId: 'R1',
      tripId: 'T1',
      lat: 12.9767,
      lon: 77.6383,
      speed: 0.5,
      timestamp: nowSec - 5,
    }
    const progress = computeBusTripProgress(pattern1, corridorLine, stopMap, arrived, {
      nowSec,
    })
    assert(progress)
    assert.equal(progress.status, 'completed')
    assert.equal(progress.completedCount, 4)
    assert(progress.progressPercent >= 99)
  })
})

describe('BMTC journey metrics and map stop lookup', () => {
  test('computes distance, transfers, walking, and duration range for direct and transfer trips', () => {
    const direct: JourneyOption[] = [{ route: routeR1, pattern: pattern1, stopCount: 3 }]
    const dm = computeJourneyMetrics(direct, stopMap)
    assert.equal(dm.transfers, 0)
    assert.equal(dm.totalStops, 3)
    assert(dm.totalDistanceMeters > 7000 && dm.totalDistanceMeters < 11000)
    assert(dm.estMinMinutes >= 15 && dm.estMaxMinutes > dm.estMinMinutes)

    const transfer: JourneyOption[] = [
      {
        route: routeR1,
        pattern: pattern1,
        stopCount: 2,
        walk: { boardStopId: 'S1', boardMeters: 120, alightStopId: 'S3', alightMeters: 0 },
      },
      {
        route: routeR2,
        pattern: pattern2,
        stopCount: 2,
        walk: { boardStopId: 'S3', boardMeters: 80, alightStopId: 'S5', alightMeters: 150 },
      },
    ]
    const tm = computeJourneyMetrics(transfer, stopMap)
    assert.equal(tm.transfers, 1)
    assert.equal(tm.totalStops, 4)
    assert.equal(tm.walkDistanceMeters, 350)
    assert(tm.totalDistanceMeters > dm.totalDistanceMeters)
    assert(tm.estMinMinutes > dm.estMinMinutes)
  })

  test('finds nearest stop for map picking and formats distances cleanly', () => {
    const nearest = findNearestStopPlace(stopsList, 12.9768, 77.6061)
    assert.equal(nearest?.stop.id, 'S3')
    assert.equal(formatDistanceLabel(42), '40 m')
    assert.equal(formatDistanceLabel(1480), '1.5 km')
    assert.equal(formatDistanceLabel(12400), '12 km')
  })
})
