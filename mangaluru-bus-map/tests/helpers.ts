import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseFeed, parseTime, REQUIRED_COLUMNS, type Feed, type GtfsText, type Trip } from '../scripts/data/gtfs.ts'

export function sampleText(): GtfsText {
  const dir = join(import.meta.dirname, 'fixtures/sample-gtfs')
  return Object.fromEntries(
    Object.keys(REQUIRED_COLUMNS).map((name) => [name, readFileSync(join(dir, name), 'utf8')]),
  ) as GtfsText
}
export const sampleFeed = (): Feed => parseFeed(sampleText())

/** A trip on the sample stops: makeTrip(['A', '10:00:00'], ['B', '10:05:00']). */
export function makeTrip(...times: [stop: string, arrive: string, depart?: string][]): Trip {
  return {
    id: 'test-trip',
    routeId: 'demo-line',
    headsign: 'Sample Library',
    direction: 0,
    shapeId: 'demo-line',
    days: 127,
    stopTimes: times.map(([stop, arrive, depart = arrive]) => ({
      stopId: `demo-${stop}`,
      arrive: parseTime(arrive),
      depart: parseTime(depart),
    })),
  }
}
