/** Fastest average between two stops worth believing; faster ones come from times in whole minutes. */
const MAX_LEG_MPS = 14
/** Slowest average between two stops; a slower leg is time to spare, spread over its neighbours. */
const MIN_LEG_MPS = 1.5

/**
 * How far along its road a bus is at each second of its run, from the first stop to the last. The
 * curve passes the stops on time, never goes back and never jumps in speed.
 */
export type BusRun = {
  seconds: number[]
  along: number[]
  /** Speed at each stop in m/s. */
  speed: number[]
}

function meanSpeed(seconds: readonly number[], along: readonly number[]): number {
  const time = seconds.at(-1)! - seconds[0]!
  return time > 0 ? (along.at(-1)! - along[0]!) / time : 0
}

/** Fits a smooth run through the times at which a bus passes places along a road of `length`. */
export function buildBusRun(
  times: readonly number[],
  places: readonly number[],
  length: number,
): BusRun | undefined {
  const last = Math.min(times.length, places.length) - 1
  if (last < 1) return undefined
  const legSpeed = (from: number, to: number) =>
    (places[to]! - places[from]!) / (times[to]! - times[from]!)
  const believable = (from: number, to: number) => {
    if (times[to]! <= times[from]!) return false
    const speed = legSpeed(from, to)
    return speed >= MIN_LEG_MPS && speed <= MAX_LEG_MPS
  }
  const kept = [0]
  for (let i = 1; i < last; i++) if (believable(kept.at(-1)!, i)) kept.push(i)
  // The last stop always counts, so the stops before it that do not fit give way
  while (kept.length > 1 && !believable(kept.at(-1)!, last)) kept.pop()
  if (!believable(kept.at(-1)!, last)) return undefined
  kept.push(last)

  const seconds = kept.map((i) => times[i]!)
  const along = kept.map((i) => places[i]!)
  // Shapes often start before the first stop and end after the last one
  const mean = meanSpeed(seconds, along)
  if (along[0]! > 1) {
    seconds.unshift(seconds[0]! - along[0]! / mean)
    along.unshift(0)
  }
  if (length - along.at(-1)! > 1) {
    seconds.push(seconds.at(-1)! + (length - along.at(-1)!) / mean)
    along.push(length)
  }

  // Monotone cubic (Fritsch–Butland): the harmonic mean keeps every leg from overshooting
  const legs = seconds.slice(1).map((to, i) => (along[i + 1]! - along[i]!) / (to - seconds[i]!))
  const speed = seconds.map((_, i) => {
    const before = legs[i - 1] ?? legs[i]!
    const after = legs[i] ?? before
    return (2 * before * after) / (before + after)
  })
  return { seconds, along, speed }
}

/** A run at one pace, for a bus whose timetable is unknown. */
export function steadyBusRun(length: number, speedMps: number): BusRun {
  return { seconds: [0, length / speedMps], along: [0, length], speed: [speedMps, speedMps] }
}

/** Index of the leg that contains `value`: the first one, where a bus stands still at it. */
function legOf(values: readonly number[], value: number): number {
  let low = 0
  let high = values.length - 2
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (values[middle]! < value) low = middle
    else high = middle - 1
  }
  return low
}

export function placeInRun(run: BusRun, second: number): { along: number; speed: number } {
  const { seconds, along, speed } = run
  if (second <= seconds[0]!)
    return { along: along[0]!, speed: second < seconds[0]! ? 0 : speed[0]! }
  if (second >= seconds.at(-1)!) return { along: along.at(-1)!, speed: 0 }
  const i = legOf(seconds, second)
  const span = seconds[i + 1]! - seconds[i]!
  const h = (second - seconds[i]!) / span
  const h2 = h * h
  const h3 = h2 * h
  const gone = along[i + 1]! - along[i]!
  return {
    along:
      along[i]! +
      gone * (3 * h2 - 2 * h3) +
      span * (speed[i]! * (h3 - 2 * h2 + h) + speed[i + 1]! * (h3 - h2)),
    speed: Math.max(
      0,
      (gone * (6 * h - 6 * h2)) / span +
        speed[i]! * (3 * h2 - 4 * h + 1) +
        speed[i + 1]! * (3 * h2 - 2 * h),
    ),
  }
}

/** The second of the run at which the bus reaches this place. */
export function secondInRun(run: BusRun, place: number): number {
  const { seconds, along } = run
  if (place <= along[0]!) return seconds[0]!
  if (place >= along.at(-1)!) return seconds.at(-1)!
  const i = legOf(along, place)
  let low = seconds[i]!
  let high = seconds[i + 1]!
  while (high - low > 0.002) {
    const middle = (low + high) / 2
    if (placeInRun(run, middle).along < place) low = middle
    else high = middle
  }
  return (low + high) / 2
}

/** The same run, but the bus stands for `waitSec` once it has reached this second. */
export function waitInRun(run: BusRun, second: number, waitSec: number): BusRun {
  const here = placeInRun(run, second).along
  const waiting: BusRun = { seconds: [], along: [], speed: [] }
  const push = (at: number, along: number, speed: number) => {
    waiting.seconds.push(at)
    waiting.along.push(along)
    waiting.speed.push(speed)
  }
  run.seconds.forEach((at, i) => {
    if (at < second - 1) push(at, run.along[i]!, run.speed[i]!)
  })
  push(second, here, 0)
  push(second + waitSec, here, 0)
  run.seconds.forEach((at, i) => {
    if (at > second + 1) push(at + waitSec, run.along[i]!, run.speed[i]!)
  })
  return waiting
}
