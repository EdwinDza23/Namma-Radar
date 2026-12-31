import { FLAGS, FLAG_TEXT } from '../../src/shared/format.ts'
import { distanceM } from '../../src/shared/geo.ts'
import { LIMITS, REMOVALS, REMOVAL_TEXT, type CleanResult, type CleanTrip } from './clean.ts'
import { daysText, formatTime, type Feed, type Trip } from './gtfs.ts'
import type { OverrideResult } from './overrides.ts'

/** Counted by hand on this date. A difference usually means the source was updated. */
export const EXPECTED = {
  measuredOn: '31 Dec 2026',
  routes: 208,
  stops: 1394,
  trips: 2079,
  'trips with a gap over 60 min': 77,
  'trips left after removing those': 2002,
  'routes left after removing those': 200,
  'remaining trips over 4 hours': 15,
  'trips with no shape': 53,
}

export function compareCounts(feed: Feed): { name: string; expected: number; actual: number }[] {
  const longGap = (trip: Trip) =>
    trip.stopTimes.some((time, i) => i > 0 && time.arrive - trip.stopTimes[i - 1]!.depart > LIMITS.removeGapS)
  const left = feed.trips.filter((trip) => !longGap(trip))
  const actual: Record<Exclude<keyof typeof EXPECTED, 'measuredOn'>, number> = {
    routes: feed.routes.size,
    stops: feed.stops.size,
    trips: feed.trips.length,
    'trips with a gap over 60 min': feed.trips.length - left.length,
    'trips left after removing those': left.length,
    'routes left after removing those': new Set(left.map((trip) => trip.routeId)).size,
    'remaining trips over 4 hours': left.filter(
      (trip) => (trip.stopTimes.at(-1)?.arrive ?? 0) - (trip.stopTimes[0]?.depart ?? 0) > LIMITS.longTripS,
    ).length,
    'trips with no shape': feed.trips.filter((trip) => !feed.shapes.has(trip.shapeId)).length,
  }
  return Object.entries(actual).map(([name, value]) => ({
    name,
    expected: EXPECTED[name as keyof typeof actual],
    actual: value,
  }))
}

/** Straight-line speed between consecutive stops, in km/h. */
export function legSpeeds(feed: Feed, trips: Trip[]): number[] {
  return trips.flatMap((trip) =>
    trip.stopTimes.slice(1).flatMap((time, i) => {
      const from = feed.stops.get(trip.stopTimes[i]!.stopId)?.at
      const to = feed.stops.get(time.stopId)?.at
      const seconds = time.arrive - trip.stopTimes[i]!.depart
      return from && to && seconds > 0 ? [(distanceM(from, to) / seconds) * 3.6] : []
    }),
  )
}

export interface Terminus {
  routeId: string
  lastStop: string
  destination: string
  /** To the nearest stop with the destination's name; null when no stop has it. */
  shortByM: number | null
}

const sameName = (a: string, b: string) => {
  const plain = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  return plain(a) === plain(b)
}

/** Compares each route's first and last listed stop with the ends in its name, "Start to Destination". */
export function checkTermini(feed: Feed): { routes: number; startMatches: number; endMatches: number; short: Terminus[] } {
  const result = { routes: 0, startMatches: 0, endMatches: 0, short: [] as Terminus[] }
  for (const [routeId, trips] of Map.groupBy(feed.trips, (trip) => trip.routeId)) {
    const trip = trips[0]!
    const first = feed.stops.get(trip.stopTimes[0]?.stopId ?? '')
    const last = feed.stops.get(trip.stopTimes.at(-1)?.stopId ?? '')
    const longName = feed.routes.get(routeId)?.longName ?? ''
    if (!first || !last?.at || !trip.headsign || !longName.endsWith(` to ${trip.headsign}`)) continue
    result.routes++
    if (sameName(longName.slice(0, -` to ${trip.headsign}`.length), first.name)) result.startMatches++
    if (sameName(trip.headsign, last.name)) {
      result.endMatches++
      continue
    }
    const distances = [...feed.stops.values()].flatMap((stop) =>
      stop.at && sameName(stop.name, trip.headsign) ? [distanceM(stop.at, last.at!)] : [],
    )
    result.short.push({
      routeId,
      lastStop: last.name,
      destination: trip.headsign,
      shortByM: distances.length > 0 ? Math.min(...distances) : null,
    })
  }
  result.short.sort((a, b) => (b.shortByM ?? -1) - (a.shortByM ?? -1))
  return result
}

export interface RouteToCheck {
  routeId: string
  score: number
  problems: string[]
}

/** Score per trip: removed 3, low 2, medium 1. Ties: the stop furthest from the line. */
export function rankRoutes(clean: CleanResult): RouteToCheck[] {
  const removed = Map.groupBy(clean.removed, (item) => item.trip.routeId)
  const kept = Map.groupBy(clean.trips, (trip) => trip.routeId)
  const offset = (trips: CleanTrip[]) => Math.max(0, ...trips.map((trip) => trip.maxOffsetM ?? 0))
  return [...new Set([...removed.keys(), ...kept.keys()])]
    .map((routeId) => {
      const gone = removed.get(routeId) ?? []
      const trips = kept.get(routeId) ?? []
      const count = (level: string) => trips.filter((trip) => trip.confidence === level).length
      const problems = gone.length > 0 ? [`${gone.length} removed (${gone[0]!.reasons[0]!.detail})`] : []
      for (const flag of FLAGS) {
        const n = trips.filter((trip) => trip.flags.includes(flag)).length
        if (n > 0) problems.push(`${n} ${n === 1 ? 'trip' : 'trips'}: ${FLAG_TEXT[flag]}`)
      }
      return { routeId, problems, offset: offset(trips), score: gone.length * 3 + count('low') * 2 + count('medium') }
    })
    .filter((route) => route.score > 0)
    .sort((a, b) => b.score - a.score || b.offset - a.offset || (a.routeId < b.routeId ? -1 : 1))
    .map(({ routeId, problems, score }) => ({ routeId, problems, score }))
}

const cell = (value: string | number) => String(value).replaceAll('|', '\\|').replace(/\s+/g, ' ')
const table = (header: string[], rows: (string | number)[][]) =>
  [header, header.map(() => '---'), ...rows].map((row) => `| ${row.map(cell).join(' | ')} |`).join('\n')
const percent = (part: number, whole: number) => (whole === 0 ? '0%' : `${((part / whole) * 100).toFixed(1)}%`)

export function buildReport(input: {
  feed: Feed
  overrides: OverrideResult
  clean: CleanResult
  sample: boolean
  generatedAt: string
  source: string
  warnings: string[]
}): string {
  const { feed, overrides, clean } = input
  const { trips } = clean
  const routeName = (id: string) => {
    const route = feed.routes.get(id)
    return route ? `${route.shortName} (${route.longName})` : id
  }
  const countBy = (level: string) => trips.filter((trip) => trip.confidence === level).length
  const keptRoutes = new Set(trips.map((trip) => trip.routeId))
  const keptStops = new Set(trips.flatMap((trip) => trip.stopTimes.map((time) => time.stopId)))
  const lostRoutes = [...feed.routes.keys()].filter((id) => !keptRoutes.has(id))
  const keptStopTimes = trips.reduce((sum, trip) => sum + trip.stopTimes.length, 0)
  const startOf = (trip: Trip) => trip.stopTimes[0]?.depart ?? NaN

  const runningAt = (list: Trip[], time: number) =>
    list.filter((trip) => startOf(trip) <= time && time <= trip.stopTimes.at(-1)!.arrive).length
  const sharedIds = new Set(clean.sharedTimetables.flatMap((group) => group.routeIds))
  const real = trips.filter((trip) => !sharedIds.has(trip.routeId))
  const sharedTrips = trips.length - real.length

  const speeds = legSpeeds(feed, feed.trips).sort((a, b) => a - b)
  const median = speeds[Math.floor(speeds.length / 2)] ?? 0
  const nearMedian = speeds.filter((speed) => Math.abs(speed - median) <= 0.6).length
  const profiles = Map.groupBy(feed.trips, (trip) => trip.routeId)
  const oneProfile = [...profiles.values()].filter(
    (list) =>
      list.length > 1 &&
      new Set(list.map((trip) => trip.stopTimes.map((time) => time.arrive - startOf(trip)).join())).size === 1,
  ).length
  const multiTrip = [...profiles.values()].filter((list) => list.length > 1).length

  const farStops = [...feed.stops.values()].filter((stop) => stop.at && distanceM(stop.at, LIMITS.centre) > 250_000)
  const outside = [...Map.groupBy(trips.filter((t) => t.flags.includes('OUTSIDE_AREA')), (t) => t.routeId)]
  const offLine = new Map<string, { trip: CleanTrip; count: number }>()
  for (const trip of trips) {
    if ((trip.maxOffsetM ?? 0) <= LIMITS.stopOffLineM) continue
    offLine.set(trip.routeId, { trip, count: (offLine.get(trip.routeId)?.count ?? 0) + 1 })
  }

  const termini = checkTermini(feed)
  const knownShort = termini.short.filter((item) => item.shortByM !== null)
  const farShort = knownShort.filter((item) => item.shortByM! > 5000)

  const parts: string[] = []
  parts.push(`# Data quality report${input.sample ? ' (invented sample data)' : ''}

Made ${input.generatedAt} from ${input.source}, feed version \`${feed.version}\`.
Local use only: this file contains timetable data that must not be republished.

**No trip here has been checked against a real bus.** "High" confidence means only that no problem was found in the data.`)

  parts.push(`## Before and after

${table(
    ['', 'Source', 'After cleaning', 'Change'],
    [
      ['Trips', feed.trips.length, trips.length, trips.length - feed.trips.length],
      ['Routes with trips', profiles.size, keptRoutes.size, keptRoutes.size - profiles.size],
      ['Stops in use', feed.stops.size, keptStops.size, keptStops.size - feed.stops.size],
      ['Stop times', feed.stopTimeRows, keptStopTimes, keptStopTimes - feed.stopTimeRows],
    ],
  )}

Trips: ${feed.trips.length} in the source, minus ${overrides.disabled.length} disabled in overrides.json, minus ${clean.removed.length} removed by the rules, minus ${clean.duplicates.length} duplicates = ${trips.length}.
${lostRoutes.length > 0 ? `\nRoutes left with no trips (${lostRoutes.length}): ${lostRoutes.map(routeName).join('; ')}.` : ''}`)

  if (!input.sample) {
    parts.push(`## Counts compared with ${EXPECTED.measuredOn}

${table(
      ['', 'Expected', 'Now', ''],
      compareCounts(feed).map((c) => [c.name, c.expected, c.actual, c.expected === c.actual ? 'same' : 'DIFFERENT']),
    )}`)
  }
  parts.push(`## Warnings\n\n${input.warnings.map((warning) => `- ${warning}`).join('\n') || 'None.'}`)

  parts.push(`## Problems with the whole feed

These affect how far any estimate can be trusted, and no cleaning rule can fix them.

### Stop lists end before the destination

- The first stop has the name of the route's start on ${termini.startMatches} of ${termini.routes} routes. The last stop has the name of its destination on ${termini.endMatches} of ${termini.routes}.
- On these routes a bus will disappear from the map before it arrives. Nothing was added to fill the missing part.
- ${knownShort.length} of the ${termini.short.length} affected destinations share a name with a stop elsewhere in the feed. Measured in a straight line to the nearest one, ${farShort.length} routes end more than 5 km short.
${
    farShort.length === 0
      ? ''
      : `
${table(
          ['Route', 'Last stop listed', 'Destination', 'Short by about'],
          farShort.map((item) => [
            routeName(item.routeId),
            item.lastStop,
            item.destination,
            `${(item.shortByM! / 1000).toFixed(0)} km`,
          ]),
        )}
`
  }
### Times between stops look calculated, not observed

- ${percent(nearMedian, speeds.length)} of stop-to-stop times work out at ${median.toFixed(1)} km/h (within 0.6) in a straight line. Real buses vary far more.
- ${oneProfile} of ${multiTrip} routes with more than one trip have exactly the same running time on every trip, at rush hour and at night.
- The fastest leg is ${(speeds.at(-1) ?? 0).toFixed(1)} km/h.

### Many routes share one departure pattern

${
    clean.sharedTimetables.length === 0
      ? 'None found.'
      : `${sharedIds.size} routes in the source (${sharedTrips} of ${trips.length} kept trips, ${percent(sharedTrips, trips.length)}) use a pattern shared by at least ${LIMITS.sharedMinRoutes} routes. It may be a placeholder. Routes with the same pattern moved by some minutes are counted together.

${table(
          ['Routes', 'Trips per route', 'Pattern, shown from the most common first departure'],
          clean.sharedTimetables.map((group) => {
            const firsts = group.routeIds.map((id) => Math.min(...profiles.get(id)!.map(startOf)))
            const counts = [...Map.groupBy(firsts, (first) => first)].sort((a, b) => b[1].length - a[1].length)
            const first = counts[0]![0]
            return [
              group.routeIds.length,
              group.pattern.length,
              group.pattern.map((offset) => formatTime(first + offset).slice(0, 5)).join(' '),
            ]
          }),
        )}`
  }

### Buses running at each hour

${table(
    ['Time', 'Source', 'After cleaning', 'Without shared patterns'],
    Array.from({ length: 22 }, (_, i) => i + 5).map((hour) => [
      formatTime(hour * 3600).slice(0, 5),
      runningAt(feed.trips.filter((trip) => trip.stopTimes.length > 0), hour * 3600),
      runningAt(trips, hour * 3600),
      runningAt(real, hour * 3600),
    ]),
  )}

### Days

The feed was collected on one Monday. Days of operation in the cleaned data: ${[...Map.groupBy(trips, (trip) => trip.days)].map(([days, list]) => `${list.length} trips ${daysText(days)}`).join('; ') || 'none'}. Weekend service is unverified.`)

  parts.push(`## Confidence

${table(
    ['Rating', 'Trips', 'Share', 'Rule'],
    [
      ['High', countBy('high'), percent(countBy('high'), trips.length), 'No flags'],
      ['Medium', countBy('medium'), percent(countBy('medium'), trips.length), 'One minor flag'],
      ['Low', countBy('low'), percent(countBy('low'), trips.length), 'A serious flag, or two or more flags'],
    ],
  )}

Minor flags: starts after 21:00, a stop 200 m to 1 km from the line, shared departure pattern. All others are serious.

## Flagged trips (kept)

A trip can have several flags.

${table(
    ['Flag', 'Trips', 'Routes', 'Meaning: the trip…'],
    FLAGS.map((flag) => {
      const list = trips.filter((trip) => trip.flags.includes(flag))
      return [flag, list.length, new Set(list.map((trip) => trip.routeId)).size, FLAG_TEXT[flag]]
    }),
  )}

${trips.filter((trip) => startOf(trip) === LIMITS.eveningStartS).length} trips start at exactly 21:00:00 and are not counted as "after 21:00".`)

  parts.push(`## Routes and stops in the wrong place

${
    outside.length === 0
      ? 'No route stays more than 30 km from Mangaluru.'
      : `These routes never come within 30 km of Mangaluru. They are kept with low confidence; disable them in overrides.json if they do not belong.

${table(['Route', 'Trips', 'Route ID'], outside.map(([id, list]) => [routeName(id), list.length, id]))}`
  }

${
    farStops.length === 0
      ? 'No stop is over 250 km away.'
      : `Stops over 250 km from Mangaluru, in the source data:

${table(['Stop', 'Position', 'Distance'], farStops.map((s) => [s.name, s.at!.join(', '), `${Math.round(distanceM(s.at!, LIMITS.centre) / 1000)} km`]))}`
  }

### Routes with a stop over 200 m from the line

${
    offLine.size === 0
      ? 'None.'
      : table(
          ['Route', 'Trips', 'Furthest stop from the line'],
          [...offLine.values()]
            .sort((a, b) => b.trip.maxOffsetM! - a.trip.maxOffsetM!)
            .map(({ trip, count }) => [routeName(trip.routeId), count, `${Math.round(trip.maxOffsetM!)} m`]),
        )
  }`)

  const toCheck = rankRoutes(clean)
  parts.push(`## The 20 routes most in need of checking by hand

Score: 3 for each removed trip, 2 for each low and 1 for each medium. Equal scores are ordered by the stop furthest from the line. ${toCheck.length} routes have a score above 0.${
    toCheck.length > 20 && toCheck[19]!.score === toCheck[20]!.score
      ? ` ${toCheck.filter((r) => r.score === toCheck[19]!.score).length} routes share the score ${toCheck[19]!.score}, so the end of this list is a close call.`
      : ''
  }

${table(
    ['#', 'Route', 'Score', 'Problems', 'Route ID'],
    toCheck.slice(0, 20).map((r, i) => [i + 1, routeName(r.routeId), r.score, r.problems.join('; '), r.routeId]),
  )}`)

  parts.push(`## Removed trips

${table(
    ['Rule', 'Trips'],
    REMOVALS.map((code) => [
      REMOVAL_TEXT[code],
      clean.removed.filter((item) => item.reasons.some((reason) => reason.code === code)).length,
    ]),
  )}

Duplicates removed: ${clean.duplicates.length}.

### Every removed trip

${
    clean.removed.length === 0
      ? 'None.'
      : table(
          ['Trip', 'Route', 'Starts', 'Reason'],
          clean.removed.map(({ trip, reasons }) => [
            trip.id,
            routeName(trip.routeId),
            Number.isNaN(startOf(trip)) ? '?' : formatTime(startOf(trip)),
            reasons.map((reason) => `${REMOVAL_TEXT[reason.code]}: ${reason.detail}`).join('; '),
          ]),
        )
  }${
    clean.duplicates.length === 0
      ? ''
      : `\n\n### Duplicates\n\n${table(['Trip', 'Route', 'Kept instead'], clean.duplicates.map((d) => [d.trip.id, routeName(d.trip.routeId), d.keptId]))}`
  }`)

  parts.push(`## Overrides

Disabled ${overrides.disabled.length}, shifted ${overrides.shifted}, days changed ${overrides.daysChanged}.${
    overrides.disabled.length === 0
      ? ''
      : `\n\n${table(['Disabled trip', 'Route', 'Reason'], overrides.disabled.map((d) => [d.trip.id, routeName(d.trip.routeId), d.reason]))}`
  }`)
  return `${parts.join('\n\n')}\n`
}
