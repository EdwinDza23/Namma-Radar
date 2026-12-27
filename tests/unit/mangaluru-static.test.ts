import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import {
  unpackBusRoutes,
  unpackBusStops,
  type PackedBusRoutes,
  type PackedBusStops,
} from '../../src/features/bmtc/bus-network.ts'
import type { Pattern } from '../../src/types.ts'

const baseDir = new URL('../../public/data/cities/mangaluru/bus/', import.meta.url)

describe('Phase 5: Mangaluru static MIT + ODbL bus dataset', () => {
  const routesRaw = JSON.parse(
    readFileSync(new URL('routes.json', baseDir), 'utf8'),
  ) as PackedBusRoutes
  const stopsRaw = JSON.parse(
    readFileSync(new URL('stops.json', baseDir), 'utf8'),
  ) as PackedBusStops
  const shapesRaw = JSON.parse(
    readFileSync(new URL('shapes.json', baseDir), 'utf8'),
  ) as Record<string, string>
  const manifest = JSON.parse(readFileSync(new URL('manifest.json', baseDir), 'utf8')) as {
    license: string
    counts: { routes: number; stops: number; patterns: number; shapes: number }
    bounds: { south: number; west: number; north: number; east: number }
  }

  it('uses permissive MIT + ODbL 1.0 licensing and zero fake road shapes', () => {
    assert.match(manifest.license, /MIT/)
    assert.match(manifest.license, /ODbL 1\.0/)
    assert.deepEqual(shapesRaw, {})
    assert.equal(manifest.counts.shapes, 0)
  })

  it('unpacks cleanly with all stops strictly inside Mangaluru bounds', async () => {
    const routes = unpackBusRoutes(routesRaw)
    const stops = await unpackBusStops(stopsRaw, routes)
    assert.ok(routes.routes.length >= 170)
    assert.ok(stops.stops.length >= 140)
    assert.equal(routes.routes.length, manifest.counts.routes)
    assert.equal(stops.stops.length, manifest.counts.stops)

    const routeIds = new Set(routes.routes.map((r) => r.id))
    for (const stop of stops.stops) {
      assert.ok(
        stop.lat >= manifest.bounds.south && stop.lat <= manifest.bounds.north,
        `Stop ${stop.name} lat out of bounds: ${stop.lat}`,
      )
      assert.ok(
        stop.lon >= manifest.bounds.west && stop.lon <= manifest.bounds.east,
        `Stop ${stop.name} lon out of bounds: ${stop.lon}`,
      )
      for (const routeId of stop.routes) {
        assert.ok(routeIds.has(routeId), `Stop ${stop.id} references missing route ${routeId}`)
      }
    }
  })

  it('ships all 32 pattern buckets with valid stop references and empty shapeId', async () => {
    const routes = unpackBusRoutes(routesRaw)
    const stops = await unpackBusStops(stopsRaw, routes)
    const routeIds = new Set(routes.routes.map((r) => r.id))
    let totalPatterns = 0
    for (let bucket = 0; bucket < 32; bucket++) {
      const bucketUrl = new URL(`patterns/${String(bucket).padStart(2, '0')}.json`, baseDir)
      assert.ok(existsSync(bucketUrl), `Missing pattern bucket ${bucket}`)
      const patterns = JSON.parse(readFileSync(bucketUrl, 'utf8')) as Pattern[]
      for (const pattern of patterns) {
        totalPatterns++
        assert.ok(routeIds.has(pattern.routeId), `Pattern ${pattern.id} missing route`)
        assert.equal(pattern.shapeId, '', `Pattern ${pattern.id} should not claim fake shapeId`)
        assert.ok(pattern.stopIds.length >= 2, `Pattern ${pattern.id} has < 2 stops`)
        for (const stopId of pattern.stopIds) {
          assert.ok(stops.stopMap.has(stopId), `Pattern ${pattern.id} missing stop ${stopId}`)
        }
      }
    }
    assert.equal(totalPatterns, manifest.counts.patterns)
  })
})
