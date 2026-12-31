import { describe, expect, test } from 'vitest'
import { cleanTrips } from '../scripts/data/clean.ts'
import type { Trip } from '../scripts/data/gtfs.ts'
import { buildOutput } from '../scripts/data/output.ts'
import { groupStops, nearestPlaces } from '../src/app/places.ts'
import { search, searchable } from '../src/app/search.ts'
import { clockText, dateText, distanceText, untilText } from '../src/app/text.ts'
import { prepareRoute } from '../src/engine/positions.ts'
import { departuresToday, nextArrivals } from '../src/engine/schedule.ts'
import type { StopRow, TimetableIndex } from '../src/shared/format.ts'
import { makeTrip, sampleFeed } from './helpers.ts'

const feed = sampleFeed()
function prepare(trips: Trip[] = feed.trips) {
  const { index, files } = buildOutput(feed, cleanTrips(feed, trips).trips, { sample: true, generatedAt: 'now' })
  return index.routes.flatMap((route) => prepareRoute(index, files.get(route.file)!))
}
const sample = prepare()
const at = (time: string, date = '2027-01-01') => Date.parse(`${date}T${time}+05:30`)
const only = (routeId: string) => sample.filter((trip) => trip.routeId === routeId)

describe("today's departures", () => {
  const ids = (nowMs: number, routeId: string) => departuresToday(only(routeId), nowMs).map((d) => d.trip.id)
  test('are in order, and include those that already left', () => {
    expect(ids(at('15:00:00'), 'demo-line')).toEqual(['demo-line-07', 'demo-line-08', 'demo-line-weekday', 'demo-line-17'])
  })
  test('leave out trips that do not run today', () => {
    expect(ids(at('15:00:00', '2027-01-02'), 'demo-line')).not.toContain('demo-line-weekday')
  })
  test('include tonight after midnight, and last night’s late trip', () => {
    const times = departuresToday(only('demo-late'), at('20:00:00')).map((d) => d.time)
    expect(times).toEqual([at('00:30:00'), at('23:50:00'), at('00:30:00', '2027-01-02')])
  })
  test('are empty outside the dates of the timetable', () => {
    expect(ids(at('15:00:00', '2028-03-01'), 'demo-line')).toEqual([])
  })
})

describe('next arrivals', () => {
  const at_ = (stop: string, nowMs: number, limit?: number) => nextArrivals(sample, new Set([`demo-${stop}`]), nowMs, limit)
  test('are the soonest first, at most 10', () => {
    const next = at_('B', at('07:00:00'))
    expect(next).toHaveLength(10)
    expect(next[0]).toMatchObject({ trip: { id: 'demo-line-07' }, time: at('07:05:00'), isStart: false })
    expect(next.map((a) => a.time)).toEqual(next.map((a) => a.time).toSorted((a, b) => a - b))
  })
  test('include a bus due now, not one that has gone', () => {
    expect(at_('B', at('07:05:00'), 1)[0]!.trip.id).toBe('demo-line-07')
    expect(at_('B', at('07:05:01'), 1)[0]!.trip.id).toBe('demo-line-08')
  })
  test('continue into tomorrow', () => {
    expect(at_('F', at('23:00:00'))[0]!.time).toBe(at('09:25:00', '2027-01-02'))
  })
  test('include last night’s service after midnight', () => {
    expect(at_('B', at('00:32:00', '2027-01-02'), 1)[0]).toMatchObject({ trip: { id: 'demo-late-2430' }, time: at('00:35:00', '2027-01-02') })
  })
  test('a loop calls twice at its first stop, and the first call is a start', () => {
    const calls = nextArrivals(only('demo-loop'), new Set(['demo-A']), at('08:59:00'), 2)
    expect(calls.map((call) => [call.time, call.isStart])).toEqual([[at('09:00:00'), true], [at('09:30:00'), false]])
  })
  test('two records of one stop, called at one after the other, count once', () => {
    const trips = prepare([makeTrip(['A', '10:00:00'], ['B', '10:05:00'], ['C', '10:10:00'])])
    expect(nextArrivals(trips, new Set(['demo-B', 'demo-C']), at('09:00:00')).map((a) => a.time)).toEqual([
      at('10:05:00'),
      at('10:05:00', '2027-01-02'),
    ])
  })
})

describe('stops with the same name', () => {
  // 0.001 degrees of latitude is 111 m.
  const index = (stops: StopRow[]) =>
    ({ stops, routes: stops.map((_, i) => ({ stops: [i] })) }) as unknown as TimetableIndex
  test('within 200 m are one place with the routes of both', () => {
    const [place, ...rest] = groupStops(index([['a', 'Market', 12.87, 74.85], ['b', 'Market', 12.871, 74.85], ['c', 'Library', 12.87, 74.85]]))
    expect(place).toMatchObject({ id: 'a', stopIds: new Set(['a', 'b']), routes: [0, 1] })
    expect(rest).toHaveLength(1)
  })
  test('far apart stay separate, unless a stop between them links them', () => {
    const ends: StopRow[] = [['a', 'Market', 12.87, 74.85], ['b', 'Market', 12.873, 74.85]]
    expect(groupStops(index(ends))).toHaveLength(2)
    const linked = groupStops(index([...ends, ['c', 'Market', 12.8715, 74.85]]))
    expect(linked).toHaveLength(1)
    expect([...linked[0]!.stopIds].sort()).toEqual(['a', 'b', 'c'])
    expect(linked[0]!.routes.toSorted()).toEqual([0, 1, 2])
  })
  test('nearest first', () => {
    const places = groupStops(index([['a', 'Far', 12.9, 74.85], ['b', 'Near', 12.871, 74.85]]))
    const near = nearestPlaces(places, [12.87, 74.85], 1)
    expect(near.map(({ place, metres }) => [place.name, Math.round(metres)])).toEqual([['Near', 111]])
  })
})

describe('search', () => {
  const routes = [
    searchable('53-C', '53-C', 'State Bank Bus Stop to Surathkal'),
    searchable('mangalore-mulki', 'Mangalore-Mulki', 'Mangalore to Mulki'),
    searchable('153', '153', 'Thalapady to Kateel'),
  ]
  test.each([
    ['53c', ['53-C']],
    ['53 C', ['53-C']],
    ['53', ['53-C']],
    ['mangaluru', ['mangalore-mulki']],
    ['MULKY', ['mangalore-mulki']],
    ['talapady', ['153']],
    ['state surath', ['53-C']],
    ['kateel', ['153']],
    ['zzz', []],
    ['  ', []],
    ['(', []],
  ])('%s', (text, expected) => expect(search(text, routes)).toEqual(expected))
  test('an exact name comes before a longer one', () => {
    expect(search('2', [searchable('27', '27'), searchable('2', '2')])).toEqual(['2', '27'])
  })
})

describe('wording of times and distances', () => {
  test('the clock shows Mangaluru time', () => {
    expect(clockText(Date.parse('2027-01-01T18:35:59Z'))).toBe('00:05')
  })
  test.each([
    ['10:00:59', 'now'],
    ['10:01:00', 'in 1 min'],
    ['10:59:59', 'in 59 min'],
    ['11:05:00', 'in 1 h 05 min'],
  ])('%s seen at 10:00', (time, text) => expect(untilText(at(time), at('10:00:00'))).toBe(text))
  test('just after midnight is minutes away, the morning after is tomorrow', () => {
    expect(untilText(at('00:10:00', '2027-01-02'), at('23:50:00'))).toBe('in 20 min')
    expect(untilText(at('07:00:00', '2027-01-02'), at('23:50:00'))).toBe('tomorrow')
  })
  test('distances and dates', () => {
    expect([3, 334, 949, 951, 1240].map(distanceText)).toEqual(['10 m', '330 m', '950 m', '1.0 km', '1.2 km'])
    expect(dateText('20271102')).toBe('2 November 2027')
  })
})
