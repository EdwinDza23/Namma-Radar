import { bearingDeg, distanceM, projectToSegment, type LatLon } from './geo.ts'

/** A polyline annotated with cumulative distance from its start (metres). */
export interface MeasuredLine {
  points: LatLon[]
  along: number[]
}

/** Returns null when the line has no length. Consecutive duplicate points are dropped. */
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
  along: number
  offsetM: number
}

export interface OrderedProjection extends Projection {
  nearestM: number
}

const FAST_LEG_COST = 100 ** 2

/**
 * Projects ordered stops monotonically onto `line`, minimizing total squared offset
 * while penalizing legs that exceed `reachM[i]`.
 */
export function projectInOrder(
  stops: readonly LatLon[],
  line: MeasuredLine,
  reachM: readonly number[],
): OrderedProjection[] {
  const count = line.points.length
  const places: Projection[][] = []
  const cameFrom: number[][] = []
  let costs: number[] = []

  for (let i = 0; i < stops.length; i++) {
    const stop = stops[i]!
    const previous = places[i - 1]
    const reach = reachM[i - 1] ?? Infinity
    const row: Projection[] = []
    const from: number[] = []
    const nextCosts: number[] = []
    let k = 0
    let cheapest = -1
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

  let lowestCost = Infinity
  let j = 0
  for (let idx = 0; idx < costs.length; idx++) {
    if (costs[idx]! < lowestCost) {
      lowestCost = costs[idx]!
      j = idx
    }
  }
  const result: OrderedProjection[] = []
  for (let i = stops.length - 1; i >= 0; i--) {
    let nearestM = Infinity
    for (const place of places[i]!) if (place.offsetM < nearestM) nearestM = place.offsetM
    result.unshift({ ...places[i]![j]!, nearestM })
    j = cameFrom[i]![j]!
  }
  return result
}

/** Point and compass bearing at `along` metres along `line`. */
export function pointAt(line: MeasuredLine, along: number): { at: LatLon; bearing: number } {
  let low = 0
  let high = line.points.length - 2
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (line.along[middle]! <= along) low = middle
    else high = middle - 1
  }
  const a = line.points[low]!
  const b = line.points[low + 1]!
  const denom = line.along[low + 1]! - line.along[low]!
  const t = denom > 0 ? (along - line.along[low]!) / denom : 0
  return { at: between(a, b, Math.max(0, Math.min(1, t))), bearing: bearingDeg(a, b) }
}

/** Sub-polyline between `start` and `end` metres along `line`. */
export function sliceLine(line: MeasuredLine, start: number, end: number): LatLon[] {
  const inside = line.points.filter((_, i) => line.along[i]! > start && line.along[i]! < end)
  return [pointAt(line, start).at, ...inside, pointAt(line, end).at]
}

export function between(a: LatLon, b: LatLon, t: number): LatLon {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}
