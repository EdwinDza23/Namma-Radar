import type { Feature, FeatureCollection, LineString, Point } from 'geojson'
import type { JourneyCandidate } from './types.ts'

export interface JourneyLegLineProperties {
  legId: string
  legIndex: number
  mode: string
  operatorId: string
  color: string
  isWalking: boolean
  isApproximateGeometry: boolean
  routeNumber: string
  label: string
}

export interface JourneyMarkerProperties {
  id: string
  name: string
  role: 'origin' | 'destination' | 'waypoint' | 'transfer' | 'stop'
  mode: string
  color: string
  legIndex: number
  sequence: number
}

export interface JourneyGeoJsonBundle {
  legs: FeatureCollection<LineString, JourneyLegLineProperties>
  markers: FeatureCollection<Point, JourneyMarkerProperties>
  bounds: [[number, number], [number, number]] | undefined
}

/**
 * Converts a selected `JourneyCandidate` into MapLibre-ready GeoJSON FeatureCollections.
 * Gives each leg distinct visual styling (route/operator color, dashed walking connections,
 * and clear markers for origin, destination, intermediate waypoints, and transfers).
 */
export function buildJourneyGeoJson(candidate: JourneyCandidate | undefined): JourneyGeoJsonBundle {
  const emptyLegs: FeatureCollection<LineString, JourneyLegLineProperties> = {
    type: 'FeatureCollection',
    features: [],
  }
  const emptyMarkers: FeatureCollection<Point, JourneyMarkerProperties> = {
    type: 'FeatureCollection',
    features: [],
  }
  if (!candidate || candidate.legs.length === 0) {
    return { legs: emptyLegs, markers: emptyMarkers, bounds: undefined }
  }

  let minLon = Infinity
  let minLat = Infinity
  let maxLon = -Infinity
  let maxLat = -Infinity

  const extendBounds = (lon: number, lat: number) => {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return
    if (lon < minLon) minLon = lon
    if (lat < minLat) minLat = lat
    if (lon > maxLon) maxLon = lon
    if (lat > maxLat) maxLat = lat
  }

  const legFeatures: Feature<LineString, JourneyLegLineProperties>[] = []
  const markerFeatures: Feature<Point, JourneyMarkerProperties>[] = []
  const transferNodeKeys = new Set<string>()
  for (const tr of candidate.transfers) {
    transferNodeKeys.add(tr.alightStop.key)
    transferNodeKeys.add(tr.boardStop.key)
  }
  const waypointNodeKeys = new Set(
    candidate.waypoints
      .slice(1, -1)
      .map((w) => w.matchedNode?.key)
      .filter((key): key is string => Boolean(key)),
  )

  const emittedMarkers = new Set<string>()

  candidate.legs.forEach((leg, legIndex) => {
    if (leg.geometry.length >= 2) {
      for (const [lon, lat] of leg.geometry) extendBounds(lon, lat)
      legFeatures.push({
        type: 'Feature',
        id: leg.id,
        properties: {
          legId: leg.id,
          legIndex,
          mode: leg.mode,
          operatorId: leg.operatorId,
          color: leg.operatorColor,
          isWalking: leg.mode === 'walk',
          isApproximateGeometry: leg.geometrySource !== 'route_shape',
          routeNumber: leg.routeNumber ?? (leg.mode === 'walk' ? 'Walk' : leg.mode),
          label:
            leg.mode === 'walk'
              ? `Walk ${Math.round(leg.distanceMeters)} m`
              : `${leg.routeNumber ?? leg.operatorShortName} (${leg.operatorShortName})`,
        },
        geometry: {
          type: 'LineString',
          coordinates: leg.geometry,
        },
      })
    }

    leg.stops.forEach((stop, stopIdx) => {
      extendBounds(stop.lon, stop.lat)
      const isGlobalStart = legIndex === 0 && stopIdx === 0
      const isGlobalEnd = legIndex === candidate.legs.length - 1 && stopIdx === leg.stops.length - 1
      const isWaypoint = waypointNodeKeys.has(stop.key) && !isGlobalStart && !isGlobalEnd
      const isTransfer =
        !isGlobalStart &&
        !isGlobalEnd &&
        !isWaypoint &&
        (stopIdx === 0 || stopIdx === leg.stops.length - 1) &&
        transferNodeKeys.has(stop.key)

      const role: JourneyMarkerProperties['role'] = isGlobalStart
        ? 'origin'
        : isGlobalEnd
          ? 'destination'
          : isWaypoint
            ? 'waypoint'
            : isTransfer
              ? 'transfer'
              : 'stop'

      // Avoid duplicating transfer/origin/destination markers at exact same key and role.
      const dedupeKey = role === 'stop' ? `${legIndex}:${stopIdx}:${stop.key}` : `${role}:${stop.key}`
      if (emittedMarkers.has(dedupeKey)) return
      emittedMarkers.add(dedupeKey)

      markerFeatures.push({
        type: 'Feature',
        id: dedupeKey,
        properties: {
          id: dedupeKey,
          name: stop.name,
          role,
          mode: leg.mode,
          color: leg.operatorColor,
          legIndex,
          sequence: stopIdx,
        },
        geometry: {
          type: 'Point',
          coordinates: [stop.lon, stop.lat],
        },
      })
    })
  })

  const bounds: [[number, number], [number, number]] | undefined =
    Number.isFinite(minLon) && Number.isFinite(minLat) && Number.isFinite(maxLon) && Number.isFinite(maxLat)
      ? [
          [minLon, minLat],
          [maxLon, maxLat],
        ]
      : undefined

  return {
    legs: { type: 'FeatureCollection', features: legFeatures },
    markers: { type: 'FeatureCollection', features: markerFeatures },
    bounds,
  }
}
