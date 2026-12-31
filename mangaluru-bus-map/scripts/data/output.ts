import {
  encodeLine,
  type PatternRow,
  type RouteFile,
  type RouteSummary,
  type TimetableIndex,
} from '../../src/shared/format.ts'
import { isUsableShape, type CleanTrip } from './clean.ts'
import type { Feed } from './gtfs.ts'

/** Builds the index and one file per route. Trips with the same stops and run times share a pattern. */
export function buildOutput(
  feed: Feed,
  trips: CleanTrip[],
  info: { sample: boolean; generatedAt: string },
): { index: TimetableIndex; files: Map<string, RouteFile> } {
  const usedStops = [...new Set(trips.flatMap((trip) => trip.stopTimes.map((time) => time.stopId)))].sort()
  const stopIndex = new Map(usedStops.map((id, i) => [id, i]))
  const tripsByRoute = Map.groupBy(trips, (trip) => trip.routeId)
  const files = new Map<string, RouteFile>()
  const routes: RouteSummary[] = []

  for (const [i, routeId] of [...tripsByRoute.keys()].sort().entries()) {
    const route = feed.routes.get(routeId)!
    const routeTrips = tripsByRoute.get(routeId)!.toSorted(
      (a, b) => a.stopTimes[0]!.depart - b.stopTimes[0]!.depart || (a.id < b.id ? -1 : 1),
    )
    const file: RouteFile = { schema: 1, id: routeId, shapes: [], patterns: [], trips: [] }
    const shapeIndex = new Map<string, number>()
    const patternIndex = new Map<string, number>()

    for (const trip of routeTrips) {
      let shape = shapeIndex.get(trip.shapeId)
      if (shape === undefined) {
        const points = feed.shapes.get(trip.shapeId)
        shape = isUsableShape(points) ? file.shapes.push(encodeLine(points)) - 1 : -1
        shapeIndex.set(trip.shapeId, shape)
      }
      const start = trip.stopTimes[0]!.depart
      const row: PatternRow = {
        direction: trip.direction,
        shape,
        stops: trip.stopTimes.map((time) => stopIndex.get(time.stopId)!),
        arrive: trip.stopTimes.map((time) => time.arrive - start),
        depart: trip.stopTimes.map((time) => time.depart - start),
      }
      const key = JSON.stringify(row)
      let pattern = patternIndex.get(key)
      if (pattern === undefined) {
        pattern = file.patterns.push(row) - 1
        patternIndex.set(key, pattern)
      }
      const { id, headsign, days, confidence, flags, shift, ownShift } = trip
      // JSON leaves out the last two when they are undefined.
      file.trips.push({ id, headsign, pattern, start, days, confidence, flags, shift, ownShift })
    }

    // Numbered, because route IDs that differ only in capitals clash on Windows.
    const path = `routes/${String(i).padStart(3, '0')}.json`
    files.set(path, file)
    const count = (level: string) => routeTrips.filter((trip) => trip.confidence === level).length
    routes.push({
      ...route,
      file: path,
      stops: [...new Set(file.patterns.flatMap((pattern) => pattern.stops))],
      trips: routeTrips.length,
      confidence: [count('high'), count('medium'), count('low')],
    })
  }

  return {
    index: {
      schema: 1,
      sample: info.sample,
      generatedAt: info.generatedAt,
      feedVersion: feed.version,
      validFrom: feed.validFrom,
      validTo: feed.validTo,
      stops: usedStops.map((id) => {
        const stop = feed.stops.get(id)!
        return [id, stop.name, stop.at![0], stop.at![1]]
      }),
      routes,
    },
    files,
  }
}
