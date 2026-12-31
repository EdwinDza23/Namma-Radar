import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { applyOverrides, parseOverrides } from '../scripts/data/overrides.ts'
import { sampleFeed } from './helpers.ts'

const feed = sampleFeed()
const apply = (value: unknown) => applyOverrides(feed, parseOverrides(JSON.stringify(value)))
const startMinute = (result: ReturnType<typeof apply>, id: string) =>
  result.trips.find((trip) => trip.id === id)!.stopTimes[0]!.depart / 60

describe('overrides', () => {
  test('an empty file changes nothing', () => {
    expect(apply({}).trips).toEqual(feed.trips)
  })
  test('disable one trip, or a whole route', () => {
    const one = apply({ disableTrips: [{ tripId: 'demo-line-07', reason: 'Stopped' }] })
    expect(one.trips).toHaveLength(feed.trips.length - 1)
    expect(one.disabled).toMatchObject([{ trip: { id: 'demo-line-07' }, reason: 'Stopped' }])
    expect(apply({ disableTrips: [{ routeId: 'demo-line' }] }).disabled).toHaveLength(5)
  })
  test('shift every time in a trip, without changing the feed', () => {
    const result = apply({ shiftTimes: [{ tripId: 'demo-line-07', minutes: 4 }] })
    const times = result.trips.find((trip) => trip.id === 'demo-line-07')!.stopTimes
    expect(times.map((time) => [time.arrive / 60, time.depart / 60])).toEqual([[424, 424], [429, 430], [435, 435]])
    expect(feed.trips.find((trip) => trip.id === 'demo-line-07')!.stopTimes[0]!.depart).toBe(420 * 60)
  })
  test('shift a route only between two times; the end time is not included', () => {
    const result = apply({ shiftTimes: [{ routeId: 'demo-line', fromTime: '07:00', toTime: '08:00', minutes: -3 }] })
    expect(startMinute(result, 'demo-line-07')).toBe(417)
    expect(startMinute(result, 'demo-line-08')).toBe(480)
    expect(result.shifted).toBe(2)
  })
  test('a shift for the trip beats one for its route', () => {
    const result = apply({
      shiftTimes: [{ tripId: 'demo-line-07', minutes: 1 }, { routeId: 'demo-line', minutes: 10 }],
    })
    expect(startMinute(result, 'demo-line-07')).toBe(421)
    expect(startMinute(result, 'demo-line-08')).toBe(490)
  })
  test('a shift to before midnight is refused with a warning', () => {
    const result = apply({ shiftTimes: [{ tripId: 'demo-line-07', minutes: -500 }] })
    expect(startMinute(result, 'demo-line-07')).toBe(420)
    expect(result.warnings).toHaveLength(1)
  })
  test('set the days a route runs', () => {
    const result = apply({ routeDays: [{ routeId: 'demo-line', days: ['mon', 'sun'] }] })
    expect(result.trips.filter((trip) => trip.routeId === 'demo-line').every((trip) => trip.days === 65)).toBe(true)
    expect(result.trips.find((trip) => trip.routeId === 'demo-loop')!.days).toBe(127)
  })
  test('IDs that are not in the feed give a warning', () => {
    const result = apply({ disableTrips: [{ tripId: 'nope' }], routeDays: [{ routeId: 'nope', days: ['mon'] }] })
    expect(result.warnings).toHaveLength(2)
  })
  test.each([
    ['not JSON', '{', 'not valid JSON'],
    ['misspelled list', '{"disabledTrips":[]}', '"disabledTrips"'],
    ['misspelled field', '{"disableTrips":[{"trip":"x"}]}', 'unknown field "trip"'],
    ['no ID', '{"disableTrips":[{}]}', 'tripId or a routeId'],
    ['bad day', '{"routeDays":[{"routeId":"x","days":["monday"]}]}', 'unknown day "monday"'],
    ['bad time', '{"shiftTimes":[{"routeId":"x","fromTime":"7am","minutes":1}]}', '"07:30"'],
    ['minutes as text', '{"shiftTimes":[{"routeId":"x","minutes":"5"}]}', 'number of minutes'],
  ])('a mistake stops the build with a clear message: %s', (_name, json, message) => {
    expect(() => parseOverrides(json)).toThrow(message)
  })
  test('the example file is valid', () => {
    const json = readFileSync(join(import.meta.dirname, '../data/overrides.example.json'), 'utf8')
    expect(parseOverrides(json).shiftTimes).toHaveLength(2)
  })
})
