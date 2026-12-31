/** A simulated live bus feed: buses that drive along one real BMTC route, in GTFS-realtime form. */
import { readFileSync } from 'node:fs'
import {
  buildRoadPath,
  projectToRoad,
  sampleRoad,
  toLatLon,
  toMapPoint,
} from '../../../src/features/bmtc/bus-road-path.ts'
import { decodePolyline } from '../../../src/core/polyline.ts'

const SPEED = 8
/** Metres ahead of (or behind) the ridden bus. */
const GAPS = [0, 130, 260, -120, -240, 420, 900, -700]

const varint = (value) => {
  const bytes = []
  let v = BigInt(value)
  for (; v >= 0x80n; v >>= 7n) bytes.push(Number(v & 0x7fn) | 0x80)
  return [...bytes, Number(v)]
}
const field = (number, wire, data) => [...varint((number << 3) | wire), ...data]
const bytes = (number, data) => field(number, 2, [...varint(data.length), ...data])
const text = (number, value) => bytes(number, [...new TextEncoder().encode(value)])
const float = (number, value) => field(number, 5, new Uint8Array(new Float32Array([value]).buffer))
const int = (number, value) => field(number, 0, varint(value))

/** `feed(drivenSec, nowMs)` returns the message body after the buses drove for `drivenSec`. */
export function createBusFeed(routeNumber = '2') {
  const json = (file) => JSON.parse(readFileSync(`public/data/${file}`, 'utf8'))
  const network = json('network.json')
  const route = network.routes.find((item) => item.number === routeNumber)
  const pattern = json(`patterns/${String(route.patternBucket).padStart(2, '0')}.json`).find(
    (item) => item.routeId === route.id,
  )
  const road = buildRoadPath(decodePolyline(json('shapes.json')[pattern.shapeId]))
  const startStop = network.stops.find((stop) => stop.id === pattern.stopIds[4])
  const startAlong = projectToRoad(road, toMapPoint(startStop.lat, startStop.lon)).along

  const feed = (drivenSec, nowMs) => {
    const now = Math.floor(nowMs / 1000)
    const entities = GAPS.map((gap, i) => {
      const place = sampleRoad(road, startAlong + drivenSec * SPEED + gap)
      const { lat, lon } = toLatLon(place.x, place.y)
      const vehicle = [
        ...bytes(1, [...text(1, `trip-${i}`), ...text(5, route.id)]),
        ...bytes(2, [...float(1, lat), ...float(2, lon), ...float(3, place.heading)]),
        ...int(5, now),
        ...bytes(8, text(1, `BUS-${i}`)),
      ]
      return bytes(2, [...text(1, `BUS-${i}`), ...bytes(4, vehicle)])
    })
    return Buffer.from([...bytes(1, [...text(1, '2.0'), ...int(3, now)]), ...entities.flat()])
  }
  return { startStop, feed }
}
