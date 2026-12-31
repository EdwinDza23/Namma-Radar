import { describe, expect, test } from 'vitest'
import {
  cleanTrips,
  findSharedTimetables,
  isUsableShape,
  rateConfidence,
  removalReasons,
  removeDuplicates,
  type CleanTrip,
} from '../scripts/data/clean.ts'
import type { Trip } from '../scripts/data/gtfs.ts'
import { makeTrip, sampleFeed } from './helpers.ts'

const feed = sampleFeed()
const codes = (trip: Trip) => removalReasons(trip, feed).map((reason) => reason.code)
const cleanOne = (trip: Trip): CleanTrip => cleanTrips(feed, [trip]).trips[0]!

describe('trips that are removed', () => {
  test('a normal trip has no reason to be removed', () => {
    expect(codes(makeTrip(['A', '10:00:00'], ['B', '10:05:00'], ['C', '10:10:00']))).toEqual([])
  })
  test('gap over 60 minutes, but not exactly 60', () => {
    expect(codes(makeTrip(['A', '10:00:00'], ['B', '11:00:01']))).toEqual(['GAP_OVER_60'])
    expect(codes(makeTrip(['A', '10:00:00'], ['B', '11:00:00']))).toEqual([])
  })
  test('the gap is measured from departure, not arrival', () => {
    expect(codes(makeTrip(['A', '10:00:00', '10:30:00'], ['B', '11:20:00']))).toEqual([])
  })
  test('the report names the longest gap', () => {
    const [reason] = removalReasons(makeTrip(['A', '10:00:00'], ['B', '11:10:00'], ['C', '12:40:00']), feed)
    expect(reason!.detail).toBe('90 min, Sample Market → Sample Library')
  })
  test('time going backwards between stops, or at one stop', () => {
    expect(codes(makeTrip(['A', '10:05:00'], ['B', '10:00:00']))).toEqual(['BACKWARD_TIME'])
    expect(codes(makeTrip(['A', '10:05:00', '10:04:00'], ['B', '10:10:00']))).toEqual(['BACKWARD_TIME'])
  })
  test('fewer than 2 stops', () => {
    expect(codes(makeTrip())).toEqual(['TOO_FEW_STOPS'])
    expect(codes(makeTrip(['A', '10:00:00']))).toEqual(['TOO_FEW_STOPS'])
  })
  test('a stop that is unknown or has no coordinates', () => {
    expect(codes(makeTrip(['A', '10:00:00'], ['nowhere', '10:05:00']))).toEqual(['MISSING_STOP'])
    expect(codes(makeTrip(['A', '10:00:00'], ['X', '10:05:00']))).toEqual(['MISSING_STOP'])
  })
  test('implied speed over 80 km/h', () => {
    // A to B is 1,084 m: 78 km/h in 50 s and 81 km/h in 48 s.
    expect(codes(makeTrip(['A', '10:00:00'], ['B', '10:00:50']))).toEqual([])
    expect(codes(makeTrip(['A', '10:00:00'], ['B', '10:00:48']))).toEqual(['SPEED_OVER_80'])
    expect(codes(makeTrip(['A', '10:00:00'], ['B', '10:00:00']))).toEqual(['SPEED_OVER_80'])
  })
  test('an unreadable time or unknown route', () => {
    expect(codes(makeTrip(['A', '10:00:00'], ['B', '']))).toEqual(['UNREADABLE_TIME'])
    expect(codes({ ...makeTrip(['A', '10:00:00'], ['B', '10:05:00']), routeId: 'gone' })).toEqual(['UNKNOWN_ROUTE'])
  })
  test('every reason is listed', () => {
    expect(codes(makeTrip(['A', '10:00:00'], ['B', '09:00:00'], ['C', '10:30:00']))).toEqual([
      'BACKWARD_TIME',
      'GAP_OVER_60',
    ])
  })
})

describe('trips that are flagged but kept', () => {
  const flags = (trip: Trip) => cleanOne(trip).flags
  test('gap of 30 to 60 minutes', () => {
    expect(flags(makeTrip(['A', '10:00:00'], ['B', '10:29:59']))).toEqual([])
    expect(flags(makeTrip(['A', '10:00:00'], ['B', '10:30:00']))).toEqual(['GAP_30_60'])
    expect(flags(makeTrip(['A', '10:00:00'], ['B', '11:00:00']))).toEqual(['GAP_30_60'])
  })
  test('longer than 4 hours', () => {
    const stops = (last: string) =>
      makeTrip(
        ...Array.from({ length: 9 }, (_, i): [string, string] => ['AB'[i % 2]!, `${8 + Math.floor((i * 29) / 60)}:${String((i * 29) % 60).padStart(2, '0')}:00`]),
        ['B', last],
      )
    expect(flags(stops('12:00:00'))).toEqual([])
    expect(flags(stops('12:00:01'))).toEqual(['OVER_4_HOURS'])
  })
  test('starting after 21:00', () => {
    expect(flags(makeTrip(['A', '21:00:00'], ['B', '21:05:00']))).toEqual([])
    expect(flags(makeTrip(['A', '21:00:01'], ['B', '21:05:00']))).toEqual(['STARTS_AFTER_21'])
    expect(flags(makeTrip(['A', '24:30:00'], ['B', '24:35:00']))).toEqual(['STARTS_AFTER_21'])
  })
  test('missing shape', () => {
    const trip = cleanOne({ ...makeTrip(['A', '10:00:00'], ['B', '10:05:00']), shapeId: '' })
    expect(trip).toMatchObject({ flags: ['NO_SHAPE'], confidence: 'low', maxOffsetM: null })
  })
  test('stop over 200 m from the line is minor, over 1 km is serious', () => {
    const near = cleanOne({ ...makeTrip(['A', '10:00:00'], ['G', '10:10:00']), shapeId: 'demo-off' })
    expect(near).toMatchObject({ flags: ['STOP_OFF_LINE'], confidence: 'medium' })
    expect(near.maxOffsetM).toBeCloseTo(334, 0)
    const far = cleanOne(makeTrip(['A', '10:00:00'], ['D', '10:10:00']))
    expect(far).toMatchObject({ flags: ['STOP_FAR_OFF_LINE'], confidence: 'low' })
  })
  test('no days of operation', () => {
    expect(flags({ ...makeTrip(['A', '10:00:00'], ['B', '10:05:00']), days: 0 })).toEqual(['NO_SERVICE_DAYS'])
  })
  test('a route that never comes near Mangaluru', () => {
    const away = { ...feed, stops: new Map([['demo-P', { id: 'demo-P', name: 'P', at: [26.3, 92.6] as const }], ['demo-Q', { id: 'demo-Q', name: 'Q', at: [26.31, 92.6] as const }]]) }
    expect(cleanTrips(away, [makeTrip(['P', '10:00:00'], ['Q', '10:05:00'])]).trips[0]!.flags).toContain('OUTSIDE_AREA')
  })
})

test('a shape needs two different points and no long jumps', () => {
  expect(isUsableShape(undefined)).toBe(false)
  expect(isUsableShape([[12.87, 74.85]])).toBe(false)
  expect(isUsableShape([[12.87, 74.85], [12.87, 74.85]])).toBe(false)
  expect(isUsableShape([[12.87, 74.85], [11.67, 56.11]])).toBe(false)
  expect(isUsableShape([[12.87, 74.85], [12.88, 74.85]])).toBe(true)
})

test('confidence: no flags high, one minor medium, serious or several low', () => {
  expect(rateConfidence([])).toBe('high')
  expect(rateConfidence(['STARTS_AFTER_21'])).toBe('medium')
  expect(rateConfidence(['SHARED_TIMETABLE'])).toBe('medium')
  expect(rateConfidence(['STARTS_AFTER_21', 'SHARED_TIMETABLE'])).toBe('low')
  expect(rateConfidence(['GAP_30_60'])).toBe('low')
})

describe('duplicates', () => {
  const first = { ...makeTrip(['A', '10:00:00'], ['B', '10:05:00']), id: 'first', days: 31 }
  test('one is kept, with the days of both', () => {
    const { kept, duplicates } = removeDuplicates([first, { ...first, id: 'second', days: 96 }])
    expect(kept).toEqual([{ ...first, days: 127 }])
    expect(duplicates.map((d) => [d.trip.id, d.keptId])).toEqual([['second', 'first']])
  })
  test('another route, direction or time is not a duplicate', () => {
    const later = { ...makeTrip(['A', '10:00:00'], ['B', '10:06:00']), id: 'later' }
    const others = [{ ...first, routeId: 'demo-loop' }, { ...first, direction: 1 }, later]
    expect(removeDuplicates([first, ...others]).kept).toHaveLength(4)
  })
})

describe('shared timetables', () => {
  const routeTrips = (routeId: string, firstMinute: number, step = 60, count = 10) =>
    Array.from({ length: count }, (_, i) => {
      const start = (420 + firstMinute + i * step) * 60
      const trip = makeTrip(['A', '00:00:00'], ['B', '00:05:00'])
      return { ...trip, routeId, stopTimes: trip.stopTimes.map((s) => ({ ...s, arrive: s.arrive + start, depart: s.depart + start })) }
    })
  test('found on 5 routes, even when moved by some minutes', () => {
    const trips = [0, 0, 0, 7, 10].flatMap((minute, i) => routeTrips(`r${i}`, minute))
    expect(findSharedTimetables(trips)[0]!.routeIds).toEqual(['r0', 'r1', 'r2', 'r3', 'r4'])
  })
  test('not with 4 routes, few trips or different gaps', () => {
    const four = [0, 1, 2, 3].flatMap((i) => routeTrips(`r${i}`, 0))
    expect(findSharedTimetables(four)).toEqual([])
    expect(findSharedTimetables([...four, ...routeTrips('r4', 0, 45)])).toEqual([])
    expect(findSharedTimetables([0, 1, 2, 3, 4].flatMap((i) => routeTrips(`r${i}`, 0, 60, 9)))).toEqual([])
  })
})

test('the sample feed gives the expected result', () => {
  const result = cleanTrips(feed, feed.trips)
  expect(result.trips).toHaveLength(12)
  expect(result.duplicates.map((d) => d.trip.id)).toEqual(['demo-line-copy'])
  expect(Object.fromEntries(result.removed.map((r) => [r.trip.id, r.reasons.map((x) => x.code)]))).toEqual({
    'demo-bad-gap': ['GAP_OVER_60'],
    'demo-bad-backward': ['BACKWARD_TIME'],
    'demo-bad-one-stop': ['TOO_FEW_STOPS'],
    'demo-bad-missing-stop': ['MISSING_STOP'],
    'demo-bad-speed': ['SPEED_OVER_80'],
  })
})
