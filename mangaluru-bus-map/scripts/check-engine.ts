/**
 * npm run check:engine    runs the position engine on every trip in public/data
 *
 * Follows each trip from start to end and stops with an error if a bus is shown
 * at the wrong time, jumps, moves too fast or misses a stop.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { positionAt, positionsAt, prepareRoute, type BusPosition } from '../src/engine/positions.ts'
import { DAY_S, dayFromDate, timestampOf, weekdayBit } from '../src/engine/time.ts'
import type { RouteFile, TimetableIndex } from '../src/shared/format.ts'
import { distanceM, type LatLon } from '../src/shared/geo.ts'
import { MAX_SPEED_KMH, STOP_FAR_OFF_LINE_M } from '../src/shared/limits.ts'

const DATA_DIR = join(import.meta.dirname, '../public/data')
const STEP_S = 10

async function readJson<T>(path: string): Promise<T> {
  try {
    return JSON.parse(await readFile(join(DATA_DIR, path), 'utf8')) as T
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('No timetable data. Run "npm run data" first.')
    throw error
  }
}

const point = (position: BusPosition): LatLon => [position.lat, position.lon]
const percentile = (sorted: number[], share: number) => sorted[Math.ceil(share * sorted.length) - 1] ?? 0

async function main() {
  const index = await readJson<TimetableIndex>('index.json')
  const files = await Promise.all(index.routes.map((route) => readJson<RouteFile>(route.file)))
  const stopAt = new Map(index.stops.map(([id, , lat, lon]) => [id, [lat, lon] as LatLon]))

  const startedAt = performance.now()
  const trips = files.flatMap((file) => prepareRoute(index, file))
  const prepareMs = performance.now() - startedAt

  const problems: string[] = []
  const stopMissesM: number[] = []
  let positions = 0
  let topSpeed = 0
  let checkedTrips = 0

  // Trips with the same stops and times share a path, so count each path once.
  const legs = [...new Set(trips.map((trip) => trip.path))].flatMap((path) => path.legs)
  const straightLegs = legs.filter((leg) => !leg.onLine).length
  const noLineLegs = files
    .flatMap((file) => file.patterns)
    .reduce((sum, pattern) => sum + (pattern.shape < 0 ? pattern.stops.length - 1 : 0), 0)

  for (const trip of trips) {
    let day = dayFromDate(index.validFrom)
    while (day <= trip.lastDay && (trip.days & weekdayBit(day)) === 0) day++
    if (day > trip.lastDay) continue
    checkedTrips++
    const when = (seconds: number) => positionAt(trip, timestampOf(day, seconds))
    if (when(trip.start - 1)) problems.push(`${trip.id} is shown before it starts`)
    if (when(trip.end + 1)) problems.push(`${trip.id} is shown after it ends`)

    let previous: { position: BusPosition; seconds: number } | undefined
    const { arrive, stops } = trip.path
    const times = new Set([...arrive.map((time) => trip.start + time), trip.end])
    for (let s = trip.start; s < trip.end; s += STEP_S) times.add(s)
    for (const seconds of [...times].sort((a, b) => a - b)) {
      const position = when(seconds)
      if (!position || !Number.isFinite(position.lat + position.lon + position.bearing)) {
        problems.push(`${trip.id} has no position at ${seconds} s`)
        break
      }
      positions++
      if (previous) {
        const speed = (distanceM(point(previous.position), point(position)) / (seconds - previous.seconds)) * 3.6
        topSpeed = Math.max(topSpeed, speed)
        if (speed > MAX_SPEED_KMH + 1) problems.push(`${trip.id} moves at ${Math.round(speed)} km/h at ${seconds} s`)
      }
      previous = { position, seconds }
      const stop = arrive.indexOf(seconds - trip.start)
      if (stop >= 0) {
        const miss = distanceM(point(position), stopAt.get(stops[stop]!.id)!)
        stopMissesM.push(miss)
        if (miss > STOP_FAR_OFF_LINE_M) problems.push(`${trip.id} is ${Math.round(miss)} m from ${stops[stop]!.name}`)
      }
    }
  }
  stopMissesM.sort((a, b) => a - b)

  // The first Monday the timetable is valid: the feed was collected on a Monday.
  let monday = dayFromDate(index.validFrom)
  while (weekdayBit(monday) !== 1) monday++
  console.log('Buses shown on a Monday night to Tuesday morning:')
  console.log('Time   All  High  Medium  Low')
  let slowestMs = 0
  for (let hour = 5; hour <= 27; hour++) {
    const before = performance.now()
    const shown = positionsAt(trips, timestampOf(monday, hour * 3600))
    slowestMs = Math.max(slowestMs, performance.now() - before)
    const count = (level: string) => String(shown.filter((position) => position.confidence === level).length)
    const clock = `${String(hour % (DAY_S / 3600)).padStart(2, '0')}:00`
    console.log(`${clock}  ${String(shown.length).padStart(3)}  ${count('high').padStart(4)}  ${count('medium').padStart(6)}  ${count('low').padStart(3)}`)
  }

  console.log(`\nTrips followed: ${checkedTrips} of ${trips.length}, ${positions} positions checked`)
  console.log(`Legs drawn straight: ${straightLegs} of ${legs.length} (${noLineLegs} have no line, ${straightLegs - noLineLegs} have a line that is unusable there)`)
  console.log(`Distance from the stop when due there: median ${percentile(stopMissesM, 0.5).toFixed(0)} m, 95% within ${percentile(stopMissesM, 0.95).toFixed(0)} m, worst ${percentile(stopMissesM, 1).toFixed(0)} m`)
  console.log(`Top speed: ${topSpeed.toFixed(0)} km/h`)
  console.log(`Time on this computer: ${prepareMs.toFixed(0)} ms to prepare all routes, at most ${slowestMs.toFixed(1)} ms per update`)
  if (problems.length > 0) throw new Error(`${problems.length} problems, for example:\n${problems.slice(0, 20).join('\n')}`)
  console.log('No problems found.')
}

main().catch((error: unknown) => {
  console.error(`\nStopped: ${(error as Error).message}`)
  process.exitCode = 1
})
