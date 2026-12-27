import type { GeoBounds, GeoPoint } from './models/city.ts'

export const EARTH_RADIUS_METERS = 6_371_000
export const EARTH_CIRCUMFERENCE_METERS = 40_075_016.686
export const METERS_PER_DEGREE_LAT = 111_195

export type LocalPoint = { x: number; y: number }

export interface MercatorOrigin {
  readonly x: number
  readonly y: number
  /** Mercator units per metre at the projection anchor latitude. */
  readonly metres: number
  readonly metersPerUnit: number
}

/**
 * Flat local projection anchored to a specific city coordinate.
 * Uses Web Mercator scaling around the anchor so 3D tiles, MapLibre overlays, and
 * road graphs share a single distortion-free origin per city.
 */
export interface LocalProjection {
  readonly anchorLat: number
  readonly anchorLon: number
  readonly mercatorOrigin: MercatorOrigin
  toLocal(lat: number, lon: number): LocalPoint
  toGeo(x: number, y: number): GeoPoint
  /** Converts a world-space Mercator coordinate `(mx, my)` into local metres. */
  mercatorToLocal(mx: number, my: number): LocalPoint
  /** Converts local metres `(x, y)` into world-space Mercator coordinates. */
  localToMercator(x: number, y: number): LocalPoint
}

/** Equirectangular flat-metre projection parameterized by city anchor. */
export interface EquirectangularProjection {
  readonly anchorLat: number
  readonly anchorLon: number
  readonly metersPerDegLat: number
  readonly metersPerDegLon: number
  toLocal(lat: number, lon: number): LocalPoint
  toGeo(x: number, y: number): GeoPoint
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180
}

/** Converts WGS84 lat/lon to normalized Web Mercator `[0, 1]` world coordinates. */
export function toMercator(lat: number, lon: number): LocalPoint {
  const sin = Math.sin(toRadians(lat))
  return {
    x: lon / 360 + 0.5,
    y: 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI),
  }
}

/**
 * Creates a Web Mercator-aligned `LocalProjection` anchored at `(anchorLat, anchorLon)`.
 * Coordinates are returned in metres: `+x` east, `+y` north.
 */
export function createLocalProjection(anchorLat: number, anchorLon: number): LocalProjection {
  if (!Number.isFinite(anchorLat) || anchorLat <= -85 || anchorLat >= 85) {
    throw new RangeError(`Invalid projection anchor latitude: ${String(anchorLat)}`)
  }
  if (!Number.isFinite(anchorLon) || anchorLon < -180 || anchorLon > 180) {
    throw new RangeError(`Invalid projection anchor longitude: ${String(anchorLon)}`)
  }
  const anchor = toMercator(anchorLat, anchorLon)
  const metersPerUnit = EARTH_CIRCUMFERENCE_METERS * Math.cos(toRadians(anchorLat))
  const metres = 1 / metersPerUnit
  const mercatorOrigin: MercatorOrigin = {
    x: anchor.x,
    y: anchor.y,
    metres,
    metersPerUnit,
  }

  return {
    anchorLat,
    anchorLon,
    mercatorOrigin,
    toLocal(lat: number, lon: number): LocalPoint {
      const merc = toMercator(lat, lon)
      return {
        x: (merc.x - anchor.x) / metres,
        y: (anchor.y - merc.y) / metres,
      }
    },
    toGeo(x: number, y: number): GeoPoint {
      const mercatorY = anchor.y - y * metres
      return {
        lat: (Math.atan(Math.sinh(Math.PI * (1 - 2 * mercatorY))) * 180) / Math.PI,
        lon: (anchor.x + x * metres - 0.5) * 360,
      }
    },
    mercatorToLocal(mx: number, my: number): LocalPoint {
      return {
        x: (mx - anchor.x) / metres,
        y: (anchor.y - my) / metres,
      }
    },
    localToMercator(x: number, y: number): LocalPoint {
      return {
        x: anchor.x + x * metres,
        y: anchor.y - y * metres,
      }
    },
  }
}

/**
 * Creates a lightweight equirectangular projection anchored at `(anchorLat, anchorLon)`.
 * Useful for local bus road-path snapping without cross-city cosine distortion.
 */
export function createEquirectangularProjection(
  anchorLat: number,
  anchorLon: number,
): EquirectangularProjection {
  if (!Number.isFinite(anchorLat) || anchorLat <= -85 || anchorLat >= 85) {
    throw new RangeError(`Invalid projection anchor latitude: ${String(anchorLat)}`)
  }
  if (!Number.isFinite(anchorLon) || anchorLon < -180 || anchorLon > 180) {
    throw new RangeError(`Invalid projection anchor longitude: ${String(anchorLon)}`)
  }
  const metersPerDegLat = METERS_PER_DEGREE_LAT
  const metersPerDegLon = metersPerDegLat * Math.cos(toRadians(anchorLat))
  return {
    anchorLat,
    anchorLon,
    metersPerDegLat,
    metersPerDegLon,
    toLocal(lat: number, lon: number): LocalPoint {
      return {
        x: (lon - anchorLon) * metersPerDegLon,
        y: (lat - anchorLat) * metersPerDegLat,
      }
    },
    toGeo(x: number, y: number): GeoPoint {
      return {
        lat: anchorLat + y / metersPerDegLat,
        lon: anchorLon + x / metersPerDegLon,
      }
    },
  }
}

/** Great-circle Haversine distance between two WGS84 coordinates in metres. */
export function distanceMeters(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = toRadians(bLat - aLat)
  const dLon = toRadians(bLon - aLon)
  const q =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(aLat)) * Math.cos(toRadians(bLat)) * Math.sin(dLon / 2) ** 2
  return EARTH_RADIUS_METERS * 2 * Math.atan2(Math.sqrt(q), Math.sqrt(1 - q))
}

/** Great-circle initial compass bearing in degrees `[0, 360)` from point `a` to point `b`. */
export function bearingBetween(a: GeoPoint, b: GeoPoint): number {
  const lat1 = toRadians(a.lat)
  const lat2 = toRadians(b.lat)
  const dLon = toRadians(b.lon - a.lon)
  const y = Math.sin(dLon) * Math.cos(lat2)
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon)
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

/** Compass heading `[0, 360)` of a local vector `(dx east, dy north)`. */
export function headingOf(dx: number, dy: number): number {
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360
}

/** Unsigned smallest angular separation `[0, 180]` between two compass headings. */
export function headingDifference(a: number, b: number): number {
  return Math.abs(((((a - b) % 360) + 540) % 360) - 180)
}

/** Checks whether a WGS84 coordinate is finite and within valid latitude/longitude bounds. */
export function isValidGeoPoint(point: GeoPoint): boolean {
  return (
    Number.isFinite(point.lat) &&
    Number.isFinite(point.lon) &&
    point.lat >= -90 &&
    point.lat <= 90 &&
    point.lon >= -180 &&
    point.lon <= 180
  )
}

/** Checks whether a WGS84 coordinate lies within `bounds` (with optional degree margin). */
export function isPointInBounds(point: GeoPoint, bounds: GeoBounds, marginDeg = 0): boolean {
  if (!isValidGeoPoint(point)) return false
  return (
    point.lat >= bounds.south - marginDeg &&
    point.lat <= bounds.north + marginDeg &&
    point.lon >= bounds.west - marginDeg &&
    point.lon <= bounds.east + marginDeg
  )
}

/** Converts MapLibre `maxBounds` tuple `[[west, south], [east, north]]` into `GeoBounds`. */
export function maxBoundsToGeoBounds(
  maxBounds: readonly [readonly [number, number], readonly [number, number]],
): GeoBounds {
  return {
    west: maxBounds[0][0],
    south: maxBounds[0][1],
    east: maxBounds[1][0],
    north: maxBounds[1][1],
  }
}
