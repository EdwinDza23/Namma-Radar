import type { City, CityConfigBundle } from '../types.ts'
import { BENGALURU_METRO_LINE_COLORS } from './metro-line-colors.ts'
import { BENGALURU_OPERATORS } from './operators.ts'
import { BENGALURU_PROVIDERS } from './providers.ts'

export const BENGALURU_CITY: City = {
  id: 'bengaluru',
  name: 'Bengaluru',
  state: 'Karnataka',
  country: 'IN',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  languages: ['en', 'kn'],
  defaultMode: 'bus',
  enabledModes: ['bus', 'metro'],
  isDefault: true,
  status: 'active',
  branding: {
    appName: 'Namma Radar',
    cityTag: 'BENGALURU',
    tagline: 'Your City. Your Movement.',
    description:
      "Bengaluru's connected mobility platform for BMTC buses, Namma Metro lines, fares, routes, and stops.",
    primaryColor: '#168567',
  },
  map: {
    center: { lat: 12.9716, lon: 77.5946 },
    defaultZoom: 11,
    minZoom: 9,
    maxZoom: 18,
    maxBounds: [
      [77.2, 12.6],
      [78.0, 13.35],
    ],
    projectionAnchor: { lat: 12.9716, lon: 77.5946 },
    stopsLoadZoom: 12.5,
    unclusteredZoom: 12,
  },
  dataBasePath: '/data',
  datasets: {
    busRoutes: '/data/bus/routes.json',
    busStops: '/data/bus/stops.json',
    busShapes: '/data/shapes.json',
    busPatternsBase: '/data/patterns',
    busTimetableBase: '/data/timetable',
    metroNetwork: '/data/metro/network.json',
    metroShapes: '/data/metro/shapes.json',
    metroSchedules: '/data/metro/schedules.json',
    metroPlannedNetwork: '/data/metro/planned-network.json',
    metroInfrastructure: '/data/metro/infrastructure.json',
    metroFares: '/data/metro/fares.json',
    metroGtfsFares: '/data/metro/fares-gtfs.json',
    metroFareMetadata: '/data/metro/fares/metadata.json',
    city3DTilesBase: '/data/city',
  },
  availability: {
    busStatic: 'ready',
    busRealtime: 'live',
    metroStatic: 'ready',
    city3DTiles: 'ready',
  },
  operatorIds: BENGALURU_OPERATORS.map((op) => op.id),
  providerIds: BENGALURU_PROVIDERS.map((provider) => provider.id),
  features: {
    hasLiveBusTracking: true,
    hasMetro: true,
    hasMetroFares: true,
    hasPlannedCorridors: true,
    has3DCityTiles: true,
    hasBus3DRide: true,
    hasMetro3DRide: true,
    hasWeatherAtmosphere: true,
    hasSessionReplay: true,
  },
  attribution: [
    'BMTC static GTFS via reclaimchennai/India_GTFS (ODbL 1.0)',
    'Live BMTC positions via community GTFS-RT (maps.reclaim.city)',
    'Namma Metro schedules & fares via BMRCL / India_GTFS',
  ],
}

export const BENGALURU_BUNDLE: CityConfigBundle = {
  city: BENGALURU_CITY,
  operators: BENGALURU_OPERATORS,
  providers: BENGALURU_PROVIDERS,
  metroLineColors: BENGALURU_METRO_LINE_COLORS,
}
