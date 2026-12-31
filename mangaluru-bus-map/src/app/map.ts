import type * as GeoJSON from 'geojson'
import {
  AttributionControl,
  LngLatBounds,
  Map as MapLibreMap,
  NavigationControl,
  setWorkerUrl,
  type GeoJSONSource,
  type StyleSpecification,
} from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import { sliceLine } from '../engine/line.ts'
import type { BusPosition, PreparedTrip } from '../engine/positions.ts'
import { distanceM, type LatLon } from '../shared/geo.ts'
import type { Place } from './places.ts'

setWorkerUrl(workerUrl)

const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty'
/** Used when the background cannot load, so that buses can still be shown. */
const BLANK_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#eceaf2' } }],
}
const HOME = { center: [74.85, 12.87] as [number, number], zoom: 12 }
const COLOUR = '#3730a3'
/** Only for buses at a fresh GPS position, so that an estimate never looks live. */
const LIVE_COLOUR = '#15803d'
const TAP_RADIUS_PX = 16
/** Close enough to see a bus move: a few pixels each second. */
const FOLLOW_ZOOM = 15.5

type Feature = GeoJSON.Feature<GeoJSON.Point | GeoJSON.LineString>
const lngLat = ([lat, lon]: LatLon): [number, number] => [lon, lat]
const pointFeature = (at: LatLon, properties: Record<string, unknown> = {}): Feature => ({
  type: 'Feature',
  properties,
  geometry: { type: 'Point', coordinates: lngLat(at) },
})

export interface MapHandlers {
  onBus(position: { routeId: string; tripId: string }): void
  onStop(placeId: string): void
  /** The background map failed to load (true) or is being tried again (false). */
  onBackgroundProblem(failed: boolean): void
}

export class BusMap {
  private readonly map: MapLibreMap
  private readonly handlers: MapHandlers
  /** The latest contents of each source, put back whenever the style is replaced. */
  private readonly data: Record<'places' | 'route' | 'stops' | 'user' | 'buses', Feature[]> = {
    places: [],
    route: [],
    stops: [],
    user: [],
    buses: [],
  }
  private ready = false
  private blank = false
  private followedTrip: string | undefined

  constructor(container: HTMLElement, handlers: MapHandlers) {
    this.handlers = handlers
    this.map = new MapLibreMap({
      container,
      style: STYLE_URL,
      ...HOME,
      attributionControl: false,
      dragRotate: false,
      touchPitch: false,
      pitchWithRotate: false,
      fadeDuration: 0,
    })
    this.map.touchZoomRotate.disableRotation()
    this.map.keyboard.disableRotation()
    this.map.addControl(new AttributionControl({ compact: false }), 'bottom-right')
    this.map.addControl(new NavigationControl({ showCompass: false }), 'top-right')
    this.map.on('style.load', () => this.addLayers())
    this.map.on('error', () => {
      handlers.onBackgroundProblem(true)
      if (this.ready || this.blank) return
      this.blank = true
      this.map.setStyle(BLANK_STYLE, { diff: false })
    })
    this.map.on('dragstart', () => (this.followedTrip = undefined))
    this.map.on('click', (event) => this.tapped(event.point.x, event.point.y))
  }

  retryBackground() {
    this.handlers.onBackgroundProblem(false)
    this.ready = false
    this.blank = false
    this.map.setStyle(STYLE_URL, { diff: false })
  }

  setPlaces(places: readonly Place[]) {
    this.set('places', places.map((place) => pointFeature(place.at, { id: place.id })))
  }

  setBuses(buses: readonly BusPosition[], selectedTrip?: string) {
    this.set(
      'buses',
      buses.map((bus) =>
        pointFeature([bus.lat, bus.lon], {
          tripId: bus.tripId,
          routeId: bus.routeId,
          bearing: bus.bearing,
          low: bus.confidence === 'low',
          live: bus.source === 'live',
          selected: bus.tripId === selectedTrip,
        }),
      ),
    )
    const followed = buses.find((bus) => bus.tripId === this.followedTrip)
    if (followed && !this.map.isMoving() && this.isNearEdge(followed)) this.map.easeTo({ center: [followed.lon, followed.lat], duration: 1000 })
  }

  /** Zooms in on a bus and keeps it in view until the user drags the map or opens something else. */
  follow(bus: BusPosition | undefined) {
    this.followedTrip = bus?.tripId
    if (!bus) return
    this.map.resize()
    this.map.easeTo({ center: [bus.lon, bus.lat], zoom: Math.max(this.map.getZoom(), FOLLOW_ZOOM), duration: 800 })
  }

  /** The map stands still while the bus crosses the middle, because that is what shows it moving. */
  private isNearEdge(bus: BusPosition): boolean {
    const { x, y } = this.map.project([bus.lon, bus.lat])
    const { clientWidth, clientHeight } = this.map.getContainer()
    return Math.abs(x / clientWidth - 0.5) > 0.3 || Math.abs(y / clientHeight - 0.5) > 0.3
  }

  /** Draws the way the buses are moved, so a bus is always on its line, and zooms to all of it. */
  setRoute(trips: readonly PreparedTrip[], stops: readonly Place[]) {
    const legs = [...new Set(trips.map((trip) => trip.path))].flatMap((path) =>
      path.legs.map(({ onLine, from, to }) => ({
        straight: !onLine,
        points: onLine ? sliceLine(onLine.line, onLine.start, onLine.end) : [from, to],
      })),
    )
    this.set(
      'route',
      legs.map(({ straight, points }) => ({
        type: 'Feature',
        properties: { straight },
        geometry: { type: 'LineString', coordinates: points.map(lngLat) },
      })),
    )
    this.setStops(stops)
    this.fit([...legs.flatMap((leg) => leg.points), ...stops.map((place) => place.at)])
  }

  setStops(stops: readonly Place[]) {
    this.set('stops', stops.map((place) => pointFeature(place.at, { id: place.id })))
  }

  clearSelection() {
    this.set('route', [])
    this.set('stops', [])
  }

  setUser(at: LatLon | null) {
    this.set('user', at ? [pointFeature(at)] : [])
  }

  fit(points: readonly LatLon[]) {
    if (points.length === 0) return
    this.map.resize()
    const bounds = new LngLatBounds()
    for (const point of points) bounds.extend(lngLat(point))
    this.map.fitBounds(bounds, { padding: 40, maxZoom: 15.5, duration: 600 })
  }

  /** Comes back after looking at a route far from Mangaluru. */
  returnHomeIfFar() {
    const { lat, lng } = this.map.getCenter()
    if (distanceM([lat, lng], [HOME.center[1], HOME.center[0]]) > 60_000) this.map.jumpTo(HOME)
  }

  /** How often buses need moving to look smooth: every half pixel at normal bus speed. */
  frameMs(): number {
    const metresPerPixel = (78_271 * Math.cos((this.map.getCenter().lat * Math.PI) / 180)) / 2 ** this.map.getZoom()
    return Math.min(1000, Math.max(100, (metresPerPixel / 2 / 6) * 1000))
  }

  private set(name: keyof BusMap['data'], features: Feature[]) {
    this.data[name] = features
    if (this.ready) this.map.getSource<GeoJSONSource>(name)?.setData({ type: 'FeatureCollection', features })
  }

  private tapped(x: number, y: number) {
    if (!this.ready) return
    const area: [[number, number], [number, number]] = [
      [x - TAP_RADIUS_PX, y - TAP_RADIUS_PX],
      [x + TAP_RADIUS_PX, y + TAP_RADIUS_PX],
    ]
    const nearest = (layers: string[]) =>
      this.map
        .queryRenderedFeatures(area, { layers })
        .map((feature) => {
          const [lon, lat] = (feature.geometry as GeoJSON.Point).coordinates
          const at = this.map.project([lon!, lat!])
          return { properties: feature.properties, distance: Math.hypot(at.x - x, at.y - y) }
        })
        .sort((a, b) => a.distance - b.distance)[0]?.properties
    const bus = nearest(['buses'])
    if (bus) return this.handlers.onBus({ routeId: String(bus.routeId), tripId: String(bus.tripId) })
    const stop = nearest(['stops', 'places'])
    if (stop) this.handlers.onStop(String(stop.id))
  }

  private addLayers() {
    const { map } = this
    for (const [name, features] of Object.entries(this.data))
      map.addSource(name, { type: 'geojson', data: { type: 'FeatureCollection', features } })
    // The map style already has an image called "bus".
    map.addImage('bus-marker', busIcon(COLOUR), { pixelRatio: 2 })
    map.addImage('bus-marker-live', busIcon(LIVE_COLOUR), { pixelRatio: 2 })
    map.addLayer({
      id: 'places',
      type: 'circle',
      source: 'places',
      minzoom: 14,
      paint: { 'circle-radius': 4, 'circle-color': '#fff', 'circle-stroke-color': '#64748b', 'circle-stroke-width': 1.5 },
    })
    map.addLayer({
      id: 'route',
      type: 'line',
      source: 'route',
      filter: ['!', ['get', 'straight']],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': COLOUR, 'line-width': 4, 'line-opacity': 0.75 },
    })
    map.addLayer({
      id: 'route-straight',
      type: 'line',
      source: 'route',
      filter: ['get', 'straight'],
      paint: { 'line-color': COLOUR, 'line-width': 3, 'line-opacity': 0.6, 'line-dasharray': [2, 2] },
    })
    map.addLayer({
      id: 'stops',
      type: 'circle',
      source: 'stops',
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 5],
        'circle-color': '#fff',
        'circle-stroke-color': COLOUR,
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 10, 1, 14, 2.5],
      },
    })
    map.addLayer({
      id: 'user',
      type: 'circle',
      source: 'user',
      paint: { 'circle-radius': 7, 'circle-color': '#0369a1', 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 },
    })
    map.addLayer({
      id: 'buses',
      type: 'symbol',
      source: 'buses',
      layout: {
        'icon-image': ['case', ['get', 'live'], 'bus-marker-live', 'bus-marker'],
        'icon-size': ['case', ['get', 'selected'], 1.4, 1],
        'icon-rotate': ['get', 'bearing'],
        'icon-rotation-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'symbol-sort-key': ['case', ['get', 'selected'], 2, ['get', 'low'], 0, 1],
      },
      paint: { 'icon-opacity': ['case', ['get', 'low'], 0.4, 1] },
    })
    this.ready = true
  }
}

/** A round marker with an arrow pointing north, drawn at twice its size. */
function busIcon(colour: string): ImageData {
  const size = 52
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const context = canvas.getContext('2d')!
  context.beginPath()
  context.arc(size / 2, size / 2, 21, 0, Math.PI * 2)
  context.fillStyle = colour
  context.fill()
  context.lineWidth = 4
  context.strokeStyle = '#fff'
  context.stroke()
  context.beginPath()
  context.moveTo(26, 12)
  context.lineTo(36, 36)
  context.lineTo(26, 30)
  context.lineTo(16, 36)
  context.closePath()
  context.fillStyle = '#fff'
  context.fill()
  return context.getImageData(0, 0, size, size)
}
