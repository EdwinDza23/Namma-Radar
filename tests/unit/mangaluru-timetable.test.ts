import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { deflateRawSync } from 'node:zlib'
import { describe, it } from 'node:test'
import { cleanTrips } from '../../scripts/mangaluru-timetable/clean.ts'
import { parseFeed, type GtfsText } from '../../scripts/mangaluru-timetable/gtfs.ts'
import { buildOutput } from '../../scripts/mangaluru-timetable/output.ts'
import { applyOverrides, parseOverrides } from '../../scripts/mangaluru-timetable/overrides.ts'
import { readZipTextEntries } from '../../scripts/mangaluru-timetable/zip.ts'
import {
  buildMangaluruTimetableRuntime,
  decodeLine,
  encodeLine,
  loadMangaluruTimetableRuntime,
  MANGALURU_TIMETABLE_PROVIDER_ID,
  positionAt,
  prepareRoute,
  type RouteFile,
  type TimetableIndex,
} from '../../src/features/mangaluru-timetable/index.ts'
import { MANGALURU_CITY } from '../../src/cities/mangaluru/config.ts'
import { MANGALURU_PROVIDERS } from '../../src/cities/mangaluru/providers.ts'
import type { Route } from '../../src/types.ts'

function buildSampleGtfs(): GtfsText {
  return {
    'agency.txt': 'agency_id,agency_name\nDKBOA,Mangalore Private Bus\nKSRTC,KSRTC Mangaluru\n',
    'calendar.txt':
      'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n' +
      'DAILY,1,1,1,1,1,1,1,20261101,20271101\n',
    'feed_info.txt': 'feed_version\ntest-mlr-1\n',
    'routes.txt':
      'route_id,agency_id,route_short_name,route_long_name\n' +
      'r-2c,DKBOA,02-c,State Bank to Surathkal\n' +
      'r-extra,KSRTC,99X,Bejai to Airport\n',
    'stops.txt':
      'stop_id,stop_name,stop_lat,stop_lon\n' +
      's1,State Bank,12.864,74.843\n' +
      's2,Jyothi,12.874,74.853\n' +
      's3,Kottara,12.894,74.843\n' +
      's4,Bejai,12.885,74.842\n' +
      's5,Airport,12.961,74.889\n',
    'shapes.txt':
      'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\n' +
      'sh1,12.864,74.843,1\n' +
      'sh1,12.874,74.853,2\n' +
      'sh1,12.894,74.843,3\n',
    'trips.txt':
      'route_id,service_id,trip_id,trip_headsign,direction_id,shape_id\n' +
      'r-2c,DAILY,t1,Surathkal,0,sh1\n' +
      'r-2c,DAILY,t-gap,Bad Gap Trip,0,sh1\n' +
      'r-2c,DAILY,t-late,Night Trip,0,sh1\n' +
      'r-extra,DAILY,t-extra,Airport,0,\n',
    'stop_times.txt':
      'trip_id,arrival_time,departure_time,stop_id,stop_sequence\n' +
      't1,08:00:00,08:01:00,s1,1\n' +
      't1,08:11:00,08:12:00,s2,2\n' +
      't1,08:22:00,08:22:00,s3,3\n' +
      't-gap,08:00:00,08:00:00,s1,1\n' +
      't-gap,09:30:00,09:30:00,s2,2\n' +
      't-late,22:00:00,22:00:00,s1,1\n' +
      't-late,22:10:00,22:10:00,s2,2\n' +
      't-extra,08:00:00,08:00:00,s4,1\n' +
      't-extra,08:30:00,08:30:00,s5,2\n',
  }
}

function makeTestZip(entries: Record<string, string>, compress: boolean): Uint8Array {
  const encoder = new TextEncoder()
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const [name, content] of Object.entries(entries)) {
    const nameBytes = encoder.encode(name)
    const rawBytes = encoder.encode(content)
    const dataBytes = compress ? new Uint8Array(deflateRawSync(rawBytes)) : rawBytes
    const method = compress ? 8 : 0

    const lfh = new Uint8Array(30 + nameBytes.length)
    const lfhView = new DataView(lfh.buffer)
    lfhView.setUint32(0, 0x04034b50, true)
    lfhView.setUint16(4, 20, true)
    lfhView.setUint16(8, method, true)
    lfhView.setUint32(18, dataBytes.length, true)
    lfhView.setUint32(22, rawBytes.length, true)
    lfhView.setUint16(26, nameBytes.length, true)
    lfh.set(nameBytes, 30)
    localParts.push(lfh, dataBytes)

    const cdh = new Uint8Array(46 + nameBytes.length)
    const cdhView = new DataView(cdh.buffer)
    cdhView.setUint32(0, 0x02014b50, true)
    cdhView.setUint16(4, 20, true)
    cdhView.setUint16(6, 20, true)
    cdhView.setUint16(10, method, true)
    cdhView.setUint32(20, dataBytes.length, true)
    cdhView.setUint32(24, rawBytes.length, true)
    cdhView.setUint16(28, nameBytes.length, true)
    cdhView.setUint32(42, offset, true)
    cdh.set(nameBytes, 46)
    centralParts.push(cdh)

    offset += lfh.length + dataBytes.length
  }

  const cdSize = centralParts.reduce((sum, part) => sum + part.length, 0)
  const eocd = new Uint8Array(22)
  const eocdView = new DataView(eocd.buffer)
  eocdView.setUint32(0, 0x06054b50, true)
  eocdView.setUint16(8, Object.keys(entries).length, true)
  eocdView.setUint16(10, Object.keys(entries).length, true)
  eocdView.setUint32(12, cdSize, true)
  eocdView.setUint32(16, offset, true)

  const totalLen = offset + cdSize + eocd.length
  const out = new Uint8Array(totalLen)
  let pos = 0
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos)
    pos += part.length
  }
  return out
}

describe('Mangaluru timetable engine & GTFS cleaning pipeline', () => {
  it('encodes and decodes delta polylines accurately', () => {
    const pts: [number, number][] = [
      [12.864, 74.843],
      [12.874, 74.853],
      [12.894, 74.843],
    ]
    const decoded = decodeLine(encodeLine(pts))
    assert.deepEqual(decoded, pts)
  })

  it('reads stored and deflated entries from ZIP archives', () => {
    const sample = { 'sub/stops.txt': 'stop_id,stop_name\ns1,State Bank\n' }
    const stored = readZipTextEntries(makeTestZip(sample, false), new Set(['stops.txt']))
    const deflated = readZipTextEntries(makeTestZip(sample, true), new Set(['stops.txt']))
    assert.equal(stored['stops.txt'], sample['sub/stops.txt'])
    assert.equal(deflated['stops.txt'], sample['sub/stops.txt'])
  })

  it('cleans invalid trips, applies overrides, and rates confidence honestly', () => {
    const feed = parseFeed(buildSampleGtfs())
    const overrides = parseOverrides(
      JSON.stringify({
        shiftTimes: [{ tripId: 't1', minutes: 5, reason: 'observed 5 min later' }],
      }),
    )
    const overridden = applyOverrides(feed, overrides)
    assert.equal(overridden.shifted, 1)

    const cleaned = cleanTrips(feed, overridden.trips)
    assert.equal(cleaned.removed.length, 1)
    assert.equal(cleaned.removed[0]!.trip.id, 't-gap')
    assert.equal(cleaned.removed[0]!.reasons[0]!.code, 'GAP_OVER_60')

    const t1 = cleaned.trips.find((t) => t.id === 't1')!
    assert.equal(t1.confidence, 'high')
    assert.equal(t1.stopTimes[0]!.depart, 8 * 3600 + 5 * 60 + 60)

    const late = cleaned.trips.find((t) => t.id === 't-late')!
    assert.ok(late.flags.includes('STARTS_AFTER_21'))
    assert.equal(late.confidence, 'medium')

    const extra = cleaned.trips.find((t) => t.id === 't-extra')!
    assert.ok(extra.flags.includes('NO_SHAPE'))
    assert.equal(extra.confidence, 'low')
  })

  it('interpolates trip position smoothly along shape and falls back to stop sequence', () => {
    const feed = parseFeed(buildSampleGtfs())
    const cleaned = cleanTrips(feed, feed.trips)
    const { index, files } = buildOutput(feed, cleaned.trips, {
      sample: true,
      generatedAt: '2026-12-31T00:00:00.000Z',
    })
    const route2c = [...files.values()].find((f) => f.id === 'r-2c')!
    const routeExtra = [...files.values()].find((f) => f.id === 'r-extra')!

    const trips2c = prepareRoute(index, route2c)
    const t1 = trips2c.find((t) => t.id === 't1')!
    // 08:06 IST on 2026-12-31 = 02:36 UTC (halfway between s1 depart 08:01 and s2 arrive 08:11)
    const midMs = Date.parse('2026-12-31T02:36:00Z')
    const pos = positionAt(t1, midMs)
    assert.ok(pos)
    assert.equal(pos.geometrySource, 'route_shape')
    assert.equal(pos.source, 'timetable')
    assert.equal(pos.delaySeconds, null)
    assert.equal(pos.nextStop.name, 'Jyothi')
    assert.ok(Math.abs(pos.lat - 12.869) < 0.002)
    assert.ok(Math.abs(pos.lon - 74.848) < 0.002)

    // Before start returns null
    assert.equal(positionAt(t1, Date.parse('2026-12-31T02:00:00Z')), null)

    // Trip without shape uses stop_sequence fallback and low confidence
    const tripsExtra = prepareRoute(index, routeExtra)
    const extraPos = positionAt(tripsExtra[0]!, Date.parse('2026-12-31T02:45:00Z'))
    assert.ok(extraPos)
    assert.equal(extraPos.geometrySource, 'stop_sequence')
    assert.equal(extraPos.confidence, 'low')
  })

  it('maps timetable routes to NammaRadar routes, isolates keys, and keeps isLiveSource false', () => {
    const feed = parseFeed(buildSampleGtfs())
    const cleaned = cleanTrips(feed, feed.trips)
    const { index, files } = buildOutput(feed, cleaned.trips, {
      sample: true,
      generatedAt: '2026-12-31T00:00:00.000Z',
    })
    const staticRoutes: Route[] = [
      { id: 'mlr-2c', number: '2C', name: 'State Bank - Surathkal', color: '0f766e', patternCount: 1, patternBucket: 0 },
    ]
    const runtime = buildMangaluruTimetableRuntime(index, [...files.values()], staticRoutes)
    const stats = runtime.getSummaryStats()
    assert.equal(stats.matchedRouteCount, 1)
    assert.equal(stats.extraRouteCount, 1)
    assert.equal(runtime.extraRoutes[0]!.id, 'mlr-tt:r-extra')

    const active = runtime.sampleVehiclesAt(Date.parse('2026-12-31T02:45:00Z'))
    assert.equal(active.length, 2)
    for (const vehicle of active) {
      assert.equal(vehicle.trackingState, 'ESTIMATED')
      assert.equal(vehicle.isLiveSource, false)
      assert.equal(vehicle.providerId, MANGALURU_TIMETABLE_PROVIDER_ID)
      assert.ok(vehicle.vehicleKey?.startsWith('mangaluru:'))
    }
    const v2c = active.find((v) => v.routeId === 'mlr-2c')!
    assert.equal(v2c.operatorId, 'dk-private')
    const details = runtime.getTripDetails(v2c.vehicleKey!, Date.parse('2026-12-31T02:45:00Z'))
    assert.ok(details)
    assert.equal(details.stopStates.length, 3)
    assert.equal(details.delaySeconds, null)
    assert.equal(details.calendarExpired, false)

    const deps = runtime.getNextDeparturesForRoute('mlr-2c', Date.parse('2026-12-31T02:00:00Z'), 5)
    assert.ok(deps.length >= 2)
    assert.ok(deps[0]!.timeMs < deps[1]!.timeMs)

    const arrivals = runtime.getNextArrivalsForStop(
      { id: 'osm-1', name: 'State Bank', lat: 12.864, lon: 74.843, routes: ['mlr-2c'] },
      Date.parse('2026-12-31T02:00:00Z'),
      5,
    )
    assert.ok(arrivals.length >= 2)
    assert.equal(arrivals[0]!.routeId, 'mlr-2c')
  })

  it('gracefully returns undefined when local timetable is missing or returns SPA HTML', async () => {
    const missing = await loadMangaluruTimetableRuntime({
      staticRoutes: [],
      fetchImpl: async () => new Response('Not found', { status: 404 }),
    })
    assert.equal(missing, undefined)

    const spaFallback = await loadMangaluruTimetableRuntime({
      staticRoutes: [],
      fetchImpl: async () =>
        new Response('<!doctype html><html></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
    })
    assert.equal(spaFallback, undefined)
  })

  it('keeps Mangaluru live GPS flags strictly disabled when estimator provider is registered', () => {
    assert.equal(MANGALURU_CITY.availability.busRealtime, 'unavailable')
    assert.equal(MANGALURU_CITY.features.hasLiveBusTracking, false)
    const estimator = MANGALURU_PROVIDERS.find((p) => p.id === MANGALURU_TIMETABLE_PROVIDER_ID)
    assert.ok(estimator)
    assert.equal(estimator.kind, 'schedule_estimator')
    assert.equal(estimator.isLiveSource, false)
  })

  it('validates generated local Mangaluru timetable snapshot when present on disk', () => {
    const dir = new URL('../../public/data/cities/mangaluru/timetable/', import.meta.url)
    const indexPath = new URL('index.json', dir)
    if (!existsSync(indexPath)) return

    const index = JSON.parse(readFileSync(indexPath, 'utf8')) as TimetableIndex
    assert.equal(index.schema, 1)
    assert.ok(index.routes.length > 0)
    const files: RouteFile[] = index.routes.map((route) =>
      JSON.parse(readFileSync(new URL(route.file, dir), 'utf8')) as RouteFile,
    )
    const runtime = buildMangaluruTimetableRuntime(index, files, [])
    // 18:30 IST = 13:00 UTC on 2026-12-31
    const evening = runtime.sampleVehiclesAt(Date.parse('2026-12-31T13:00:00Z'))
    assert.ok(evening.length > 0, 'Expected active timetable-estimated buses at 18:30 IST')
    for (const v of evening) {
      assert.equal(v.isLiveSource, false)
      assert.equal(v.trackingState, 'ESTIMATED')
      assert.ok(Number.isFinite(v.lat) && Number.isFinite(v.lon))
    }
  })
})
