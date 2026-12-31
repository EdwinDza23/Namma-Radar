import { describe, expect, test } from 'vitest'
import { cleanTrips } from '../scripts/data/clean.ts'
import { parseCsv } from '../src/shared/csv.ts'
import { formatTime, parseFeed, parseTime } from '../scripts/data/gtfs.ts'
import { buildOutput } from '../scripts/data/output.ts'
import { applyOverrides, NO_OVERRIDES } from '../scripts/data/overrides.ts'
import { buildReport, checkTermini, compareCounts, rankRoutes } from '../scripts/data/report.ts'
import { decodeLine, encodeLine } from '../src/shared/format.ts'
import { sampleFeed, sampleText } from './helpers.ts'

test('CSV with quotes, commas, a byte-order mark and Windows line ends', () => {
  expect(parseCsv('\uFEFFid,name\r\n1,"Stop ""A"", North"\r\n2,\r\n')).toEqual([
    { id: '1', name: 'Stop "A", North' },
    { id: '2', name: '' },
  ])
})

test('times can pass 24:00:00', () => {
  expect(parseTime('25:10:05')).toBe(90605)
  expect(formatTime(90605)).toBe('25:10:05')
  expect(parseTime('7:05:00')).toBe(25500)
  for (const text of ['', '10:60:00', '10:00', 'soon']) expect(parseTime(text)).toBeNaN()
})

describe('reading the feed', () => {
  test('days, coordinates and late times', () => {
    const feed = sampleFeed()
    expect(feed.trips.find((trip) => trip.id === 'demo-line-weekday')!.days).toBe(31)
    expect(feed.stops.get('demo-X')!.at).toBeNull()
    expect(feed.trips.find((trip) => trip.id === 'demo-late-2430')!.stopTimes[0]!.depart).toBe(88200)
    expect(feed.warnings).toEqual([])
  })
  test('stop times and shape points are sorted by sequence', () => {
    const text = sampleText()
    for (const name of ['stop_times.txt', 'shapes.txt'] as const) {
      const [header, ...rows] = text[name].trim().split('\n')
      text[name] = [header, ...rows.reverse()].join('\n')
    }
    const feed = parseFeed(text)
    expect(feed.trips).toEqual(sampleFeed().trips)
    expect(feed.shapes.get('demo-loop')).toEqual(sampleFeed().shapes.get('demo-loop'))
  })
  test('a missing column stops the build', () => {
    const text = { ...sampleText(), 'stops.txt': 'stop_id,stop_name\na,b\n' }
    expect(() => parseFeed(text)).toThrow('stops.txt is missing columns: stop_lat, stop_lon')
  })
})

describe('output', () => {
  const feed = sampleFeed()
  const clean = cleanTrips(feed, feed.trips)
  const { index, files } = buildOutput(feed, clean.trips, { sample: true, generatedAt: 'now' })

  test('every kept trip can be rebuilt exactly', () => {
    const rebuilt = index.routes.flatMap((route) => {
      const file = files.get(route.file)!
      expect(file.id).toBe(route.id)
      return file.trips.map((trip) => {
        const pattern = file.patterns[trip.pattern]!
        return {
          id: trip.id,
          stopTimes: pattern.stops.map((stop, i) => ({
            stopId: index.stops[stop]![0],
            arrive: trip.start + pattern.arrive[i]!,
            depart: trip.start + pattern.depart[i]!,
          })),
        }
      })
    })
    const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id)
    expect(rebuilt.sort(byId)).toEqual(clean.trips.map(({ id, stopTimes }) => ({ id, stopTimes })).sort(byId))
  })
  test('trips with the same run times share a pattern, and unused stops are left out', () => {
    expect(files.get(index.routes.find((r) => r.id === 'demo-line')!.file)!.patterns).toHaveLength(1)
    expect(index.stops.map((stop) => stop[0])).not.toContain('demo-X')
  })
  test('a trip without a line has shape -1', () => {
    const file = files.get(index.routes.find((r) => r.id === 'demo-noshape')!.file)!
    expect(file).toMatchObject({ shapes: [], patterns: [{ shape: -1 }] })
  })
  test('packing a line keeps its points', () => {
    const line: [number, number][] = [[12.87, 74.85], [12.87123, 74.84999], [-1.5, 0]]
    expect(decodeLine(encodeLine(line))).toEqual(line)
  })
})

describe('report', () => {
  const feed = sampleFeed()
  const clean = cleanTrips(feed, feed.trips)
  test('lists every removed trip and says it is an estimate', () => {
    const report = buildReport({
      feed, clean, overrides: applyOverrides(feed, NO_OVERRIDES), sample: true, generatedAt: 'now', source: 'test', warnings: [],
    })
    for (const { trip } of clean.removed) expect(report).toContain(`| ${trip.id} |`)
    expect(report).toContain('| Trips | 18 | 12 | -6 |')
    expect(report).toContain('No trip here has been checked against a real bus')
  })
  test('the route with most problems comes first', () => {
    expect(rankRoutes(clean)[0]).toMatchObject({ routeId: 'demo-bad', score: 19 })
  })
  test('finds a stop list that ends before the destination', () => {
    const line = feed.trips.find((trip) => trip.id === 'demo-line-07')!
    expect(checkTermini({ ...feed, trips: [line] })).toMatchObject({ routes: 1, startMatches: 1, endMatches: 1, short: [] })
    const cut = checkTermini({ ...feed, trips: [{ ...line, stopTimes: line.stopTimes.slice(0, -1) }] })
    expect(cut).toMatchObject({ endMatches: 0, short: [{ lastStop: 'Sample Market', destination: 'Sample Library' }] })
    expect(cut.short[0]!.shortByM).toBeCloseTo(1084, 0)
  })
  test('counts that differ from the measured ones are found', () => {
    expect(compareCounts(feed).find((count) => count.name === 'trips')).toEqual({ name: 'trips', expected: 2079, actual: 18 })
  })
})
