import type { City, CityConfigBundle } from '../types.ts'
import { MANGALURU_OPERATORS } from './operators.ts'
import { MANGALURU_PROVIDERS } from './providers.ts'

export const MANGALURU_CITY: City = {
  id: 'mangaluru',
  name: 'Mangaluru',
  state: 'Karnataka',
  country: 'IN',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  languages: ['en', 'kn', 'tcy'],
  defaultMode: 'bus',
  enabledModes: ['bus'],
  status: 'beta',
  branding: {
    appName: 'Namma Radar',
    cityTag: 'MANGALURU',
    tagline: 'Your City. Your Movement.',
    description:
      'Mangaluru city bus explorer — 177 static community-mapped routes and 148 OpenStreetMap stops. Live GPS tracking is unavailable until authorized feeds are connected.',
    primaryColor: '#0f766e',
  },
  map: {
    center: { lat: 12.9141, lon: 74.856 },
    defaultZoom: 12,
    minZoom: 10,
    maxZoom: 18,
    maxBounds: [
      [74.65, 12.68],
      [75.1, 13.15],
    ],
    projectionAnchor: { lat: 12.9141, lon: 74.856 },
    stopsLoadZoom: 12.5,
    unclusteredZoom: 12,
  },
  dataBasePath: '/data/cities/mangaluru',
  datasets: {
    busRoutes: '/data/cities/mangaluru/bus/routes.json',
    busStops: '/data/cities/mangaluru/bus/stops.json',
    busShapes: '/data/cities/mangaluru/bus/shapes.json',
    busPatternsBase: '/data/cities/mangaluru/bus/patterns',
    busManifest: '/data/cities/mangaluru/bus/manifest.json',
  },
  availability: {
    busStatic: 'ready',
    busRealtime: 'unavailable',
    metroStatic: 'unavailable',
    city3DTiles: 'unavailable',
  },
  operatorIds: MANGALURU_OPERATORS.map((op) => op.id),
  providerIds: MANGALURU_PROVIDERS.map((provider) => provider.id),
  features: {
    hasLiveBusTracking: false,
    hasMetro: false,
    hasMetroFares: false,
    hasPlannedCorridors: false,
    has3DCityTiles: false,
    hasBus3DRide: false,
    hasMetro3DRide: false,
    hasWeatherAtmosphere: true,
    hasSessionReplay: false,
  },
  attribution: [
    'Routes: mrkushalsm/Mangalore-Bus-Routes (MIT License)',
    'Stops: © OpenStreetMap contributors (ODbL 1.0)',
    'No authorized live GPS feed available',
  ],
  statusNote:
    'Static-only preview (177 routes, 148 verified OSM stops; no timetables or road shapes). Live bus tracking is unavailable for Mangaluru until an authorized GPS feed is connected.',
}

export const MANGALURU_BUNDLE: CityConfigBundle = {
  city: MANGALURU_CITY,
  operators: MANGALURU_OPERATORS,
  providers: MANGALURU_PROVIDERS,
}
