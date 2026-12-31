import type { TimetableIndex } from '../shared/format.ts'
import { distanceM, type LatLon } from '../shared/geo.ts'

/** The feed often has one stop record per route or side of the road. */
const SAME_STOP_M = 200

/** Stops with the same name within 200 m, shown as one stop. */
export interface Place {
  /** ID of the first stop record, used in links. */
  id: string
  name: string
  at: LatLon
  stopIds: Set<string>
  /** Indexes into `TimetableIndex.routes`. */
  routes: number[]
}

export function groupStops(index: TimetableIndex): Place[] {
  const routesAt = new Map<number, number[]>()
  for (const [i, route] of index.routes.entries())
    for (const stop of route.stops) routesAt.set(stop, [...(routesAt.get(stop) ?? []), i])

  const byName = new Map<string, { place: Place; points: LatLon[] }[]>()
  for (const [i, [id, name, lat, lon]] of index.stops.entries()) {
    const at: LatLon = [lat, lon]
    const sameName = byName.get(name) ?? []
    byName.set(name, sameName)
    const groups = sameName.filter((group) => group.points.some((point) => distanceM(point, at) <= SAME_STOP_M))
    const routes = routesAt.get(i) ?? []
    const [first, ...others] = groups
    if (!first) {
      sameName.push({ place: { id, name, at, stopIds: new Set([id]), routes }, points: [at] })
      continue
    }
    first.points.push(at)
    first.place.stopIds.add(id)
    first.place.routes = [...new Set([...first.place.routes, ...routes])]
    // This stop can be the link between two groups that were apart until now.
    for (const other of others) {
      first.points.push(...other.points)
      for (const stopId of other.place.stopIds) first.place.stopIds.add(stopId)
      first.place.routes = [...new Set([...first.place.routes, ...other.place.routes])]
      sameName.splice(sameName.indexOf(other), 1)
    }
  }
  return [...byName.values()].flat().map(({ place }) => place)
}

export function nearestPlaces(places: readonly Place[], from: LatLon, limit: number): { place: Place; metres: number }[] {
  return places
    .map((place) => ({ place, metres: distanceM(from, place.at) }))
    .sort((a, b) => a.metres - b.metres)
    .slice(0, limit)
}
