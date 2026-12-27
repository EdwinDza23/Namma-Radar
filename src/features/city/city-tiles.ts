import { getDatasetPath } from '../../cities/config-service.ts'
import { getDefaultCity } from '../../cities/index.ts'
import type { City, CityId } from '../../core/models/index.ts'

/** Tiles written by scripts/build_city_tiles.py. */
export const CITY_TILE_ZOOM = 16
export const CITY_TILE_UNITS = 16384
const HEADER_BYTES = 24
/** How many tiles stay decoded; both rides together never look at more. */
const MAX_TILES = 90

/** Road classes by number, the busiest first, as in the script. */
export const ROAD_CLASSES = [
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'unclassified',
  'residential',
  'living_street',
] as const

export const ROAD_ONE_WAY = 1
export const ROAD_BRIDGE = 2
export const ROAD_TUNNEL = 4
export const ROAD_SLIP = 8

export type CityTile = {
  /** Outline corners of all buildings in turn: x east, y south, in 1/16384 of a tile. */
  vertices: Int16Array
  trees: Int16Array
  vertexCounts: Uint8Array
  /** Half metres. */
  heights: Uint8Array
  kinds: Uint8Array
  /** Fifths of a metre. */
  treeHeights: Uint8Array
  /** Points of all roads in turn. They may lie outside the tile; roads that meet share an end. */
  roadPoints: Int16Array
  roadPointCounts: Uint8Array
  roadClasses: Uint8Array
  roadFlags: Uint8Array
  /** Quarter metres; 0 where nobody mapped the width. */
  roadWidths: Uint8Array
}

export function decodeCityTile(buffer: ArrayBuffer): CityTile {
  if (buffer.byteLength < HEADER_BYTES) throw new Error('City tile is too short')
  const [version, ...counts] = new Uint32Array(buffer, 0, 6)
  const [buildings, vertices, trees, roads, roadPoints] = counts as [
    number,
    number,
    number,
    number,
    number,
  ]
  const expected =
    HEADER_BYTES + (vertices + trees + roadPoints) * 4 + buildings * 3 + trees + roads * 4
  if (version !== 2 || buffer.byteLength !== expected) throw new Error('Unknown city tile format')
  let offset = HEADER_BYTES
  const points = (count: number) => {
    const view = new Int16Array(buffer, offset, count * 2)
    offset += count * 4
    return view
  }
  const bytes = (count: number) => {
    const view = new Uint8Array(buffer, offset, count)
    offset += count
    return view
  }
  return {
    vertices: points(vertices),
    trees: points(trees),
    roadPoints: points(roadPoints),
    vertexCounts: bytes(buildings),
    heights: bytes(buildings),
    kinds: bytes(buildings),
    treeHeights: bytes(trees),
    roadPointCounts: bytes(roads),
    roadClasses: bytes(roads),
    roadFlags: bytes(roads),
    roadWidths: bytes(roads),
  }
}

/** Draws a tile from another source where the city data has none; undefined means "ask again". */
export type TileFallback = (x: number, y: number) => CityTile | undefined

export type CityTileSourceOptions = {
  cityId?: CityId
  baseUrl?: string
  available?: boolean
  signal?: AbortSignal
}

export type CityTileSource = {
  /** False until it is known which tiles exist. */
  isReady: () => boolean
  /** The tile, or undefined while it loads. The first request starts the download. */
  get: (x: number, y: number) => CityTile | undefined
  /** Set while a ride is shown, whose map can stand in for missing tiles. */
  setFallback: (fallback: TileFallback | undefined) => void
  /** Called whenever something new has arrived; returns the way to stop it. */
  subscribe: (listener: () => void) => () => void
  /** Aborts pending fetches and clears decoded tiles for this source. */
  clear: () => void
}

export function createCityTileSource(
  load: typeof fetch,
  options?: CityTileSourceOptions,
): CityTileSource {
  const baseUrl =
    options?.baseUrl ??
    (options?.available !== false && !options?.cityId
      ? getDatasetPath(getDefaultCity(), 'city3DTilesBase')
      : undefined)
  const enabled = options?.available !== false && Boolean(baseUrl)
  const tiles = new Map<string, CityTile | 'loading' | 'missing'>()
  const drawn = new Map<string, CityTile>()
  const listeners = new Set<() => void>()
  const controllers = new Set<AbortController>()
  let index: Set<string> | undefined = enabled ? undefined : new Set()
  let indexRequested = !enabled
  let loading = 0
  let fallback: TileFallback | undefined
  let clearedEpoch = 0
  const announce = () => listeners.forEach((listener) => listener())

  const makeSignal = (): { controller: AbortController; signal: AbortSignal } => {
    const controller = new AbortController()
    controllers.add(controller)
    const external = options?.signal
    if (external) {
      if (external.aborted) controller.abort()
      else external.addEventListener('abort', () => controller.abort(), { once: true })
    }
    return { controller, signal: controller.signal }
  }

  const requestIndex = () => {
    if (indexRequested || !baseUrl) return
    indexRequested = true
    const epoch = clearedEpoch
    const { controller, signal } = makeSignal()
    load(`${baseUrl}/index.json`, { signal })
      .then((response) => {
        if (!response.ok) throw new Error(`City index failed: ${response.status}`)
        return response.json() as Promise<{ tiles: string[] }>
      })
      .then(
        ({ tiles: keys }) => {
          if (epoch === clearedEpoch) index = new Set(keys)
        },
        (error: unknown) => {
          if (error instanceof DOMException && error.name === 'AbortError') return
          if (epoch !== clearedEpoch) return
          console.warn('The 3D city data could not be loaded:', error)
          index = new Set()
        },
      )
      .finally(() => {
        controllers.delete(controller)
        if (epoch === clearedEpoch) announce()
      })
  }

  const request = (key: string) => {
    if (!baseUrl) return
    tiles.set(key, 'loading')
    loading++
    const epoch = clearedEpoch
    const { controller, signal } = makeSignal()
    load(`${baseUrl}/${key}.bin`, { signal })
      .then((response) => {
        if (!response.ok) throw new Error(`City tile ${key} failed: ${response.status}`)
        return response.arrayBuffer()
      })
      .then(
        (buffer) => {
          if (epoch === clearedEpoch) tiles.set(key, decodeCityTile(buffer))
        },
        (error: unknown) => {
          if (error instanceof DOMException && error.name === 'AbortError') return
          if (epoch !== clearedEpoch) return
          console.warn(error)
          tiles.set(key, 'missing')
        },
      )
      .catch((error: unknown) => {
        if (epoch !== clearedEpoch) return
        console.warn(`City tile ${key} is damaged:`, error)
        tiles.set(key, 'missing')
      })
      .finally(() => {
        controllers.delete(controller)
        loading = Math.max(0, loading - 1)
        if (epoch === clearedEpoch) announce()
      })
  }

  const standIn = (key: string, x: number, y: number) => {
    let tile = drawn.get(key)
    if (!tile && fallback) {
      tile = fallback(x, y)
      if (tile) drawn.set(key, tile)
      if (drawn.size > MAX_TILES) drawn.delete(drawn.keys().next().value!)
    }
    return tile
  }

  return {
    isReady: () => index !== undefined,
    get(x, y) {
      requestIndex()
      if (!index) return undefined
      const key = `${x}-${y}`
      if (!index.has(key)) return standIn(key, x, y)
      const tile = tiles.get(key)
      if (tile === 'missing') return standIn(key, x, y)
      if (tile === 'loading') return undefined
      if (tile) {
        // Move to the end, so that the first entry is always the least recently used
        tiles.delete(key)
        tiles.set(key, tile)
        return tile
      }
      if (loading < 4) request(key)
      if (tiles.size > MAX_TILES) {
        const oldest = tiles.keys().next().value!
        if (tiles.get(oldest) !== 'loading') tiles.delete(oldest)
      }
      return undefined
    },
    setFallback(next) {
      fallback = next
      // Another map may know more, or be drawn in another place
      drawn.clear()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    clear() {
      clearedEpoch++
      for (const controller of controllers) controller.abort()
      controllers.clear()
      tiles.clear()
      drawn.clear()
      loading = 0
      index = enabled ? undefined : new Set()
      indexRequested = !enabled
    },
  }
}

const sharedByCity = new Map<CityId, CityTileSource>()

function isCityObject(value: unknown): value is City {
  return Boolean(value && typeof value === 'object' && 'id' in value && 'datasets' in value)
}

/** City-partitioned decoded tile source for rides and camera clearance. */
export function sharedCityTiles(cityOrOptions?: City | CityTileSourceOptions): CityTileSource {
  const options: CityTileSourceOptions = isCityObject(cityOrOptions)
    ? {
        cityId: cityOrOptions.id,
        baseUrl: getDatasetPath(cityOrOptions, 'city3DTilesBase'),
        available:
          cityOrOptions.features.has3DCityTiles &&
          cityOrOptions.availability.city3DTiles === 'ready',
      }
    : (cityOrOptions ??
      (() => {
        const defaultCity = getDefaultCity()
        return {
          cityId: defaultCity.id,
          baseUrl: getDatasetPath(defaultCity, 'city3DTilesBase'),
          available:
            defaultCity.features.has3DCityTiles && defaultCity.availability.city3DTiles === 'ready',
        }
      })())

  const cacheKey = options.cityId ?? options.baseUrl ?? 'unavailable'
  let source = sharedByCity.get(cacheKey)
  if (!source) {
    source = createCityTileSource((...request) => fetch(...request), options)
    sharedByCity.set(cacheKey, source)
  }
  return source
}

/** Clears cached 3D city tiles for one city or all cities. */
export function clearCityTilesCache(cityId?: CityId): void {
  if (cityId) {
    sharedByCity.get(cityId)?.clear()
    sharedByCity.delete(cityId)
    return
  }
  for (const source of sharedByCity.values()) source.clear()
  sharedByCity.clear()
}
