import type { City, CityConfigBundle } from '../types.ts'
import { MYSURU_OPERATORS } from './operators.ts'
import { MYSURU_PROVIDERS } from './providers.ts'

export const MYSURU_CITY: City = {
  id: 'mysuru',
  name: 'Mysuru',
  state: 'Karnataka',
  country: 'IN',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  languages: ['en', 'kn'],
  defaultMode: 'bus',
  enabledModes: ['bus'],
  status: 'planned',
  branding: {
    appName: 'Namma Radar',
    cityTag: 'MYSURU',
    tagline: 'Your City. Your Movement.',
    description: 'Mysuru city bus support is planned for a future release.',
    primaryColor: '#b91c1c',
  },
  map: {
    center: { lat: 12.2958, lon: 76.6394 },
    defaultZoom: 12,
    minZoom: 10,
    maxZoom: 18,
    maxBounds: [
      [76.5, 12.18],
      [76.8, 12.42],
    ],
    projectionAnchor: { lat: 12.2958, lon: 76.6394 },
    stopsLoadZoom: 12.5,
    unclusteredZoom: 12,
  },
  dataBasePath: '/data/cities/mysuru',
  datasets: {
    busRoutes: '/data/cities/mysuru/bus/routes.json',
    busStops: '/data/cities/mysuru/bus/stops.json',
    busShapes: '/data/cities/mysuru/bus/shapes.json',
    busPatternsBase: '/data/cities/mysuru/bus/patterns',
  },
  availability: {
    busStatic: 'unavailable',
    busRealtime: 'unavailable',
    metroStatic: 'unavailable',
    city3DTiles: 'unavailable',
  },
  operatorIds: MYSURU_OPERATORS.map((op) => op.id),
  providerIds: MYSURU_PROVIDERS.map((provider) => provider.id),
  features: {
    hasLiveBusTracking: false,
    hasMetro: false,
    hasMetroFares: false,
    hasPlannedCorridors: false,
    has3DCityTiles: false,
    hasBus3DRide: false,
    hasMetro3DRide: false,
    hasWeatherAtmosphere: false,
    hasSessionReplay: false,
  },
  attribution: ['Upcoming city — datasets not yet available'],
  statusNote: 'Coming soon. Mysuru transit datasets and live feeds are not yet integrated.',
}

export const MYSURU_BUNDLE: CityConfigBundle = {
  city: MYSURU_CITY,
  operators: MYSURU_OPERATORS,
  providers: MYSURU_PROVIDERS,
}
