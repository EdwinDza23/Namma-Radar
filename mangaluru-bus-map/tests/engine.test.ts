import { afterEach, describe, expect, test } from 'vitest'
import { cleanTrips } from '../scripts/data/clean.ts'
import { parseTime, type Trip } from '../scripts/data/gtfs.ts'
import { buildOutput } from '../scripts/data/output.ts'
import { applyOverrides, parseOverrides } from '../scripts/data/overrides.ts'
import { measureLine, pointAt, projectInOrder } from '../src/engine/line.ts'
import { positionAt, positionsAt, prepareRoute, type PreparedTrip } from '../src/engine/positions.ts'
import { kolkataTime, weekdayBit } from '../src/engine/time.ts'
import type { LatLon } from '../src/shared/geo.ts'
import { makeTrip, sampleFeed } from './helpers.ts'

const feed = sampleFeed()

/** Runs trips through the same steps as `npm run data`, then the engine. */
function prepare(trips: Trip[] = feed.trips, shapes = feed.shapes): PreparedTrip[] {
  const source = { ...feed, shapes }
  const { index, files } = buildOutput(source, cleanTrips(source, trips).trips, { sample: true, generatedAt: 'now' })
  return index.routes.flatMap((route) => prepareRoute(index, files.get(route.file)!))
}
const sample = prepare()
/** Friday 1 January 2027 unless another date is given. */
const at = (time: string, date = '2027-01-01') => Date.parse(`${date}T${time}+05:30`)
const where = (id: string, nowMs: number, trips = sample) => positionAt(trips.find((trip) => trip.id === id)!, nowMs)
const custom = (...args: Parameters<typeof makeTrip>) => prepare([makeTrip(...args)])[0]!

describe('along a normal trip: A 07:00, B 07:05-07:06, C 07:11', () => {
  test('exactly at a stop', () => {
    const position = where('demo-line-07', at('07:05:00'))!
    expect(position.lat).toBeCloseTo(12.87, 6)
    expect(position.lon).toBeCloseTo(74.86, 6)
    expect(position.nextStop).toEqual({ id: 'demo-C', name: 'Sample Library' })
    expect(position.nextStopTime).toBe(at('07:11:00'))
  })
  test('stays at the stop until it departs', () => {
    expect(where('demo-line-07', at('07:05:40'))!.lon).toBeCloseTo(74.86, 6)
    expect(where('demo-line-07', at('07:06:30'))!.lon).toBeGreaterThan(74.8605)
  })
  test('midway between stops, with every field', () => {
    const now = at('07:02:30')
    expect(where('demo-line-07', now)).toEqual({
      tripId: 'demo-line-07',
      routeId: 'demo-line',
      lat: 12.87,
      lon: expect.closeTo(74.855, 6),
      bearing: expect.closeTo(90, 1),
      nextStop: { id: 'demo-B', name: 'Sample Market' },
      nextStopTime: at('07:05:00'),
      delaySeconds: null,
      source: 'timetable',
      confidence: 'high',
      updatedAt: now,
    })
  })
  test('moves between whole seconds, for smooth animation', () => {
    expect(where('demo-line-07', at('07:02:30.500'))!.lon).toBeGreaterThan(where('demo-line-07', at('07:02:30'))!.lon)
  })
  test('not shown before it starts', () => {
    expect(where('demo-line-07', at('06:59:59.999'))).toBeNull()
    expect(where('demo-line-07', at('07:00:00'))!.lon).toBeCloseTo(74.85, 6)
  })
  test('not shown after it ends', () => {
    const last = where('demo-line-07', at('07:11:00'))!
    expect(last.lon).toBeCloseTo(74.87, 6)
    expect(last).toMatchObject({ nextStop: { id: 'demo-C' }, nextStopTime: at('07:11:00') })
    expect(where('demo-line-07', at('07:11:00.001'))).toBeNull()
  })
  test('only running trips are listed', () => {
    expect(positionsAt(sample, at('07:02:30')).map((position) => position.tripId)).toEqual(['demo-line-07'])
    expect(positionsAt(sample, at('03:00:00'))).toEqual([])
  })
})

describe('past midnight', () => {
  test('a trip that starts before midnight keeps going', () => {
    expect(where('demo-late-2350', at('23:55:00'))!.lon).toBeCloseTo(74.855, 6)
    const after = where('demo-late-2350', at('00:05:00', '2027-01-02'))!
    expect(after.lon).toBeCloseTo(74.865, 6)
    expect(after.nextStopTime).toBe(at('00:10:00', '2027-01-02'))
  })
  test('a trip at 24:30 runs at 00:30 the next day', () => {
    expect(where('demo-late-2430', at('00:32:30', '2027-01-02'))!.lon).toBeCloseTo(74.855, 6)
  })
  test('the day that counts is the day the service started', () => {
    const late = prepare([{ ...makeTrip(['A', '24:30:00'], ['B', '24:40:00']), days: weekdayBit(kolkataTime(at('12:00:00')).day) }])
    expect(positionsAt(late, at('00:35:00', '2027-01-02'))).toHaveLength(1) // Friday's trip, on Saturday
    expect(positionsAt(late, at('00:35:00', '2027-01-01'))).toHaveLength(0) // Thursday's trip, on Friday
  })
})

describe('service days', () => {
  test('a weekday trip does not run on Saturday', () => {
    expect(where('demo-line-weekday', at('12:02:00', '2027-01-01'))).not.toBeNull()
    expect(where('demo-line-weekday', at('12:02:00', '2027-01-02'))).toBeNull()
  })
  test('nothing runs outside the dates of the timetable, except the last night', () => {
    expect(where('demo-line-07', at('07:02:00', '2025-12-31'))).toBeNull()
    expect(where('demo-line-07', at('07:02:00', '2026-01-01'))).not.toBeNull()
    expect(where('demo-line-07', at('07:02:00', '2027-12-31'))).not.toBeNull()
    expect(where('demo-line-07', at('07:02:00', '2028-01-01'))).toBeNull()
    expect(where('demo-late-2430', at('00:32:00', '2028-01-01'))).not.toBeNull()
  })
})

describe('a device in another time zone', () => {
  const original = process.env.TZ
  afterEach(() => {
    if (original === undefined) delete process.env.TZ
    else process.env.TZ = original
  })
  test('gives the same positions', () => {
    const now = at('07:02:30')
    const expected = positionsAt(sample, now)
    const hours = ['America/Los_Angeles', 'UTC', 'Asia/Kolkata', 'Pacific/Auckland'].map((zone) => {
      process.env.TZ = zone
      expect(positionsAt(sample, now)).toEqual(expected)
      return new Date(now).getHours()
    })
    expect(hours).toEqual([17, 1, 7, 14]) // proves that the zone really changed
  })
  test('the clock agrees with the built-in Asia/Kolkata calendar', () => {
    const format = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    for (let now = at('00:00:00'); now < at('00:00:00', '2027-01-09'); now += 37 * 60_000) {
      const { day, seconds } = kolkataTime(now)
      const name = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][Math.log2(weekdayBit(day))]
      const clock = [seconds / 3600, (seconds / 60) % 60].map((n) => String(Math.floor(n)).padStart(2, '0')).join(':')
      const parts = Object.fromEntries(format.formatToParts(now).map((part) => [part.type, part.value]))
      expect(`${name} ${clock}`).toBe(`${parts.weekday} ${parts.hour}:${parts.minute}`)
    }
  })
})

describe('loops and roads used twice', () => {
  test('a loop starts and ends at the same stop, and goes all the way round', () => {
    const points = ['09:00:00', '09:07:30', '09:12:30', '09:17:30', '09:27:30', '09:30:00'].map((time) => {
      const { lat, lon, bearing } = where('demo-loop-09', at(time))!
      return [lat.toFixed(3), lon.toFixed(3), Math.round(bearing)]
    })
    expect(points).toEqual([
      ['12.870', '74.850', 90],
      ['12.870', '74.865', 90],
      ['12.875', '74.870', 0],
      ['12.880', '74.865', 270],
      ['12.875', '74.850', 180],
      ['12.870', '74.850', 180],
    ])
  })
  test('the same road out and back: same place, opposite direction', () => {
    const out = where('demo-spur-10', at('10:02:30'))!
    const back = where('demo-spur-10', at('10:17:30'))!
    expect(out.lon).toBeCloseTo(74.865, 6)
    expect(back.lon).toBeCloseTo(74.865, 6)
    expect([Math.round(out.bearing), Math.round(back.bearing)]).toEqual([90, 270])
  })
  test('the schedule decides which pass of a road serves a stop', () => {
    // Out 5 km and back. The stop, 1 km from the start, is served only on the way back.
    const line = measureLine([[12.87, 74.85], [12.915, 74.85], [12.87, 74.85]])!
    const stops: LatLon[] = [[12.87, 74.85], [12.879, 74.85], [12.87, 74.85]]
    const [, late] = projectInOrder(stops, line, [12_000, 1_500])
    expect(late!.along).toBeCloseTo(9007, -1)
    const [, early] = projectInOrder(stops, line, [1_500, 12_000])
    expect(early!.along).toBeCloseTo(1001, -1)
  })
  test('stops never go backwards, even when the line runs the wrong way', () => {
    const line = measureLine([[12.87, 74.87], [12.87, 74.85]])!
    const places = projectInOrder([[12.87, 74.85], [12.87, 74.86], [12.87, 74.87]], line, [5000, 5000])
    expect(places).toHaveLength(3)
    for (const [i, place] of places.entries()) if (i > 0) expect(place.along).toBeGreaterThanOrEqual(places[i - 1]!.along)
  })
})

describe('when the line cannot be used', () => {
  test('a missing shape: straight line and low confidence', () => {
    const position = where('demo-noshape-11', at('11:10:00'))!
    expect(position.lat).toBeCloseTo(12.875, 6)
    expect(position.lon).toBeCloseTo(74.865, 6)
    expect(Math.round(position.bearing)).toBe(44)
    expect(position.confidence).toBe('low')
  })
  test('a detour too long for the schedule: straight on that leg only', () => {
    // The line goes 11 km north and back between B and C, which are 1 km apart.
    const detour: LatLon[] = [[12.87, 74.85], [12.87, 74.86], [12.92, 74.865], [12.87, 74.87]]
    const trips = prepare([makeTrip(['A', '10:00:00'], ['B', '10:05:00'], ['C', '10:10:00'])], new Map([['demo-line', detour]]))
    expect(where('test-trip', at('10:02:30'), trips)).toMatchObject({ confidence: 'high' })
    expect(where('test-trip', at('10:07:30'), trips)).toMatchObject({ confidence: 'low', lat: expect.closeTo(12.87, 6) })
  })
  test('a line that runs the wrong way: straight between the stops', () => {
    const reversed = new Map([['demo-line', feed.shapes.get('demo-line')!.toReversed()]])
    const trips = prepare([makeTrip(['A', '10:00:00'], ['B', '10:05:00'], ['C', '10:10:00'])], reversed)
    for (const [time, lon] of [['10:00:00', 74.85], ['10:02:30', 74.855], ['10:05:00', 74.86], ['10:10:00', 74.87]] as const)
      expect(where('test-trip', at(time), trips)).toMatchObject({ confidence: 'low', lon: expect.closeTo(lon, 6) })
  })
  test('a stop over 1 km from the line: the bus still goes to the stop', () => {
    const trip = custom(['A', '10:00:00'], ['D', '10:10:00'], ['C', '10:20:00'])
    const position = positionAt(trip, at('10:10:00'))!
    expect([position.lat, position.lon]).toEqual([12.88, 74.87])
    expect(position.confidence).toBe('low')
  })
  test('two stops at the same place still have a direction', () => {
    const [trip] = prepare([{ ...makeTrip(['A', '10:00:00'], ['A', '10:05:00'], ['B', '10:10:00']), shapeId: '' }])
    expect(positionAt(trip!, at('10:02:00'))!.bearing).toBeCloseTo(90, 1)
  })
})

test('a stop off the line, but under 1 km, is shown at the nearest point on the line', () => {
  const position = where('demo-off-13', at('13:15:00'))!
  expect([position.lat, position.lon.toFixed(4), position.confidence]).toEqual([12.87, '74.8800', 'medium'])
})

test('a repeated point in a line is ignored, and a line needs some length', () => {
  const line = measureLine([[12.87, 74.85], [12.87, 74.85], [12.87, 74.86]])!
  expect(line.points).toHaveLength(2)
  expect(pointAt(line, 0).bearing).toBeCloseTo(90, 1)
  expect(measureLine([[12.87, 74.85], [12.87, 74.85]])).toBeNull()
})

describe('overrides reach the engine', () => {
  const withOverrides = (value: unknown) => prepare(applyOverrides(feed, parseOverrides(JSON.stringify(value))).trips)
  test('a shifted trip moves later', () => {
    const trips = withOverrides({ shiftTimes: [{ tripId: 'demo-line-08', minutes: 5 }] })
    expect(where('demo-line-08', at('08:02:30'), trips)).toBeNull()
    expect(where('demo-line-08', at('08:07:30'), trips)!.lon).toBeCloseTo(74.855, 6)
  })
  test('a disabled trip is gone', () => {
    const trips = withOverrides({ disableTrips: [{ tripId: 'demo-line-08' }] })
    expect(trips.map((trip) => trip.id)).not.toContain('demo-line-08')
  })
  test('changed days are used', () => {
    const trips = withOverrides({ routeDays: [{ routeId: 'demo-line', days: ['sat'] }] })
    expect(where('demo-line-17', at('17:02:00', '2027-01-01'), trips)).toBeNull()
    expect(where('demo-line-17', at('17:02:00', '2027-01-02'), trips)).not.toBeNull()
  })
})

test('every sample trip is on time at every stop', () => {
  const byId = new Map(cleanTrips(feed, feed.trips).trips.map((trip) => [trip.id, trip]))
  const midnight = at('00:00:00')
  for (const trip of sample) {
    const { stopTimes } = byId.get(trip.id)!
    expect([trip.start, trip.end]).toEqual([stopTimes[0]!.depart, stopTimes.at(-1)!.arrive])
    for (const time of stopTimes.slice(1)) {
      const before = positionAt(trip, midnight + time.arrive * 1000 - 1)!
      expect(before.nextStop.id).toBe(time.stopId)
      expect(before.nextStopTime).toBe(midnight + time.arrive * 1000)
    }
  }
  expect(parseTime('24:30:00')).toBe(sample.find((trip) => trip.id === 'demo-late-2430')!.start)
})
