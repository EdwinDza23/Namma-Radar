import type { CityId } from '../core/models/city.ts'

export interface CityCacheStats {
  cityCount: number
  totalEntries: number
  entriesByCity: Record<CityId, number>
}

/**
 * Manages runtime caches strictly partitioned by `cityId`.
 * Ensures switching cities cannot leak cached routes, stops, shapes, tiles, or live responses
 * from a previous city into the newly active city.
 */
export class CityCacheManager {
  private readonly caches = new Map<CityId, Map<string, unknown>>()
  private readonly inFlight = new Map<CityId, Map<string, Promise<unknown>>>()

  private ensureCityMap<V>(store: Map<CityId, Map<string, V>>, cityId: CityId): Map<string, V> {
    let map = store.get(cityId)
    if (!map) {
      map = new Map<string, V>()
      store.set(cityId, map)
    }
    return map
  }

  has(cityId: CityId, key: string): boolean {
    return this.caches.get(cityId)?.has(key) ?? false
  }

  get<T>(cityId: CityId, key: string): T | undefined {
    return this.caches.get(cityId)?.get(key) as T | undefined
  }

  set<T>(cityId: CityId, key: string, value: T): void {
    this.ensureCityMap(this.caches, cityId).set(key, value)
  }

  delete(cityId: CityId, key: string): boolean {
    this.inFlight.get(cityId)?.delete(key)
    return this.caches.get(cityId)?.delete(key) ?? false
  }

  /**
   * Returns a cached value or deduplicates an in-flight loader scoped strictly to `cityId`.
   * Guards against writing stale results if `clearCity(cityId)` or `clearAll()` ran mid-flight.
   */
  async getOrLoad<T>(cityId: CityId, key: string, loader: () => Promise<T>): Promise<T> {
    const cityCache = this.caches.get(cityId)
    if (cityCache?.has(key)) return cityCache.get(key) as T

    const cityPending = this.ensureCityMap(this.inFlight, cityId)
    const existing = cityPending.get(key)
    if (existing) return existing as Promise<T>

    let token: Promise<T>
    try {
      token = Promise.resolve(loader())
    } catch (error) {
      token = Promise.reject(error)
    }
    cityPending.set(key, token)
    try {
      const value = await token
      // Only populate cache if this exact in-flight token wasn't invalidated by clearCity/clearAll.
      if (this.inFlight.get(cityId)?.get(key) === token) {
        this.ensureCityMap(this.caches, cityId).set(key, value)
      }
      return value
    } finally {
      if (this.inFlight.get(cityId)?.get(key) === token) {
        this.inFlight.get(cityId)?.delete(key)
        if (this.inFlight.get(cityId)?.size === 0) this.inFlight.delete(cityId)
      }
    }
  }

  /** Clears all cached values and invalidates in-flight entries for one city. */
  clearCity(cityId: CityId): void {
    this.caches.delete(cityId)
    this.inFlight.delete(cityId)
  }

  /** Clears all cached values across every city. */
  clearAll(): void {
    this.caches.clear()
    this.inFlight.clear()
  }

  getStats(): CityCacheStats {
    const entriesByCity: Record<CityId, number> = {}
    let totalEntries = 0
    for (const [cityId, map] of this.caches.entries()) {
      entriesByCity[cityId] = map.size
      totalEntries += map.size
    }
    return {
      cityCount: this.caches.size,
      totalEntries,
      entriesByCity,
    }
  }
}

export const cityCacheManager = new CityCacheManager()
