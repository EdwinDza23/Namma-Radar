export type LatLon = readonly [lat: number, lon: number]

const EARTH_RADIUS_M = 6_371_000
const RAD = Math.PI / 180

export function distanceM(a: LatLon, b: LatLon): number {
  const dLat = (b[0] - a[0]) * RAD
  const dLon = (b[1] - a[1]) * RAD
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Compass bearing from `a` to `b` in degrees (0 = north, 90 = east). */
export function bearingDeg(a: LatLon, b: LatLon): number {
  const dLon = (b[1] - a[1]) * RAD
  const y = Math.sin(dLon) * Math.cos(b[0] * RAD)
  const x =
    Math.cos(a[0] * RAD) * Math.sin(b[0] * RAD) -
    Math.sin(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.cos(dLon)
  return (Math.atan2(y, x) / RAD + 360) % 360
}

/** Nearest point on segment `a–b`: `t` is clamped to [0, 1]. */
export function projectToSegment(
  point: LatLon,
  a: LatLon,
  b: LatLon,
): { t: number; offsetM: number } {
  const kx = EARTH_RADIUS_M * RAD * Math.cos(point[0] * RAD)
  const ky = EARTH_RADIUS_M * RAD
  const ax = (a[1] - point[1]) * kx
  const ay = (a[0] - point[0]) * ky
  const dx = (b[1] - point[1]) * kx - ax
  const dy = (b[0] - point[0]) * ky - ay
  const lengthSquared = dx * dx + dy * dy
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSquared))
  return { t, offsetM: Math.hypot(ax + t * dx, ay + t * dy) }
}

/** Shortest distance in metres from `point` to a polyline. */
export function distanceToLineM(point: LatLon, line: readonly LatLon[]): number {
  if (line.length === 1) return distanceM(point, line[0]!)
  let best = Infinity
  for (let i = 1; i < line.length; i++) {
    best = Math.min(best, projectToSegment(point, line[i - 1]!, line[i]!).offsetM)
  }
  return best
}
