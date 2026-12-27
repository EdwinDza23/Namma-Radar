import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  bearingBetween,
  createEquirectangularProjection,
  createLocalProjection,
  distanceMeters,
  headingDifference,
  headingOf,
  isPointInBounds,
  isValidGeoPoint,
} from '../../src/core/geo.ts'
import { getCityBounds, getCityProjection } from '../../src/cities/config-service.ts'
import { getCity } from '../../src/cities/index.ts'
import { buildRoadPath, toLatLon, toMapPoint } from '../../src/features/bmtc/bus-road-path.ts'
import { CITY_ANCHOR, fromCityPoint, toCityPoint } from '../../src/features/city/city-roads.ts'
import { formatCityTime, getCityLightingMode } from '../../src/core/time.ts'
import { buildCityWeatherUrl } from '../../src/core/weather.ts'

describe('Dynamic geographic projection and shared geo utilities', () => {
  it('preserves bit-identical Bengaluru anchors for city-roads and bus-road-path', () => {
    const blr = getCity('bengaluru')!
    const proj = getCityProjection(blr)
    assert.equal(proj.mercatorOrigin.x, CITY_ANCHOR.x)
    assert.equal(proj.mercatorOrigin.y, CITY_ANCHOR.y)
    assert.equal(proj.mercatorOrigin.metres, CITY_ANCHOR.metres)

    const sample = { lat: 12.9352, lon: 77.6245 } // Koramangala
    const fromCore = proj.toLocal(sample.lat, sample.lon)
    const fromCityRoads = toCityPoint(sample.lat, sample.lon)
    assert.equal(fromCore.x, fromCityRoads.x)
    assert.equal(fromCore.y, fromCityRoads.y)

    const roundTrip = fromCityPoint(fromCore.x, fromCore.y, proj)
    assert.ok(distanceMeters(sample.lat, sample.lon, roundTrip.lat, roundTrip.lon) < 0.001)

    const eqProj = createEquirectangularProjection(12.9716, 77.5946)
    assert.deepEqual(eqProj.toLocal(sample.lat, sample.lon), toMapPoint(sample.lat, sample.lon))
    const eqBack = toLatLon(eqProj.toLocal(sample.lat, sample.lon).x, eqProj.toLocal(sample.lat, sample.lon).y)
    assert.ok(distanceMeters(sample.lat, sample.lon, eqBack.lat, eqBack.lon) < 0.001)
  })

  it('projects multiple Indian cities accurately around their own anchors', () => {
    const cities = [
      { name: 'Bengaluru', lat: 12.9716, lon: 77.5946 },
      { name: 'Mangaluru', lat: 12.9141, lon: 74.856 },
      { name: 'Mysuru', lat: 12.2958, lon: 76.6394 },
      { name: 'Delhi', lat: 28.6139, lon: 77.209 },
    ]
    for (const city of cities) {
      const proj = createLocalProjection(city.lat, city.lon)
      const origin = proj.toLocal(city.lat, city.lon)
      assert.ok(Math.abs(origin.x) < 1e-6)
      assert.ok(Math.abs(origin.y) < 1e-6)

      const offset = { lat: city.lat + 0.05, lon: city.lon + 0.05 }
      const local = proj.toLocal(offset.lat, offset.lon)
      const back = proj.toGeo(local.x, local.y)
      assert.ok(distanceMeters(offset.lat, offset.lon, back.lat, back.lon) < 0.01)

      const localDist = Math.hypot(local.x, local.y)
      const geoDist = distanceMeters(city.lat, city.lon, offset.lat, offset.lon)
      assert.ok(Math.abs(localDist - geoDist) / geoDist < 0.005, `${city.name} projection drift`)
    }
  })

  it('keeps Mangaluru road-path coordinates centered near (0, 0) instead of ~300 km from Bengaluru', () => {
    const mngProj = createEquirectangularProjection(12.9141, 74.856)
    const path = buildRoadPath(
      [
        [74.8425, 12.8698], // State Bank
        [74.856, 12.9141], // Kadri / central anchor
      ],
      mngProj,
    )
    assert.ok(Math.abs(path.xs.at(-1)!) < 1)
    assert.ok(Math.abs(path.ys.at(-1)!) < 1)
    assert.ok(path.length > 4_000 && path.length < 6_000)
  })

  it('computes distance, bearing, headings, bounds, timezone, and weather URLs accurately', () => {
    const dist = distanceMeters(12.9716, 77.5946, 12.9141, 74.856)
    assert.ok(dist > 290_000 && dist < 305_000)

    const bearing = bearingBetween({ lat: 12.9716, lon: 77.5946 }, { lat: 12.9716, lon: 77.6946 })
    assert.ok(Math.abs(bearing - 90) < 0.2)

    assert.equal(headingOf(0, 1), 0)
    assert.equal(headingOf(1, 0), 90)
    assert.equal(headingDifference(350, 10), 20)

    assert.equal(isValidGeoPoint({ lat: 12.9, lon: 77.6 }), true)
    assert.equal(isValidGeoPoint({ lat: 95, lon: 77.6 }), false)
    assert.equal(isValidGeoPoint({ lat: Number.NaN, lon: 77.6 }), false)

    const mngBounds = getCityBounds(getCity('mangaluru')!)!
    assert.equal(isPointInBounds({ lat: 12.9141, lon: 74.856 }, mngBounds), true)
    assert.equal(isPointInBounds({ lat: 12.9716, lon: 77.5946 }, mngBounds), false)

    // 2026-06-15 06:30 UTC == 12:00 IST (day)
    const noonIst = Date.UTC(2026, 5, 15, 6, 30)
    assert.equal(getCityLightingMode(noonIst, 'Asia/Kolkata'), 'day')
    assert.equal(formatCityTime(noonIst, 'Asia/Kolkata'), '12:00')

    const url = buildCityWeatherUrl(12.9141, 74.856, 'Asia/Kolkata')
    assert.match(url, /latitude=12\.9141/)
    assert.match(url, /longitude=74\.856/)
    assert.match(url, /timezone=Asia%2FKolkata/)
  })
})
