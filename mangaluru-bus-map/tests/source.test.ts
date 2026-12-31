import { describe, expect, test } from 'vitest'
import { cleanTrips } from '../scripts/data/clean.ts'
import type { Trip } from '../scripts/data/gtfs.ts'
import { buildOutput } from '../scripts/data/output.ts'
import { positionFromGps, type GpsFix } from '../src/engine/gps.ts'
import { positionAt, positionsAt, prepareRoute, SOURCE_TEXT, type BusPosition } from '../src/engine/positions.ts'
import { MergedSource, TimetableSource } from '../src/engine/source.ts'
import { sampleFeed } from './helpers.ts'
import { MockLiveSource } from './mock-live-source.ts'

const feed = sampleFeed()
function prepare(trips: Trip[] = feed.trips) {
  const { index, files } = buildOutput(feed, cleanTrips(feed, trips).trips, { sample: true, generatedAt: 'now' })
  return index.routes.flatMap((route) => prepareRoute(index, files.get(route.file)!))
}
const sample = prepare()
const tripOf = (id: string) => sample.find((trip) => trip.id === id)!
const at = (time: string, date = '2027-01-01') => Date.parse(`${date}T${time}+05:30`)
const SECOND = 1000
const MINUTE = 60 * SECOND

// A 07:00 at 74.85, B 07:05-07:06 at 74.86, C 07:11 at 74.87. All at 12.87.
const line = 'demo-line-07'
const fix = (time: string, lon: number, more: Partial<GpsFix> = {}): GpsFix => ({ tripId: line, lat: 12.87, lon, time: at(time), ...more })
const shown = (nowMs: number, ...fixes: GpsFix[]): BusPosition | undefined =>
  new MergedSource(new MockLiveSource(...fixes)).positions([tripOf(line)], nowMs)[0]

test('the timetable source gives what the engine gives', () => {
  const now = at('07:02:30')
  expect(new TimetableSource().positions(sample, now)).toEqual(positionsAt(sample, now))
})

describe('live, then recent, then the timetable', () => {
  // Halfway from A to B at 07:04:30 instead of 07:02:30: 2 minutes late.
  const late = fix('07:04:30', 74.855)
  const age = (ms: number) => shown(late.time + ms, late)

  test('under 1 minute old: exactly the GPS position', () => {
    expect(age(59_999)).toEqual({
      tripId: line,
      routeId: 'demo-line',
      lat: 12.87,
      lon: 74.855,
      bearing: expect.closeTo(90, 1),
      nextStop: { id: 'demo-B', name: 'Sample Market' },
      nextStopTime: at('07:07:00'),
      delaySeconds: 120,
      source: 'live',
      confidence: 'high',
      updatedAt: late.time,
    })
  })
  test('from 1 minute old: the timetable moved by the last known delay', () => {
    // 07:05:30 minus 2 minutes is 07:03:30, which is 70% of the way.
    expect(age(MINUTE)).toMatchObject({
      lon: expect.closeTo(74.857, 6),
      nextStop: { id: 'demo-B' },
      nextStopTime: at('07:07:00'),
      delaySeconds: 120,
      source: 'recent',
      updatedAt: at('07:05:30'),
    })
  })
  test('up to 10 minutes old it is recent, after that the timetable takes over', () => {
    const now = at('07:10:00')
    const old = (ms: number) => shown(now, { ...late, time: now - ms, lon: 74.855 })
    // It was at the halfway point (due 07:02:30) at 07:00:00, so it is 2.5 minutes early and has finished.
    expect(old(10 * MINUTE)).toBeUndefined()
    expect(old(10 * MINUTE + 1)).toEqual(positionAt(tripOf(line), now))
  })
  test('a late bus is still followed after its timetable has ended', () => {
    const end = fix('07:12:00', 74.868) // due there at 07:10
    expect(positionAt(tripOf(line), at('07:12:30'))).toBeNull()
    expect(shown(at('07:12:30'), end)?.source).toBe('live')
    expect(shown(at('07:13:00'), end)).toMatchObject({ source: 'recent', lon: expect.closeTo(74.87, 6) })
    expect(shown(at('07:14:00'), end)).toBeUndefined()
  })
  test('no GPS at all: the timetable', () => {
    const now = at('07:02:30')
    expect(shown(now)).toEqual(positionAt(tripOf(line), now))
    expect(shown(now)!.source).toBe('timetable')
  })
  test('only the bus with GPS changes', () => {
    const now = at('00:05:00', '2027-01-02')
    const trips = sample.filter((trip) => trip.routeId === 'demo-late' || trip.id === line)
    const live = new MockLiveSource({ tripId: line, lat: 12.87, lon: 74.855, time: now })
    const positions = new MergedSource(live).positions(trips, now)
    expect(Object.fromEntries(positions.map((bus) => [bus.tripId, bus.source]))).toEqual({ [line]: 'live', 'demo-late-2350': 'timetable' })
  })
  test('each has its own label, and only fresh GPS is called live', () => {
    expect(SOURCE_TEXT).toEqual({ live: 'Live', recent: 'Recent', timetable: 'Timetable estimate' })
  })
})

describe('reports that cannot be trusted', () => {
  test('the newest report wins, whatever the order', () => {
    const [old, recent] = [fix('07:02:00', 74.852), fix('07:02:20', 74.854)]
    for (const fixes of [[old, recent], [recent, old]]) expect(shown(at('07:02:30'), ...fixes)!.lon).toBe(74.854)
  })
  test('a time in the future is ignored, but a clock slightly ahead is not', () => {
    expect(shown(at('07:02:30'), fix('07:03:29', 74.851))!.source).toBe('live')
    expect(shown(at('07:02:30'), fix('07:03:30', 74.851))!.source).toBe('timetable')
    // It does not hide a good report either.
    expect(shown(at('07:02:30'), fix('09:00:00', 74.851), fix('07:02:20', 74.854))!.lon).toBe(74.854)
  })
  test('far from the route: live while fresh, with nothing claimed about the next stop or delay', () => {
    const away = fix('07:02:00', 74.855, { lat: 12.88 })
    expect(shown(at('07:02:30'), away)).toMatchObject({ source: 'live', lat: 12.88, nextStop: null, nextStopTime: null, delaySeconds: null })
    // Without a delay there is nothing to work with, so the timetable is used at once.
    expect(shown(at('07:03:30'), away)).toEqual(positionAt(tripOf(line), at('07:03:30')))
  })
  test('hours away from the timetable: the delay is unknown', () => {
    expect(positionFromGps(tripOf(line), fix('09:00:00', 74.855)).delaySeconds).toBe(7050)
    expect(positionFromGps(tripOf(line), fix('09:10:00', 74.855)).delaySeconds).toBeNull()
  })
  test('a trip that is not in the timetable is not shown', () => {
    expect(shown(at('03:00:00'), fix('03:00:00', 74.855, { tripId: 'unknown' }))).toBeUndefined()
  })
})

describe('working out the delay from a GPS position', () => {
  const delay = (id: string, time: string, lat: number, lon: number, date?: string) =>
    positionFromGps(tripOf(id), { tripId: id, lat, lon, time: at(time, date) }).delaySeconds
  test('early is negative', () => expect(delay(line, '07:01:30', 12.87, 74.855)).toBe(-60))
  test('GPS noise beside the road makes no difference', () => expect(delay(line, '07:02:30', 12.8702, 74.855)).toBe(0))
  test('the direction the bus reports is used', () => {
    expect(positionFromGps(tripOf(line), fix('07:02:30', 74.855, { bearing: 80 })).bearing).toBe(80)
  })
  test('a bus waiting for its trip to begin is not early', () => {
    const waiting = fix('06:55:00', 74.85)
    expect(positionFromGps(tripOf(line), waiting)).toMatchObject({ delaySeconds: 0, nextStop: { id: 'demo-B' }, nextStopTime: at('07:05:00') })
    expect(shown(at('06:57:00'), waiting)).toBeUndefined()
  })
  test('the same road out and back', () => {
    expect(delay('demo-spur-10', '10:03:30', 12.87, 74.865)).toBe(60)
    expect(delay('demo-spur-10', '10:18:30', 12.87, 74.865)).toBe(60)
  })
  test('close to where a bus turns back, the pass closest to the timetable is chosen', () => {
    // Really 60 s early on the way back (due 10:10:48), but 36 s late on the way out (due 10:09:12) is just as possible.
    expect(delay('demo-spur-10', '10:09:48', 12.8784, 74.87)).toBe(36)
  })
  test('a loop: the first stop at the start, and again at the end', () => {
    expect(delay('demo-loop-09', '09:01:00', 12.87, 74.85)).toBe(60)
    expect(delay('demo-loop-09', '09:31:00', 12.87, 74.85)).toBe(60)
  })
  test('without a route line', () => expect(delay('demo-noshape-11', '11:12:00', 12.875, 74.865)).toBe(120))
  test('past midnight', () => {
    expect(delay('demo-late-2350', '00:06:00', 12.87, 74.865, '2027-01-02')).toBe(60)
    expect(delay('demo-late-2430', '00:32:30', 12.87, 74.855, '2027-01-02')).toBe(0)
  })
  test('any delay is found again, on every trip', () => {
    for (const trip of sample) {
      if (trip.id === 'demo-spur-10') continue // see above
      for (const late of [-60, 0, 45, 300]) {
        for (let seconds = trip.start + 100; seconds < trip.end; seconds += 137) {
          const planned = positionAt(trip, at('00:00:00') + seconds * SECOND)!
          const time = planned.updatedAt + late * SECOND
          const found = positionFromGps(trip, { tripId: trip.id, lat: planned.lat, lon: planned.lon, time })
          // A bus standing at a stop for a minute can be up to a minute out.
          expect(Math.abs(found.delaySeconds! - late), `${trip.id} at ${seconds}, ${late} s late`).toBeLessThanOrEqual(60)
        }
      }
    }
  })
})
