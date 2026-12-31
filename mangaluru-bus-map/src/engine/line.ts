import { bearingDeg, distanceM, projectToSegment, type LatLon } from '../shared/geo.ts'

/** A route line with the distance from its start to each point. */
export interface MeasuredLine {
  points: LatLon[]
  /** Metres from the start, one per point, always increasing. */
  along: number[]
}

/** Returns null when the line has no length. Repeated points are dropped. */
export function measureLine(line: readonly LatLon[]): MeasuredLine | null {
  const points: LatLon[] = []
  const along: number[] = []
  for (const point of line) {
    const step = points.length === 0 ? 0 : distanceM(points.at(-1)!, point)
    if (points.length > 0 && step === 0) continue
    along.push((along.at(-1) ?? 0) + step)
    points.push(point)
  }
  return points.length < 2 ? null : { points, along }
}

export interface Projection {
  /** Metres from the start of the line. */
  along: number
  /** Metres from the stop to the line at that place. */
  offsetM: number
}

export interface OrderedProjection extends Projection {
  /** Metres from the stop to the line at its nearest place, ignoring the order. */
  nearestM: number
}

/** Avoiding one impossibly fast leg is worth placing a stop up to this far from its best place. */
const FAST_LEG_COST = 100 ** 2

/**
 * Places stops on the line so that they never go backwards, with the smallest
 * total squared distance from stop to line. Choosing for all stops together is
 * what makes loops and roads used twice work: the nearest place alone may
 * belong to the other time the bus passes.
 *
 * `reachM[i]` is how far the bus can get from stop i to stop i + 1 in the
 * scheduled time. It decides between two passes of the same road.
 */
export function projectInOrder(stops: readonly LatLon[], line: MeasuredLine, reachM: readonly number[]): OrderedProjection[] {
  // For each stop: its place on every segment and at the very end, and the best place of the stop before.
  // The end is what makes an answer always exist, even for a line that runs the wrong way.
  const count = line.points.length
  const places: Projection[][] = []
  const cameFrom: number[][] = []
  let costs: number[] = []

  for (const [i, stop] of stops.entries()) {
    const previous = places[i - 1]
    const reach = reachM[i - 1] ?? Infinity
    const row: Projection[] = []
    const from: number[] = []
    const nextCosts: number[] = []
    let k = 0
    let cheapest = -1
    // Places of the stop before that are within reach, cheapest first.
    const near: number[] = []
    for (let j = 0; j < count; j++) {
      const end = Math.min(j + 1, count - 1)
      const { t, offsetM } = projectToSegment(stop, line.points[j]!, line.points[end]!)
      const along = line.along[j]! + t * (line.along[end]! - line.along[j]!)
      row.push({ along, offsetM })
      let chosen = -1
      let before = previous ? Infinity : 0
      if (previous) {
        for (; k < count && previous[k]!.along <= along; k++) {
          if (cheapest < 0 || costs[k]! < costs[cheapest]!) cheapest = k
          while (near.length > 0 && costs[near.at(-1)!]! > costs[k]!) near.pop()
          near.push(k)
        }
        while (near.length > 0 && previous[near[0]!]!.along < along - reach) near.shift()
        if (cheapest >= 0) {
          chosen = cheapest
          before = costs[cheapest]! + FAST_LEG_COST
        }
        if (near.length > 0 && costs[near[0]!]! <= before) {
          chosen = near[0]!
          before = costs[chosen]!
        }
      }
      from.push(chosen)
      nextCosts.push(before + offsetM ** 2)
    }
    places.push(row)
    cameFrom.push(from)
    costs = nextCosts
  }

  const lowest = (values: number[]) => values.reduce((a, b) => Math.min(a, b), Infinity)
  let j = costs.indexOf(lowest(costs))
  const result: OrderedProjection[] = []
  for (let i = stops.length - 1; i >= 0; i--) {
    result.unshift({ ...places[i]![j]!, nearestM: lowest(places[i]!.map((place) => place.offsetM)) })
    j = cameFrom[i]![j]!
  }
  return result
}

/** The point at a distance along the line, and the direction of travel there. */
export function pointAt(line: MeasuredLine, along: number): { at: LatLon; bearing: number } {
  // Binary search for the segment that starts at or before `along`.
  let low = 0
  let high = line.points.length - 2
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (line.along[middle]! <= along) low = middle
    else high = middle - 1
  }
  const a = line.points[low]!
  const b = line.points[low + 1]!
  const t = (along - line.along[low]!) / (line.along[low + 1]! - line.along[low]!)
  return { at: between(a, b, Math.max(0, Math.min(1, t))), bearing: bearingDeg(a, b) }
}

/** The part of the line between two distances. */
export function sliceLine(line: MeasuredLine, start: number, end: number): LatLon[] {
  const inside = line.points.filter((_, i) => line.along[i]! > start && line.along[i]! < end)
  return [pointAt(line, start).at, ...inside, pointAt(line, end).at]
}

export function between(a: LatLon, b: LatLon, t: number): LatLon {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}
