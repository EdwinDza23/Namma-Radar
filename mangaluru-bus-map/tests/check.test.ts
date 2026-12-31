import { describe, expect, test } from 'vitest'
import { cleanTrips } from '../scripts/data/clean.ts'
import type { Feed, Trip } from '../scripts/data/gtfs.ts'
import { buildOutput } from '../scripts/data/output.ts'
import { applyOverrides, mergeCorrections, parseOverrides } from '../scripts/data/overrides.ts'
import {
  callsAround, compare, errorText, likelyCall, median, mergeObservations, observationKey, observationsFromCsv,
  observationsToCsv, resultsByHour, stopsOf, variantsOf, type Bundle, type Observation,
} from '../src/check/observations.ts'
import { makeTrip, sampleFeed } from './helpers.ts'

const feed = sampleFeed()
function build(overrides: unknown = {}, source: Feed = feed): Bundle {
  const { trips } = applyOverrides(source, parseOverrides(JSON.stringify(overrides)))
  const { index, files } = buildOutput(source, cleanTrips(source, trips).trips, { sample: true, generatedAt: 'now' })
  return { index, files: index.routes.map((route) => files.get(route.file)!) }
}
const filesOf = (bundle: Bundle) => new Map(bundle.files.map((file) => [file.id, file]))
const at = (time: string, date = '2027-01-01') => Date.parse(`${date}T${time}+05:30`)
const calls = (bundle: Bundle, routeId: string, stop: string, nowMs: number) =>
  callsAround(bundle, filesOf(bundle).get(routeId)!, 0, `demo-${stop}`, nowMs)

/** Watches the bus nearest to `time` at stop B of the D1 route, `late` seconds after its scheduled time. */
function observe(bundle: Bundle, time: string, date: string, late: number, routeId = 'demo-line'): Observation {
  const { isStart: _, ...call } = likelyCall(calls(bundle, routeId, 'B', at(time, date)), new Set(), at(time, date))!
  return {
    ...call, routeId, direction: 0, routeName: 'D1', towards: 'Sample Library', stopId: 'demo-B',
    stopName: 'Sample Market', actual: call.scheduled + late * 1000,
  }
}
const days = ['2027-01-01', '2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08']
const lateBy = (minutes: number[], bundle = build(), time = '07:05:00') =>
  minutes.map((m, i) => observe(bundle, time, days[i]!, m * 60))
const results = (bundle: Bundle, observations: Observation[]) => {
  const files = filesOf(bundle)
  return resultsByHour(observations.map((o) => compare(bundle, files, o)).filter((c) => c !== null), files)
}

describe('choosing the bus to compare with', () => {
  const bundle = build()
  test('offers scheduled times within 90 minutes', () => {
    expect(calls(bundle, 'demo-line', 'B', at('07:20:00')).map((c) => c.scheduled)).toEqual([at('07:05:00'), at('08:05:00')])
    expect(calls(bundle, 'demo-line', 'B', at('15:00:00'))).toEqual([])
  })
  test('assumes the nearest one, but not when it is over 30 minutes away', () => {
    const likely = (time: string) => likelyCall(calls(bundle, 'demo-line', 'B', at(time)), new Set(), at(time))?.tripId
    expect(likely('07:30:00')).toBe('demo-line-07')
    expect(likely('07:40:00')).toBe('demo-line-08')
    expect(likely('08:40:00')).toBeUndefined()
  })
  test('does not assume a bus that is already recorded', () => {
    const list = calls(bundle, 'demo-line', 'B', at('07:06:00'))
    expect(likelyCall(list, new Set([observationKey(list[0]!)]), at('07:06:00'))).toBeUndefined()
  })
  test('leaves out trips that do not run that day', () => {
    const ids = (date: string) => calls(bundle, 'demo-line', 'B', at('12:00:00', date)).map((c) => c.tripId)
    expect(ids('2027-01-01')).toEqual(['demo-line-weekday'])
    expect(ids('2027-01-02')).toEqual([])
  })
  test('after midnight, finds last night’s trip and compares it correctly', () => {
    const now = at('00:37:00', '2027-01-02')
    const call = likelyCall(calls(bundle, 'demo-late', 'B', now), new Set(), now)!
    expect(call).toMatchObject({ tripId: 'demo-late-2430', scheduled: at('00:35:00', '2027-01-02') })
    const [result] = results(bundle, [observe(bundle, '00:35:00', '2027-01-02', 120, 'demo-late')])
    expect(result).toMatchObject({ hour: 24, median: 120 })
  })
  test('a loop offers its first stop twice: leaving, then arriving', () => {
    const found = calls(bundle, 'demo-loop', 'A', at('09:15:00'))
    expect(found.map((c) => [c.scheduled, c.isStart])).toEqual([[at('09:00:00'), true], [at('09:30:00'), false]])
    expect(new Set(found.map(observationKey)).size).toBe(2)
  })
  test('lists the directions of a route name and the stops of each', () => {
    expect(variantsOf(bundle, 'D1')).toEqual([
      { routeId: 'demo-line', direction: 0, from: 'Sample Harbour', towards: 'Sample Library' },
    ])
    const loop = stopsOf(bundle, filesOf(bundle).get('demo-loop')!, 0).map((stop) => stop.id)
    expect(new Set(loop).size).toBe(loop.length)
  })
})

describe('median error per route and hour', () => {
  test.each([[[3, 1, 2], 2], [[4, 1, 2, 3], 2.5], [[-5], -5]])('median of %j is %d', (values, expected) =>
    expect(median(values)).toBe(expected))
  test.each([[29, 'on time'], [-29, 'on time'], [240, '4 min late'], [-120, '2 min early']])('%d s is "%s"', (s, text) =>
    expect(errorText(s)).toBe(text))
  test('groups by the hour the trip starts, and counts days', () => {
    const bundle = build()
    const both = [...lateBy([2, 4, 60]), ...lateBy([1], bundle, '08:05:00')]
    expect(results(bundle, both)).toMatchObject([
      { hour: 7, count: 3, days: 3, median: 240, earliest: 120, latest: 3600 },
      { hour: 8, count: 1, days: 1, median: 60 },
    ])
  })
  test('a trip that starts at 07:50 counts as 07:00, even at a stop it reaches after 08:00', () => {
    const trip: Trip = { ...makeTrip(['A', '07:50:00'], ['B', '08:05:00']), id: 'edge' }
    const bundle = build({}, { ...feed, trips: [trip] })
    expect(results(bundle, [observe(bundle, '08:05:00', days[0]!, 0)])[0]!.hour).toBe(7)
  })
})

describe('suggested corrections', () => {
  const suggestion = (minutes: number[]) => results(build(), lateBy(minutes))[0]!.suggestion
  test('need 5 observations', () => {
    expect(suggestion([4, 4, 4, 4])).toBeNull()
    expect(suggestion([4, 4, 4, 4, 4])).toEqual({ routeId: 'demo-line', fromTime: '07:00', toTime: '08:00', minutes: 4 })
  })
  test('are not made for a median error under a minute', () => {
    expect(suggestion([0.9, 0.9, 0.9, 0.9, 0.9])).toBeNull()
    expect(suggestion([-3, -3, -3, -3, 20])).toMatchObject({ minutes: -3 })
  })

  const five = lateBy([4, 4, 4, 5, 6])
  const correction = results(build(), five)[0]!.suggestion!
  const corrected = build({ shiftTimes: [correction] })
  test('once applied, move the right trips and are not suggested again', () => {
    const starts = (bundle: Bundle) =>
      Object.fromEntries(filesOf(bundle).get('demo-line')!.trips.map((trip) => [trip.id, trip.start / 60]))
    expect(starts(corrected)).toMatchObject({ 'demo-line-07': 424, 'demo-line-08': 480 })
    expect(results(corrected, five)).toMatchObject([{ hour: 7, count: 5, median: 0, suggestion: null }])
  })
  test('observations before and after a correction agree, and a new one replaces it', () => {
    const after = days.map((date) => observe(corrected, '07:09:00', date, 180))
    expect(after[0]).toMatchObject({ correction: 240, scheduled: at('07:09:00') })
    expect(results(corrected, after)[0]).toMatchObject({ median: 180, suggestion: { minutes: 7 } })
    // The same buses, seen against the source timetable again.
    expect(results(build(), after)[0]).toMatchObject({ median: 420, suggestion: { minutes: 7 } })
  })
  test('the same bus counts once, also when a correction came in between', () => {
    expect(observationKey(observe(corrected, '07:09:00', days[0]!, 0))).toBe(observationKey(five[0]!))
  })
  test('ignore trips that have a shift of their own', () => {
    const bundle = build({ shiftTimes: [{ tripId: 'demo-line-07', minutes: 1 }] })
    expect(results(bundle, five)).toMatchObject([{ count: 5, median: 180, suggestion: null }])
  })
  test('name the direction only when the route file has two', () => {
    const back: Trip = { ...makeTrip(['C', '07:30:00'], ['B', '07:35:00'], ['A', '07:40:00']), id: 'back', direction: 1 }
    const twoWay = { ...feed, trips: [...feed.trips, back] }
    const { suggestion: found } = results(build({}, twoWay), five)[0]!
    expect(found).toMatchObject({ direction: 0 })
    const starts = build({ shiftTimes: [found] }, twoWay).files.flatMap((file) => file.trips)
    expect(starts.find((trip) => trip.id === 'back')!.start).toBe(450 * 60)
    expect(starts.find((trip) => trip.id === 'demo-line-07')!.start).toBe(424 * 60)
  })
  test('leave out observations of trips that changed in the source', () => {
    const bundle = build()
    const moved = five.map((o) => ({ ...o, scheduled: o.scheduled + 60_000 }))
    const gone = five.map((o) => ({ ...o, tripId: 'nope' }))
    expect(results(bundle, [...moved, ...gone])).toEqual([])
  })
})

describe('CSV of observations', () => {
  const list = lateBy([4, -2.5]).map((o) => ({ ...o, stopName: 'Market, "Old" ಮಂಗಳೂರು', correction: 90 }))
  test('comes back the same', () => {
    expect(observationsFromCsv(observationsToCsv(list))).toEqual({ observations: list, problems: [] })
  })
  test('shows Mangaluru time and the difference', () => {
    expect(observationsToCsv(list)).toContain('2027-01-01T07:05:00+05:30,2027-01-01T07:09:00+05:30,4,1.5')
  })
  test('uses the edited time, not the old difference', () => {
    const edited = observationsToCsv(list).replace('07:09:00', '07:10:00')
    expect(observationsFromCsv(edited).observations[0]!.actual).toBe(at('07:10:00'))
  })
  test('skips rows it cannot read, and says which', () => {
    const broken = observationsToCsv(list).replace('2027-01-01T07:09:00+05:30', '01-01-2027 07:09')
    expect(observationsFromCsv(broken)).toMatchObject({ observations: [{}], problems: ['Row 2: cannot read actual_time'] })
  })
  test('refuses another kind of file', () => {
    expect(() => observationsFromCsv('a,b\n1,2\n')).toThrow('Missing columns: route_id')
    expect(() => observationsFromCsv('')).toThrow('no observations')
  })
  test('importing twice adds nothing, and keeps what was there', () => {
    const other = { ...list[0]!, actual: list[0]!.actual + 60_000 }
    expect(mergeObservations(list, list)).toEqual({ observations: list, added: 0 })
    expect(mergeObservations(list, [other]).observations).toEqual(list)
    expect(mergeObservations([], list).added).toBe(2)
  })
})

describe('adding approved corrections to overrides.json', () => {
  const entry = (minutes: number, extra = {}) => ({ routeId: 'demo-line', fromTime: '07:00', toTime: '08:00', minutes, ...extra })
  const approved = (...shiftTimes: unknown[]) => JSON.stringify({ shiftTimes })
  test('works without a file yet', () => {
    const { json, added, replaced } = mergeCorrections(null, approved(entry(4)))
    expect(JSON.parse(json)).toEqual({ shiftTimes: [entry(4)] })
    expect([added, replaced]).toEqual([['demo-line, trips starting 07:00-08:00: +4 min'], []])
  })
  test('keeps everything else, replaces the same hour and lets the new entry win', () => {
    const existing = {
      disableTrips: [{ tripId: 'demo-line-17', reason: 'Stopped' }],
      shiftTimes: [entry(4), { routeId: 'demo-line', minutes: 1 }],
      routeDays: [],
    }
    const { json, replaced } = mergeCorrections(JSON.stringify(existing), approved(entry(6)))
    expect(JSON.parse(json)).toEqual({ ...existing, shiftTimes: [{ routeId: 'demo-line', minutes: 1 }, entry(6)] })
    expect(replaced).toEqual(['demo-line, trips starting 07:00-08:00: +6 min (was 4 min)'])
    const starts = applyOverrides(feed, parseOverrides(json)).trips
    expect(starts.find((trip) => trip.id === 'demo-line-07')!.stopTimes[0]!.depart / 60).toBe(426)
  })
  test('directions are separate corrections', () => {
    const existing = approved(entry(1, { direction: 0 }))
    expect(JSON.parse(mergeCorrections(existing, approved(entry(2, { direction: 1 }))).json).shiftTimes).toHaveLength(2)
  })
  test.each([
    ['a file with other changes', JSON.stringify({ disableTrips: [{ tripId: 'x' }] }), 'no approved corrections'],
    ['an empty list', approved(), 'no approved corrections'],
    ['a damaged file', '{', 'not valid JSON'],
    ['a direction for one trip', approved({ tripId: 'x', direction: 1, minutes: 2 }), 'direction of 0 or 1'],
  ])('refuses %s', (_name, json, message) => expect(() => mergeCorrections(null, json)).toThrow(message))
  test('stops when overrides.json itself has a mistake', () => {
    expect(() => mergeCorrections('{"shiftTime":[]}', approved(entry(1)))).toThrow('"shiftTime"')
  })
})
