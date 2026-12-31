import { prepareRoute, type PreparedTrip } from '../engine/positions.ts'
import type { RouteFile, RouteSummary, TimetableIndex } from '../shared/format.ts'
import { groupStops, type Place } from './places.ts'
import { searchable, type Searchable } from './search.ts'

const DATA_URL = `${import.meta.env.BASE_URL}data/`
const PARALLEL_LOADS = 6

export interface LoadedRoute {
  file: RouteFile
  trips: PreparedTrip[]
}

export async function fetchJson<T extends { schema: number }>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(DATA_URL + path, options)
  if (!response.ok) throw new Error(`${path}: the server answered ${response.status}`)
  const data = (await response.json()) as T
  if (data.schema !== 1) throw new Error(`${path} was made by another version of this app`)
  return data
}

/** The index, plus route files that are fetched once, when first needed. */
export class Timetable {
  readonly index: TimetableIndex
  readonly routes: Map<string, RouteSummary>
  readonly places: Place[]
  readonly routeSearch: Searchable<RouteSummary>[]
  readonly placeSearch: Searchable<Place>[]
  /** Every route file that has arrived. */
  readonly loaded = new Map<string, LoadedRoute>()
  private readonly loading = new Map<string, Promise<LoadedRoute>>()
  private readonly placeOfStop = new Map<string, Place>()

  constructor(index: TimetableIndex) {
    this.index = index
    this.routes = new Map(index.routes.map((route) => [route.id, route]))
    this.places = groupStops(index)
    for (const place of this.places) for (const id of place.stopIds) this.placeOfStop.set(id, place)
    this.routeSearch = index.routes.map((route) => searchable(route, route.shortName, route.longName))
    this.placeSearch = this.places
      .toSorted((a, b) => b.routes.length - a.routes.length || a.name.localeCompare(b.name))
      .map((place) => searchable(place, place.name))
  }

  static async load(): Promise<Timetable> {
    return new Timetable(await fetchJson<TimetableIndex>('index.json'))
  }

  /** Any stop ID in the place works. */
  place(stopId: string): Place | undefined {
    return this.placeOfStop.get(stopId)
  }

  route(id: string): Promise<LoadedRoute> {
    const done = this.loaded.get(id)
    if (done) return Promise.resolve(done)
    const started = this.loading.get(id)
    if (started) return started
    const load = fetchJson<RouteFile>(this.routes.get(id)!.file)
      .then((file) => {
        const route = { file, trips: prepareRoute(this.index, file) }
        this.loaded.set(id, route)
        return route
      })
      // Forget a failure too, so that trying again fetches again.
      .finally(() => this.loading.delete(id))
    this.loading.set(id, load)
    return load
  }

  /** Fetches the remaining routes a few at a time. Returns how many failed. */
  async loadRest(): Promise<number> {
    const waiting = this.index.routes.map((route) => route.id).filter((id) => !this.loaded.has(id))
    let failed = 0
    const worker = async () => {
      for (let id = waiting.shift(); id !== undefined; id = waiting.shift())
        await this.route(id).catch(() => failed++)
    }
    await Promise.all(Array.from({ length: PARALLEL_LOADS }, worker))
    return failed
  }
}
