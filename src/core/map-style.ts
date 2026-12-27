import type {
  FillExtrusionLayerSpecification,
  FillLayerSpecification,
  LayerSpecification,
  LightSpecification,
  LineLayerSpecification,
  Map as MapInstance,
  SkySpecification,
  StyleSpecification,
  SymbolLayerSpecification,
} from 'maplibre-gl'
import {
  SATELLITE_ATTRIBUTION,
  SATELLITE_MAX_ZOOM,
  SATELLITE_TILES,
} from './satellite-imagery.ts'

export type MapLayerPreset = 'explore' | 'transit' | 'satellite'

export type CartographicOptions = {
  isDark: boolean
  preset: MapLayerPreset
  show3DBuildings: boolean
  showLabels: boolean
}

export const MAP_SATELLITE_SOURCE_ID = 'namma-satellite-basemap'
export const MAP_SATELLITE_LAYER_ID = 'namma-satellite-layer'
export const MAP_BUILDING_3D_LAYER_ID = 'building-3d'
export const MAP_WATER_SHORELINE_LAYER_ID = 'water-shoreline'
export const MAP_LANDUSE_CAMPUS_LAYER_ID = 'landuse-campus'
export const MAP_LANDUSE_HOSPITAL_LAYER_ID = 'landuse-hospital'
export const MAP_LANDUSE_COMMERCIAL_LAYER_ID = 'landuse-commercial'
export const MAP_LANDUSE_INDUSTRIAL_LAYER_ID = 'landuse-industrial'
export const MAP_LANDUSE_PEDESTRIAN_LAYER_ID = 'landuse-pedestrian'
export const MAP_LANDUSE_PITCH_LAYER_ID = 'landuse-pitch'
export const MAP_LANDUSE_WOODS_LAYER_ID = 'landuse-woods'
export const MAP_LANDUSE_SCRUB_LAYER_ID = 'landuse-scrub'
export const MAP_POI_TRANSIT_LAYER_ID = 'poi-transit'
export const MAP_POI_LANDMARK_LAYER_ID = 'poi-landmark'
export const MAP_RAIL_BASE_LAYER_ID = 'namma-rail-base'
export const MAP_RAIL_DASH_LAYER_ID = 'namma-rail-dash'

const FONT_MEDIUM = ['Montserrat Medium', 'Open Sans Regular', 'Noto Sans Regular', 'Noto Sans CJK JP Regular']
const FONT_SEMIBOLD = ['Montserrat SemiBold', 'Open Sans Bold', 'Noto Sans Regular', 'Noto Sans CJK JP Regular']
const FONT_ITALIC = ['Open Sans Italic', 'Noto Sans Regular', 'Noto Sans CJK JP Regular']

type Palette = {
  background: string
  residential: string
  commercial: string
  industrial: string
  campus: string
  hospital: string
  pedestrian: string
  cemetery: string
  stadium: string
  woods: string
  park: string
  grass: string
  pitch: string
  pitchOutline: string
  scrub: string
  water: string
  waterShadow: string
  waterShoreline: string
  waterway: string
  waterLabel: string
  waterLabelHalo: string
  aeroway: string
  aerowayCenter: string
  buildingFlat: string
  buildingFlatOutline: string
  building3DLow: string
  building3DMid: string
  building3DHigh: string
  building3DTall: string
  building3DOpacity: number
  roadPath: string
  roadMinorFill: string
  roadMinorCase: string
  roadServiceFill: string
  roadServiceCase: string
  roadSecFill: string
  roadSecCase: string
  roadPriFill: string
  roadPriCase: string
  roadTrunkFill: string
  roadTrunkCase: string
  roadMotFill: string
  roadMotCase: string
  bridgeCaseBoost: string
  tunnelOpacity: number
  railBase: string
  railDash: string
  boundaryCountry: string
  boundaryState: string
  boundaryCounty: string
  labelCity: string
  labelTown: string
  labelSuburb: string
  labelNeighborhood: string
  labelRoadMajor: string
  labelRoadMinor: string
  labelPoiLandmark: string
  labelPoiPark: string
  labelPoiTransit: string
  labelHalo: string
  labelHaloStrong: string
  lightColor: string
}

const LIGHT_EXPLORE: Palette = {
  background: '#f5f4ef',
  residential: '#efeee9',
  commercial: '#eae9e4',
  industrial: '#e6e4de',
  campus: '#ede8da',
  hospital: '#f1e4e3',
  pedestrian: '#eae6dc',
  cemetery: '#dce6d4',
  stadium: '#d7e6cb',
  woods: '#bedab0',
  park: '#cee4be',
  grass: '#daebd0',
  pitch: '#c9e2b6',
  pitchOutline: '#b5d2a1',
  scrub: '#dfe5d1',
  water: '#9ed0ee',
  waterShadow: '#88c1e4',
  waterShoreline: '#7bb5da',
  waterway: '#8fc5e7',
  waterLabel: '#2c6f9b',
  waterLabelHalo: '#d9edf9',
  aeroway: '#e0dfd9',
  aerowayCenter: '#c9c8c0',
  buildingFlat: '#e6e4de',
  buildingFlatOutline: '#d8d5cd',
  building3DLow: '#edeae3',
  building3DMid: '#e4e0d8',
  building3DHigh: '#d9d4cb',
  building3DTall: '#cfc9bf',
  building3DOpacity: 0.92,
  roadPath: '#cfcac0',
  roadMinorFill: '#ffffff',
  roadMinorCase: '#dfddd7',
  roadServiceFill: '#faf9f6',
  roadServiceCase: '#e5e3dd',
  roadSecFill: '#ffffff',
  roadSecCase: '#d7d5ce',
  roadPriFill: '#fdf6dd',
  roadPriCase: '#dccca5',
  roadTrunkFill: '#f7dfa0',
  roadTrunkCase: '#d7b86f',
  roadMotFill: '#f3cb74',
  roadMotCase: '#ce9e47',
  bridgeCaseBoost: '#c4c1b8',
  tunnelOpacity: 0.58,
  railBase: '#c6c3ba',
  railDash: '#f5f4ef',
  boundaryCountry: '#a2a7ad',
  boundaryState: '#babdc1',
  boundaryCounty: '#d1d2cf',
  labelCity: '#252b31',
  labelTown: '#3b434b',
  labelSuburb: '#525b63',
  labelNeighborhood: '#667079',
  labelRoadMajor: '#4a4332',
  labelRoadMinor: '#555d65',
  labelPoiLandmark: '#68594e',
  labelPoiPark: '#3d6f3d',
  labelPoiTransit: '#255a8a',
  labelHalo: 'rgba(255, 254, 251, 0.9)',
  labelHaloStrong: 'rgba(255, 254, 251, 0.96)',
  lightColor: '#fffaf0',
}

const LIGHT_TRANSIT: Palette = {
  ...LIGHT_EXPLORE,
  background: '#f2f2ee',
  residential: '#ededeb',
  commercial: '#e9e9e6',
  industrial: '#e6e6e2',
  campus: '#eceae2',
  hospital: '#efe7e6',
  woods: '#d3e1cb',
  park: '#dce7d4',
  grass: '#e3ecdd',
  pitch: '#d8e5ce',
  pitchOutline: '#c8d6bd',
  scrub: '#e4e7dc',
  water: '#bed9ea',
  waterShadow: '#b0cfe2',
  waterShoreline: '#a1c2d8',
  waterway: '#b2d1e4',
  waterLabel: '#4f7a96',
  roadPriFill: '#faf8f1',
  roadPriCase: '#dedbd2',
  roadTrunkFill: '#f5eed8',
  roadTrunkCase: '#dcd2b8',
  roadMotFill: '#f2e3bd',
  roadMotCase: '#d4be8e',
  building3DLow: '#ecebe7',
  building3DMid: '#e6e5e0',
  building3DHigh: '#dedcd6',
  building3DTall: '#d6d4cd',
  building3DOpacity: 0.78,
  labelCity: '#394149',
  labelTown: '#525b63',
  labelSuburb: '#6c757e',
  labelNeighborhood: '#7f8890',
  labelRoadMajor: '#5d5c55',
  labelRoadMinor: '#737980',
  labelPoiLandmark: '#7d7873',
  labelPoiPark: '#5b7a5b',
}

const DARK_EXPLORE: Palette = {
  background: '#13181e',
  residential: '#171d25',
  commercial: '#1a2029',
  industrial: '#181e26',
  campus: '#1b2026',
  hospital: '#211c22',
  pedestrian: '#1c232d',
  cemetery: '#16231e',
  stadium: '#182a23',
  woods: '#162a21',
  park: '#193026',
  grass: '#1c352a',
  pitch: '#1d3a2c',
  pitchOutline: '#274c3a',
  scrub: '#182420',
  water: '#112d46',
  waterShadow: '#0d253b',
  waterShoreline: '#1f496c',
  waterway: '#163856',
  waterLabel: '#6ea8d4',
  waterLabelHalo: '#0e2438',
  aeroway: '#1f2630',
  aerowayCenter: '#333d4b',
  buildingFlat: '#212934',
  buildingFlatOutline: '#2e3948',
  building3DLow: '#232c38',
  building3DMid: '#2c3747',
  building3DHigh: '#364356',
  building3DTall: '#435268',
  building3DOpacity: 0.92,
  roadPath: '#2c3542',
  roadMinorFill: '#242c37',
  roadMinorCase: '#161c24',
  roadServiceFill: '#1f2630',
  roadServiceCase: '#141920',
  roadSecFill: '#2e3846',
  roadSecCase: '#19202a',
  roadPriFill: '#3b4553',
  roadPriCase: '#1b222c',
  roadTrunkFill: '#4d4635',
  roadTrunkCase: '#22211d',
  roadMotFill: '#5d5034',
  roadMotCase: '#272219',
  bridgeCaseBoost: '#0e1319',
  tunnelOpacity: 0.55,
  railBase: '#2f3947',
  railDash: '#13181e',
  boundaryCountry: '#525f70',
  boundaryState: '#3b4654',
  boundaryCounty: '#2a3340',
  labelCity: '#e4eaf0',
  labelTown: '#c3cdd7',
  labelSuburb: '#9ba8b5',
  labelNeighborhood: '#7e8c9b',
  labelRoadMajor: '#d5cdb8',
  labelRoadMinor: '#9aa6b4',
  labelPoiLandmark: '#b9aea2',
  labelPoiPark: '#7bb588',
  labelPoiTransit: '#7fb8e8',
  labelHalo: 'rgba(16, 21, 28, 0.88)',
  labelHaloStrong: 'rgba(14, 19, 25, 0.95)',
  lightColor: '#d7e4f5',
}

const DARK_TRANSIT: Palette = {
  ...DARK_EXPLORE,
  background: '#11161c',
  residential: '#141a21',
  commercial: '#171d25',
  woods: '#13241d',
  park: '#152920',
  grass: '#182e24',
  water: '#0f273d',
  waterShoreline: '#1a3c59',
  roadPriFill: '#2f3845',
  roadTrunkFill: '#383d46',
  roadTrunkCase: '#1a1f26',
  roadMotFill: '#40444c',
  roadMotCase: '#1d2128',
  building3DOpacity: 0.72,
  labelCity: '#cdd5de',
  labelTown: '#a4b0bc',
  labelSuburb: '#7f8c99',
  labelNeighborhood: '#65727f',
  labelRoadMajor: '#adb6c0',
  labelRoadMinor: '#7d8895',
}

function paletteFor(isDark: boolean, preset: MapLayerPreset): Palette {
  if (preset === 'transit') return isDark ? DARK_TRANSIT : LIGHT_TRANSIT
  return isDark ? DARK_EXPLORE : LIGHT_EXPLORE
}

export function getCartographicSky(isDark: boolean, preset: MapLayerPreset): SkySpecification {
  if (preset === 'satellite') {
    return isDark
      ? {
          'sky-color': '#0b1420',
          'horizon-color': '#1d2c3f',
          'fog-color': '#141e2c',
          'sky-horizon-blend': 0.7,
          'horizon-fog-blend': 0.65,
          'fog-ground-blend': 0.3,
          'atmosphere-blend': 0.75,
        }
      : {
          'sky-color': '#7ab3e8',
          'horizon-color': '#dceaf5',
          'fog-color': '#e1ecf4',
          'sky-horizon-blend': 0.72,
          'horizon-fog-blend': 0.7,
          'fog-ground-blend': 0.35,
          'atmosphere-blend': 0.8,
        }
  }
  return isDark
    ? {
        'sky-color': '#0d141e',
        'horizon-color': '#1e2836',
        'fog-color': '#161c24',
        'sky-horizon-blend': 0.65,
        'horizon-fog-blend': 0.7,
        'fog-ground-blend': 0.45,
        'atmosphere-blend': 0.75,
      }
    : {
        'sky-color': '#8fc0ea',
        'horizon-color': '#e8f0f4',
        'fog-color': '#eeefe9',
        'sky-horizon-blend': 0.65,
        'horizon-fog-blend': 0.72,
        'fog-ground-blend': 0.5,
        'atmosphere-blend': 0.7,
      }
}

export function getCartographicLight(isDark: boolean): LightSpecification {
  return {
    anchor: 'viewport',
    color: isDark ? '#dce8f7' : '#fffbf2',
    intensity: isDark ? 0.5 : 0.44,
    position: [1.3, 215, 38],
  }
}

function expWidth(stops: [number, number][], base = 1.45) {
  return ['interpolate', ['exponential', base], ['zoom'], ...stops.flat()] as never
}

function buildingHeightExpr() {
  return [
    'case',
    ['all', ['has', 'height'], ['>', ['to-number', ['coalesce', ['get', 'height'], 0]], 0]],
    ['min', ['to-number', ['get', 'height']], 220],
    ['==', ['get', 'kind_detail'], 'roof'],
    4.5,
    ['==', ['get', 'kind_detail'], 'porch'],
    3.5,
    ['==', ['get', 'kind_detail'], 'church'],
    18,
    ['==', ['get', 'kind'], 'building_part'],
    14,
    // Subtle realistic Bengaluru low-rise fallback (2–3 storeys) so neighborhoods have urban texture
    7.5,
  ]
}

function buildingMinHeightExpr() {
  return [
    'case',
    ['has', 'min_height'],
    ['max', 0, ['to-number', ['coalesce', ['get', 'min_height'], 0]]],
    0,
  ]
}

/**
 * Transforms CARTO's flat Positron / Dark Matter style into an Apple Maps-inspired cartographic
 * style using the exact same vector tiles, glyphs, and sprite sheet.
 */
export function buildCartographicStyle(
  baseStyle: StyleSpecification,
  options: CartographicOptions,
): StyleSpecification {
  const { isDark, preset, show3DBuildings, showLabels } = options
  const sourceNames = Object.keys(baseStyle.sources ?? {})
  if (sourceNames.length === 0) {
    return baseStyle
  }
  const p = paletteFor(isDark, preset)
  const source = baseStyle.sources.protomaps ? 'protomaps' : sourceNames[0]!
  const isSatellite = preset === 'satellite' && Boolean(SATELLITE_TILES)
  const labelVisibility: 'visible' | 'none' = showLabels ? 'visible' : 'none'

  // Clone layers gently and rewrite colors, widths, typography, and hierarchy
  const layers: LayerSpecification[] = []

  const addRoadCaseWidths: Record<string, [number, number][]> = {
    service: [
      [14, 1.4],
      [15, 2.4],
      [16, 4.2],
      [17, 7.6],
      [18, 11.5],
    ],
    minor: [
      [12, 0.7],
      [13, 1.2],
      [14, 2.4],
      [15, 4.2],
      [16, 6.8],
      [17, 11.5],
      [18, 16.5],
    ],
    sec: [
      [10, 0.7],
      [11, 1.2],
      [12, 2.0],
      [13, 3.4],
      [14, 5.2],
      [15, 7.8],
      [16, 11.4],
      [17, 16.2],
      [18, 22],
    ],
    pri: [
      [7, 0.6],
      [9, 1.2],
      [11, 2.4],
      [12, 3.4],
      [13, 4.8],
      [14, 7.0],
      [15, 10.2],
      [16, 14.0],
      [17, 19.0],
      [18, 25],
    ],
    trunk: [
      [6, 0.7],
      [9, 1.6],
      [11, 3.0],
      [12, 4.2],
      [13, 5.8],
      [14, 8.2],
      [15, 11.6],
      [16, 15.6],
      [17, 21.0],
      [18, 27.5],
    ],
    mot: [
      [6, 0.8],
      [9, 2.0],
      [11, 3.4],
      [12, 4.8],
      [13, 6.6],
      [14, 9.2],
      [15, 12.8],
      [16, 17.2],
      [17, 23.0],
      [18, 30.5],
    ],
    ramp: [
      [12, 1.8],
      [13, 2.6],
      [14, 4.0],
      [15, 5.8],
      [16, 8.2],
      [17, 11.5],
      [18, 15.5],
    ],
  }

  const addRoadFillWidths: Record<string, [number, number][]> = {
    service: [
      [14, 0.7],
      [15, 1.3],
      [16, 2.8],
      [17, 5.8],
      [18, 9.3],
    ],
    minor: [
      [13, 0.6],
      [14, 1.4],
      [15, 2.8],
      [16, 5.0],
      [17, 9.3],
      [18, 14.1],
    ],
    sec: [
      [11, 0.6],
      [12, 1.2],
      [13, 2.2],
      [14, 3.6],
      [15, 5.8],
      [16, 9.0],
      [17, 13.6],
      [18, 19.2],
    ],
    pri: [
      [9, 0.6],
      [11, 1.4],
      [12, 2.2],
      [13, 3.4],
      [14, 5.2],
      [15, 8.0],
      [16, 11.6],
      [17, 16.4],
      [18, 22.0],
    ],
    trunk: [
      [9, 0.8],
      [11, 1.8],
      [12, 2.8],
      [13, 4.2],
      [14, 6.2],
      [15, 9.2],
      [16, 13.0],
      [17, 18.2],
      [18, 24.4],
    ],
    mot: [
      [9, 1.1],
      [11, 2.2],
      [12, 3.4],
      [13, 4.8],
      [14, 7.0],
      [15, 10.2],
      [16, 14.4],
      [17, 20.0],
      [18, 27.0],
    ],
    ramp: [
      [12, 1.0],
      [13, 1.6],
      [14, 2.6],
      [15, 4.2],
      [16, 6.4],
      [17, 9.5],
      [18, 13.1],
    ],
  }

  const roadColors = (cls: string, isCase: boolean, isBridge: boolean) => {
    if (isCase) {
      if (isBridge) return p.bridgeCaseBoost
      if (cls === 'mot') return p.roadMotCase
      if (cls === 'trunk') return p.roadTrunkCase
      if (cls === 'pri') return p.roadPriCase
      if (cls === 'sec') return p.roadSecCase
      if (cls === 'service') return p.roadServiceCase
      return p.roadMinorCase
    }
    if (cls === 'mot') return p.roadMotFill
    if (cls === 'trunk') return p.roadTrunkFill
    if (cls === 'pri') return p.roadPriFill
    if (cls === 'sec') return p.roadSecFill
    if (cls === 'service') return p.roadServiceFill
    return p.roadMinorFill
  }

  const extraLanduseLayers: FillLayerSpecification[] = [
    {
      id: MAP_LANDUSE_COMMERCIAL_LAYER_ID,
      type: 'fill',
      source,
      'source-layer': 'landuse',
      minzoom: 11,
      filter: ['==', ['get', 'kind'], 'commercial'],
      layout: { visibility: isSatellite ? 'none' : 'visible' },
      paint: { 'fill-color': p.commercial, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 11, 0.35, 14, 0.72] },
    },
    {
      id: MAP_LANDUSE_INDUSTRIAL_LAYER_ID,
      type: 'fill',
      source,
      'source-layer': 'landuse',
      minzoom: 11,
      filter: ['in', ['get', 'kind'], ['literal', ['industrial', 'military']]],
      layout: { visibility: isSatellite ? 'none' : 'visible' },
      paint: { 'fill-color': p.industrial, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 11, 0.4, 14, 0.72] },
    },
    {
      id: MAP_LANDUSE_CAMPUS_LAYER_ID,
      type: 'fill',
      source,
      'source-layer': 'landuse',
      minzoom: 11.5,
      filter: ['in', ['get', 'kind'], ['literal', ['university', 'college', 'school', 'kindergarten']]],
      layout: { visibility: isSatellite ? 'none' : 'visible' },
      paint: { 'fill-color': p.campus, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 11.5, 0.45, 14, 0.86] },
    },
    {
      id: MAP_LANDUSE_HOSPITAL_LAYER_ID,
      type: 'fill',
      source,
      'source-layer': 'landuse',
      minzoom: 12,
      filter: ['==', ['get', 'kind'], 'hospital'],
      layout: { visibility: isSatellite ? 'none' : 'visible' },
      paint: { 'fill-color': p.hospital, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0.5, 14, 0.9] },
    },
    {
      id: MAP_LANDUSE_PEDESTRIAN_LAYER_ID,
      type: 'fill',
      source,
      'source-layer': 'landuse',
      minzoom: 13.5,
      filter: ['==', ['get', 'kind'], 'pedestrian'],
      layout: { visibility: isSatellite ? 'none' : 'visible' },
      paint: { 'fill-color': p.pedestrian, 'fill-opacity': 0.9 },
    },
    {
      id: MAP_LANDUSE_SCRUB_LAYER_ID,
      type: 'fill',
      source,
      'source-layer': 'landuse',
      minzoom: 10,
      filter: ['in', ['get', 'kind'], ['literal', ['scrub', 'heath', 'bare_rock', 'meadow']]],
      layout: { visibility: isSatellite ? 'none' : 'visible' },
      paint: { 'fill-color': p.scrub, 'fill-opacity': 0.85 },
    },
    {
      id: MAP_LANDUSE_WOODS_LAYER_ID,
      type: 'fill',
      source,
      'source-layer': 'landuse',
      minzoom: 8,
      filter: ['in', ['get', 'kind'], ['literal', ['wood', 'forest']]],
      layout: { visibility: isSatellite ? 'none' : 'visible' },
      paint: { 'fill-color': p.woods, 'fill-opacity': 0.92 },
    },
    {
      id: MAP_LANDUSE_PITCH_LAYER_ID,
      type: 'fill',
      source,
      'source-layer': 'landuse',
      minzoom: 13.5,
      filter: ['in', ['get', 'kind'], ['literal', ['pitch', 'playground', 'golf_course', 'dog_park']]],
      layout: { visibility: isSatellite ? 'none' : 'visible' },
      paint: {
        'fill-color': p.pitch,
        'fill-outline-color': p.pitchOutline,
        'fill-opacity': 0.92,
      },
    },
  ]

  const railLayers: LineLayerSpecification[] = [
    {
      id: MAP_RAIL_BASE_LAYER_ID,
      type: 'line',
      source,
      'source-layer': 'roads',
      minzoom: 11,
      filter: ['all', ['==', ['get', 'kind'], 'rail'], ['!=', ['get', 'kind_detail'], 'subway'], ['!=', ['get', 'is_tunnel'], true]],
      layout: { 'line-cap': 'round', 'line-join': 'round', visibility: isSatellite ? 'none' : 'visible' },
      paint: {
        'line-color': p.railBase,
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.8, 15, 1.8, 18, 2.8],
        'line-opacity': 0.72,
      },
    },
    {
      id: MAP_RAIL_DASH_LAYER_ID,
      type: 'line',
      source,
      'source-layer': 'roads',
      minzoom: 12,
      filter: ['all', ['==', ['get', 'kind'], 'rail'], ['!=', ['get', 'kind_detail'], 'subway'], ['!=', ['get', 'is_tunnel'], true]],
      layout: { 'line-cap': 'butt', 'line-join': 'round', visibility: isSatellite ? 'none' : 'visible' },
      paint: {
        'line-color': p.railDash,
        'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.6, 15, 1.0, 18, 1.6],
        'line-dasharray': [3.2, 3.2],
        'line-opacity': 0.9,
      },
    },
  ]

  const waterShorelineLayer: LineLayerSpecification = {
    id: MAP_WATER_SHORELINE_LAYER_ID,
    type: 'line',
    source,
    'source-layer': 'water',
    minzoom: 10,
    filter: ['==', ['geometry-type'], 'Polygon'],
    layout: { visibility: isSatellite ? 'none' : 'visible' },
    paint: {
      'line-color': p.waterShoreline,
      'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.5, 14, 1.0, 17, 1.5],
      'line-opacity': 0.85,
    },
  }

  const building3DLayer: FillExtrusionLayerSpecification = {
    id: MAP_BUILDING_3D_LAYER_ID,
    type: 'fill-extrusion',
    source,
    'source-layer': 'buildings',
    minzoom: 14.0,
    filter: ['>=', ['coalesce', ['get', 'layer'], 0], 0],
    layout: {
      visibility: show3DBuildings && !isSatellite ? 'visible' : 'none',
    },
    paint: {
      'fill-extrusion-color': [
        'interpolate',
        ['linear'],
        ['coalesce', ['to-number', ['get', 'height']], 7.5],
        0,
        p.building3DLow,
        14,
        p.building3DMid,
        32,
        p.building3DHigh,
        65,
        p.building3DTall,
      ],
      'fill-extrusion-height': [
        'interpolate',
        ['linear'],
        ['zoom'],
        14.0,
        0,
        15.0,
        buildingHeightExpr(),
      ] as never,
      'fill-extrusion-base': [
        'interpolate',
        ['linear'],
        ['zoom'],
        14.0,
        0,
        15.0,
        buildingMinHeightExpr(),
      ] as never,
      'fill-extrusion-opacity': [
        'interpolate',
        ['linear'],
        ['zoom'],
        14.0,
        0,
        14.8,
        p.building3DOpacity,
      ],
      'fill-extrusion-vertical-gradient': true,
    },
  }

  const poiTransitLayer: SymbolLayerSpecification = {
    id: MAP_POI_TRANSIT_LAYER_ID,
    type: 'symbol',
    source,
    'source-layer': 'pois',
    minzoom: 13.5,
    filter: ['all', ['has', 'name'], ['==', ['get', 'kind'], 'station']],
    layout: {
      visibility: labelVisibility,
      'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
      'text-font': FONT_SEMIBOLD,
      'text-size': ['interpolate', ['linear'], ['zoom'], 13.5, 10, 16, 11.5],
      'text-max-width': 9,
      'text-optional': true,
      'text-padding': 4,
      'symbol-sort-key': 5,
    },
    paint: {
      'text-color': isSatellite ? '#f0f7ff' : p.labelPoiTransit,
      'text-halo-color': isSatellite ? 'rgba(12, 22, 34, 0.92)' : p.labelHaloStrong,
      'text-halo-width': 1.8,
      'text-halo-blur': 0.5,
    },
  }

  const poiLandmarkLayer: SymbolLayerSpecification = {
    id: MAP_POI_LANDMARK_LAYER_ID,
    type: 'symbol',
    source,
    'source-layer': 'pois',
    minzoom: 14.0,
    filter: [
      'all',
      ['has', 'name'],
      [
        'in',
        ['get', 'kind'],
        [
          'literal',
          [
            'museum',
            'attraction',
            'hospital',
            'university',
            'college',
            'library',
            'theatre',
            'arts_centre',
            'courthouse',
            'stadium',
          ],
        ],
      ],
    ],
    layout: {
      visibility: labelVisibility,
      'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
      'text-font': FONT_MEDIUM,
      'text-size': ['interpolate', ['linear'], ['zoom'], 14, 9.5, 16.5, 11],
      'text-max-width': 10,
      'text-optional': true,
      'text-padding': 5,
      'symbol-sort-key': [
        'match',
        ['get', 'kind'],
        ['museum', 'attraction', 'stadium'],
        10,
        ['hospital', 'university'],
        15,
        25,
      ],
    },
    paint: {
      'text-color': isSatellite ? '#f4f0e8' : p.labelPoiLandmark,
      'text-halo-color': isSatellite ? 'rgba(16, 20, 26, 0.9)' : p.labelHaloStrong,
      'text-halo-width': 1.6,
      'text-halo-blur': 0.4,
    },
  }

  let insertedExtraLanduse = false
  let insertedRail = false
  let insertedSatellite = false

  for (const raw of baseStyle.layers) {
    const id = raw.id
    const layer = structuredClone(raw)

    // Skip obsolete flat fake-3D building roof shadow
    if (id === 'building-top' || id === 'housenumber') {
      continue
    }

    // Background & optional Satellite raster basemap right above background
    if (id === 'background' && layer.type === 'background') {
      layer.paint = { ...(layer.paint ?? {}), 'background-color': isSatellite ? '#13191d' : p.background }
      layers.push(layer)
      if (!insertedSatellite && SATELLITE_TILES) {
        insertedSatellite = true
        layers.push({
          id: MAP_SATELLITE_LAYER_ID,
          type: 'raster',
          source: MAP_SATELLITE_SOURCE_ID,
          layout: { visibility: isSatellite ? 'visible' : 'none' },
          paint: {
            'raster-fade-duration': 150,
            'raster-brightness-max': isDark ? 0.68 : 0.98,
            'raster-saturation': isDark ? -0.18 : 0.04,
            'raster-contrast': isDark ? 0.08 : 0.04,
          },
        })
      }
      continue
    }

    // Landuse & parks hierarchy
    if (id === 'landuse_residential' && layer.type === 'fill') {
      layer.layout = { ...(layer.layout ?? {}), visibility: isSatellite ? 'none' : 'visible' }
      layer.paint = { 'fill-color': p.residential, 'fill-opacity': 0.9 }
      layers.push(layer)
      if (!insertedExtraLanduse) {
        insertedExtraLanduse = true
        layers.push(...extraLanduseLayers)
      }
      continue
    }

    if (id === 'landcover' && layer.type === 'fill') {
      layer.layout = { ...(layer.layout ?? {}), visibility: isSatellite ? 'none' : 'visible' }
      layer.filter = [
        'in',
        ['get', 'kind'],
        ['literal', ['grass', 'park', 'garden', 'recreation_ground', 'village_green', 'allotments']],
      ]
      layer.paint = {
        'fill-color': [
          'match',
          ['get', 'kind'],
          ['park', 'garden', 'allotments'],
          p.park,
          p.grass,
        ],
        'fill-opacity': 0.92,
      }
      layers.push(layer)
      continue
    }

    if ((id === 'park_national_park' || id === 'park_nature_reserve') && layer.type === 'fill') {
      layer.layout = { ...(layer.layout ?? {}), visibility: isSatellite ? 'none' : 'visible' }
      layer.paint = {
        'fill-color': p.woods,
        'fill-opacity': id === 'park_national_park' ? 0.62 : 0.72,
      }
      layers.push(layer)
      continue
    }

    if (id === 'landuse' && layer.type === 'fill') {
      layer.layout = { ...(layer.layout ?? {}), visibility: isSatellite ? 'none' : 'visible' }
      layer.paint = {
        'fill-color': ['match', ['get', 'kind'], 'cemetery', p.cemetery, p.stadium],
        'fill-opacity': 0.9,
      }
      layers.push(layer)
      continue
    }

    // Water bodies & crisp shoreline
    if (id === 'water' && layer.type === 'fill') {
      layer.layout = { ...(layer.layout ?? {}), visibility: isSatellite ? 'none' : 'visible' }
      layer.paint = { 'fill-color': p.water }
      layers.push(layer)
      layers.push(waterShorelineLayer)
      continue
    }
    if (id === 'water_shadow' && layer.type === 'fill') {
      layer.layout = { ...(layer.layout ?? {}), visibility: isSatellite ? 'none' : 'visible' }
      layer.paint = { 'fill-color': p.waterShadow, 'fill-opacity': 0.3 }
      layers.push(layer)
      continue
    }
    if (id === 'waterway' && layer.type === 'line') {
      layer.layout = { ...(layer.layout ?? {}), visibility: isSatellite ? 'none' : 'visible' }
      layer.paint = {
        'line-color': p.waterway,
        'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.7, 13, 1.5, 16, 3.0, 18, 4.5],
      }
      layers.push(layer)
      continue
    }

    // Aeroway
    if ((id === 'aeroway-runway' || id === 'aeroway-taxiway') && layer.type === 'line') {
      layer.layout = { ...(layer.layout ?? {}), visibility: isSatellite ? 'none' : 'visible' }
      layer.paint = {
        'line-color': id === 'aeroway-runway' ? p.aerowayCenter : p.aeroway,
        'line-width':
          id === 'aeroway-runway'
            ? expWidth([
                [12, 2.5],
                [15, 12],
                [17, 26],
              ])
            : expWidth([
                [13, 1],
                [15, 4],
                [17, 8],
              ]),
      }
      layers.push(layer)
      continue
    }

    // Boundaries
    if (id.startsWith('boundary_') && layer.type === 'line') {
      const color = id.includes('country')
        ? p.boundaryCountry
        : id.includes('state')
          ? p.boundaryState
          : p.boundaryCounty
      layer.paint = {
        ...(layer.paint ?? {}),
        'line-color': color,
        'line-opacity': isSatellite ? 0.65 : id.includes('county') ? 0.45 : 0.72,
      }
      layers.push(layer)
      continue
    }

    // Roads, bridges & tunnels (properly proportioned casings > fills, rounded joins/caps)
    if (
      (id.startsWith('road_') || id.startsWith('bridge_') || id.startsWith('tunnel_')) &&
      layer.type === 'line'
    ) {
      if (id === 'road_path' || id === 'road_path_areas' || id === 'bridge_path' || id === 'tunnel_path') {
        layer.layout = {
          ...(layer.layout ?? {}),
          'line-cap': 'round',
          'line-join': 'round',
          visibility: isSatellite ? 'none' : 'visible',
        }
        layer.paint = {
          'line-color': p.roadPath,
          'line-width': ['interpolate', ['linear'], ['zoom'], 15, 0.7, 16.5, 1.3, 18, 2.4],
          'line-dasharray': [2.2, 2.2],
          'line-opacity': id.startsWith('tunnel_') ? 0.4 : 0.75,
        }
        layers.push(layer)
        continue
      }

      const isTunnel = id.startsWith('tunnel_')
      const isBridge = id.startsWith('bridge_')
      const isCase = id.includes('_case')
      const isRamp = id.includes('_ramp')
      const cls = id.includes('_mot_')
        ? 'mot'
        : id.includes('_trunk_')
          ? 'trunk'
          : id.includes('_pri_')
            ? 'pri'
            : id.includes('_sec_')
              ? 'sec'
              : id.includes('_service_')
                ? 'service'
                : 'minor'

      const widthKey = isRamp ? 'ramp' : cls
      const widths = isCase ? addRoadCaseWidths[widthKey]! : addRoadFillWidths[widthKey]!

      layer.layout = {
        ...(layer.layout ?? {}),
        'line-cap': isCase ? 'round' : 'round',
        'line-join': 'round',
        visibility: isSatellite && isCase && !isBridge ? 'none' : 'visible',
      }
      layer.paint = {
        'line-color': isSatellite && !isCase ? (isDark ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.52)') : roadColors(cls, isCase, isBridge),
        'line-width': isSatellite && !isCase
          ? expWidth(widths.map(([z, w]) => [z, Math.max(0.7, w * 0.6)]))
          : expWidth(widths),
        'line-opacity': isTunnel
          ? p.tunnelOpacity
          : isSatellite
            ? cls === 'minor' || cls === 'service'
              ? 0.45
              : 0.72
            : 1,
      }
      if (isTunnel && isCase) {
        layer.paint['line-dasharray'] = [2, 1.5]
      }
      if (id === 'road_minor_fill' || id === 'bridge_minor_fill') {
        layer.minzoom = 13.5
      }
      if (id === 'road_sec_fill_noramp' || id === 'bridge_sec_fill') {
        layer.minzoom = 11.5
      }
      layers.push(layer)

      // Place railway overlay gently after tunnel layers / before bridges
      if (!insertedRail && id === 'road_mot_fill_noramp') {
        insertedRail = true
        layers.push(...railLayers)
      }
      continue
    }

    // Flat building footprints (fade softly under 3D extrusions at z14.3+)
    if (id === 'building' && layer.type === 'fill') {
      layer.minzoom = 13
      layer.layout = { ...(layer.layout ?? {}), visibility: isSatellite ? 'none' : 'visible' }
      layer.paint = {
        'fill-color': p.buildingFlat,
        'fill-outline-color': p.buildingFlatOutline,
        'fill-antialias': true,
        'fill-opacity': show3DBuildings
          ? ['interpolate', ['linear'], ['zoom'], 13, 0.55, 14.0, 0.85, 14.8, 0.25]
          : ['interpolate', ['linear'], ['zoom'], 13, 0.55, 14.5, 0.9],
      }
      layers.push(layer)
      layers.push(building3DLayer)
      continue
    }

    // Typography & Label hierarchy
    if (layer.type === 'symbol') {
      const sym = layer as SymbolLayerSpecification
      sym.layout = { ...(sym.layout ?? {}), visibility: labelVisibility }
      sym.paint = { ...(sym.paint ?? {}) }

      if (id.startsWith('watername_') || id === 'waterway_label') {
        sym.layout['text-font'] = FONT_ITALIC
        sym.layout['text-field'] = ['coalesce', ['get', 'name:en'], ['get', 'name']]
        sym.paint['text-color'] = isSatellite ? '#cfe9ff' : p.waterLabel
        sym.paint['text-halo-color'] = isSatellite ? 'rgba(10, 26, 44, 0.85)' : p.waterLabelHalo
        sym.paint['text-halo-width'] = 1.6
        layers.push(sym)
        continue
      }

      if (id.startsWith('place_')) {
        const isCity = id.includes('city_r')
        const isTown = id.includes('town') || id.includes('village')
        const isSuburb = id.includes('suburb')
        const isHamlet = id.includes('hamlet')
        sym.layout['text-field'] = ['coalesce', ['get', 'name:en'], ['get', 'name']]
        sym.layout['text-padding'] = 5
        sym.paint['text-halo-color'] = isSatellite ? 'rgba(14, 18, 24, 0.9)' : p.labelHaloStrong
        sym.paint['text-halo-width'] = isCity ? 2.2 : 1.8
        sym.paint['text-halo-blur'] = 0.6

        if (isCity) {
          sym.layout['text-font'] = FONT_SEMIBOLD
          sym.layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 8, 13, 12, 16.5, 14, 18]
          sym.layout['text-letter-spacing'] = 0.06
          sym.layout['text-transform'] = 'none'
          sym.layout['symbol-sort-key'] = 1
          sym.paint['text-color'] = isSatellite ? '#ffffff' : p.labelCity
        } else if (isTown) {
          sym.layout['text-font'] = FONT_SEMIBOLD
          sym.layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 9, 10.5, 13, 13.5]
          sym.layout['text-letter-spacing'] = 0.02
          sym.paint['text-color'] = isSatellite ? '#f4f6f9' : p.labelTown
        } else if (isSuburb) {
          sym.minzoom = 11.2
          sym.maxzoom = 16.5
          sym.layout['text-font'] = FONT_MEDIUM
          sym.layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 11.2, 10.5, 14, 12.5, 16, 13.5]
          sym.layout['text-letter-spacing'] = 0.05
          sym.layout['text-transform'] = 'uppercase'
          sym.layout['symbol-sort-key'] = 8
          sym.paint['text-color'] = isSatellite ? '#e8edf2' : p.labelSuburb
        } else if (isHamlet) {
          sym.minzoom = 12.8
          sym.maxzoom = 17
          sym.layout['text-font'] = FONT_MEDIUM
          sym.layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 12.8, 9.5, 15, 11]
          sym.layout['text-letter-spacing'] = 0.03
          sym.layout['symbol-sort-key'] = 18
          sym.paint['text-color'] = isSatellite ? '#dce2e8' : p.labelNeighborhood
        } else if (id.includes('country') || id.includes('state')) {
          sym.layout['text-font'] = FONT_SEMIBOLD
          sym.paint['text-color'] = isSatellite ? '#eef2f6' : p.labelSuburb
        }
        layers.push(sym)
        continue
      }

      if (id.startsWith('roadname_')) {
        const isMajor = id === 'roadname_major' || id === 'roadname_pri'
        sym.layout['text-field'] = ['coalesce', ['get', 'name:en'], ['get', 'name']]
        sym.layout['text-font'] = isMajor ? FONT_SEMIBOLD : FONT_MEDIUM
        sym.layout['text-size'] =
          id === 'roadname_major'
            ? ['interpolate', ['linear'], ['zoom'], 12, 10.5, 16, 12.5]
            : id === 'roadname_pri'
              ? ['interpolate', ['linear'], ['zoom'], 13, 10, 16, 12]
              : id === 'roadname_sec'
                ? ['interpolate', ['linear'], ['zoom'], 14, 9.5, 17, 11.5]
                : ['interpolate', ['linear'], ['zoom'], 15, 9, 18, 11]
        sym.layout['text-padding'] = 4
        sym.layout['text-pitch-alignment'] = 'auto'
        sym.layout['symbol-spacing'] = isMajor ? 280 : 220
        sym.paint['text-color'] = isSatellite
          ? '#f8f9fb'
          : isMajor
            ? p.labelRoadMajor
            : p.labelRoadMinor
        sym.paint['text-halo-color'] = isSatellite ? 'rgba(14, 18, 24, 0.9)' : p.labelHaloStrong
        sym.paint['text-halo-width'] = 1.9
        sym.paint['text-halo-blur'] = 0.4
        if (id === 'roadname_minor') sym.minzoom = 15.2
        layers.push(sym)
        continue
      }

      if (id === 'poi_park' || id === 'poi_stadium') {
        sym.minzoom = id === 'poi_park' ? 13.8 : 13.2
        sym.layout['text-field'] = ['coalesce', ['get', 'name:en'], ['get', 'name']]
        sym.layout['text-font'] = FONT_MEDIUM
        sym.layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 13.5, 10, 16, 11.5]
        sym.layout['text-optional'] = true
        sym.layout['text-padding'] = 4
        sym.paint['text-color'] = isSatellite
          ? '#d6f0d0'
          : id === 'poi_park'
            ? p.labelPoiPark
            : p.labelPoiLandmark
        sym.paint['text-halo-color'] = isSatellite ? 'rgba(14, 20, 18, 0.9)' : p.labelHaloStrong
        sym.paint['text-halo-width'] = 1.7
        layers.push(sym)
        continue
      }
    }

    layers.push(layer)
  }

  // Add subtle landmark & transit station labels right after existing POI layers
  layers.push(poiLandmarkLayer, poiTransitLayer)

  const sources: StyleSpecification['sources'] = { ...baseStyle.sources }
  if (SATELLITE_TILES) {
    sources[MAP_SATELLITE_SOURCE_ID] = {
      type: 'raster',
      tiles: [SATELLITE_TILES],
      tileSize: 256,
      maxzoom: SATELLITE_MAX_ZOOM,
      attribution: SATELLITE_ATTRIBUTION,
    }
  }

  return {
    ...baseStyle,
    sources,
    layers,
    light: getCartographicLight(isDark),
    sky: getCartographicSky(isDark, preset),
  }
}

/**
 * Updates the already-loaded MapLibre map's cartographic layers in place when switching between
 * Explore, Transit, Satellite, or toggling 3D Buildings / Map Labels — zero WebGL reload!
 */
export function applyCartographicOptions(
  map: MapInstance,
  options: CartographicOptions,
): void {
  const { isDark, preset, show3DBuildings, showLabels } = options
  const p = paletteFor(isDark, preset)
  const isSatellite = preset === 'satellite' && Boolean(map.getLayer(MAP_SATELLITE_LAYER_ID))
  const labelVisibility: 'visible' | 'none' = showLabels ? 'visible' : 'none'

  const setVis = (id: string, visible: boolean) => {
    if (!map.getLayer(id)) return
    map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none')
  }
  const setPaint = (id: string, prop: string, val: unknown) => {
    if (!map.getLayer(id)) return
    map.setPaintProperty(id, prop as never, val as never)
  }

  setPaint('background', 'background-color', isSatellite ? '#13191d' : p.background)
  setVis(MAP_SATELLITE_LAYER_ID, isSatellite)
  if (isSatellite) {
    setPaint(MAP_SATELLITE_LAYER_ID, 'raster-brightness-max', isDark ? 0.68 : 0.98)
    setPaint(MAP_SATELLITE_LAYER_ID, 'raster-saturation', isDark ? -0.18 : 0.04)
    setPaint(MAP_SATELLITE_LAYER_ID, 'raster-contrast', isDark ? 0.08 : 0.04)
  }

  const landIds = [
    'landuse_residential',
    'landcover',
    'park_national_park',
    'park_nature_reserve',
    'landuse',
    'water',
    'water_shadow',
    'waterway',
    MAP_WATER_SHORELINE_LAYER_ID,
    MAP_LANDUSE_COMMERCIAL_LAYER_ID,
    MAP_LANDUSE_INDUSTRIAL_LAYER_ID,
    MAP_LANDUSE_CAMPUS_LAYER_ID,
    MAP_LANDUSE_HOSPITAL_LAYER_ID,
    MAP_LANDUSE_PEDESTRIAN_LAYER_ID,
    MAP_LANDUSE_SCRUB_LAYER_ID,
    MAP_LANDUSE_WOODS_LAYER_ID,
    MAP_LANDUSE_PITCH_LAYER_ID,
    MAP_RAIL_BASE_LAYER_ID,
    MAP_RAIL_DASH_LAYER_ID,
    'aeroway-runway',
    'aeroway-taxiway',
    'building',
  ]
  for (const id of landIds) setVis(id, !isSatellite)

  // Re-tint landcover & water between Explore and Transit
  if (!isSatellite) {
    setPaint('landuse_residential', 'fill-color', p.residential)
    setPaint(MAP_LANDUSE_COMMERCIAL_LAYER_ID, 'fill-color', p.commercial)
    setPaint(MAP_LANDUSE_INDUSTRIAL_LAYER_ID, 'fill-color', p.industrial)
    setPaint(MAP_LANDUSE_CAMPUS_LAYER_ID, 'fill-color', p.campus)
    setPaint(MAP_LANDUSE_HOSPITAL_LAYER_ID, 'fill-color', p.hospital)
    setPaint(MAP_LANDUSE_SCRUB_LAYER_ID, 'fill-color', p.scrub)
    setPaint(MAP_LANDUSE_WOODS_LAYER_ID, 'fill-color', p.woods)
    setPaint(MAP_LANDUSE_PITCH_LAYER_ID, 'fill-color', p.pitch)
    setPaint(MAP_LANDUSE_PITCH_LAYER_ID, 'fill-outline-color', p.pitchOutline)
    setPaint('landcover', 'fill-color', [
      'match',
      ['get', 'kind'],
      ['park', 'garden', 'allotments'],
      p.park,
      p.grass,
    ])
    setPaint('park_national_park', 'fill-color', p.woods)
    setPaint('park_nature_reserve', 'fill-color', p.woods)
    setPaint('water', 'fill-color', p.water)
    setPaint('water_shadow', 'fill-color', p.waterShadow)
    setPaint(MAP_WATER_SHORELINE_LAYER_ID, 'line-color', p.waterShoreline)
    setPaint('waterway', 'line-color', p.waterway)
  }

  // Re-tint 3D buildings palette
  setPaint(MAP_BUILDING_3D_LAYER_ID, 'fill-extrusion-color', [
    'interpolate',
    ['linear'],
    ['coalesce', ['to-number', ['get', 'height']], 7.5],
    0,
    p.building3DLow,
    14,
    p.building3DMid,
    32,
    p.building3DHigh,
    65,
    p.building3DTall,
  ])

  // Update 3D buildings toggle & opacity
  setVis(MAP_BUILDING_3D_LAYER_ID, show3DBuildings && !isSatellite)
  setPaint(MAP_BUILDING_3D_LAYER_ID, 'fill-extrusion-opacity', [
    'interpolate',
    ['linear'],
    ['zoom'],
    14.0,
    0,
    14.8,
    p.building3DOpacity,
  ])
  setPaint(
    'building',
    'fill-opacity',
    show3DBuildings
      ? ['interpolate', ['linear'], ['zoom'], 13, 0.55, 14.0, 0.85, 14.8, 0.25]
      : ['interpolate', ['linear'], ['zoom'], 13, 0.55, 14.5, 0.9],
  )

  // Re-tint roads & update labels
  const styleLayers = map.getStyle()?.layers ?? []
  for (const layer of styleLayers) {
    const id = layer.id
    if (layer.type === 'line' && (id.startsWith('road_') || id.startsWith('bridge_') || id.startsWith('tunnel_'))) {
      if (id.includes('path')) {
        setVis(id, !isSatellite)
        continue
      }
      const isCase = id.includes('_case')
      const isBridge = id.includes('bridge_')
      const isTunnel = id.includes('tunnel_')
      const cls = id.includes('_mot_')
        ? 'mot'
        : id.includes('_trunk_')
          ? 'trunk'
          : id.includes('_pri_')
            ? 'pri'
            : id.includes('_sec_')
              ? 'sec'
              : id.includes('_service_')
                ? 'service'
                : 'minor'
      setVis(id, !(isSatellite && isCase && !isBridge))
      const color = isSatellite && !isCase
        ? isDark
          ? 'rgba(255,255,255,0.28)'
          : 'rgba(255,255,255,0.52)'
        : isCase
          ? isBridge
            ? p.bridgeCaseBoost
            : cls === 'mot'
              ? p.roadMotCase
              : cls === 'trunk'
                ? p.roadTrunkCase
                : cls === 'pri'
                  ? p.roadPriCase
                  : cls === 'sec'
                    ? p.roadSecCase
                    : cls === 'service'
                      ? p.roadServiceCase
                      : p.roadMinorCase
          : cls === 'mot'
            ? p.roadMotFill
            : cls === 'trunk'
              ? p.roadTrunkFill
              : cls === 'pri'
                ? p.roadPriFill
                : cls === 'sec'
                  ? p.roadSecFill
                  : cls === 'service'
                    ? p.roadServiceFill
                    : p.roadMinorFill
      setPaint(id, 'line-color', color)
      setPaint(
        id,
        'line-opacity',
        isTunnel
          ? p.tunnelOpacity
          : isSatellite
            ? cls === 'minor' || cls === 'service'
              ? 0.45
              : 0.72
            : 1,
      )
      continue
    }

    if (layer.type === 'symbol') {
      const isBaseLabel =
        id.startsWith('place_') ||
        id.startsWith('roadname_') ||
        id.startsWith('watername_') ||
        id === 'waterway_label' ||
        id.startsWith('poi_') ||
        id === MAP_POI_TRANSIT_LAYER_ID ||
        id === MAP_POI_LANDMARK_LAYER_ID
      if (!isBaseLabel) continue
      setVis(id, labelVisibility === 'visible')
      const halo = isSatellite ? 'rgba(14, 18, 24, 0.9)' : p.labelHaloStrong
      if (id.startsWith('watername_') || id === 'waterway_label') {
        setPaint(id, 'text-color', isSatellite ? '#cfe9ff' : p.waterLabel)
        setPaint(id, 'text-halo-color', isSatellite ? 'rgba(10, 26, 44, 0.85)' : p.waterLabelHalo)
      } else if (id.startsWith('place_city_r')) {
        setPaint(id, 'text-color', isSatellite ? '#ffffff' : p.labelCity)
        setPaint(id, 'text-halo-color', halo)
      } else if (id.startsWith('place_town') || id.startsWith('place_village')) {
        setPaint(id, 'text-color', isSatellite ? '#f4f6f9' : p.labelTown)
        setPaint(id, 'text-halo-color', halo)
      } else if (id.startsWith('place_suburb')) {
        setPaint(id, 'text-color', isSatellite ? '#e8edf2' : p.labelSuburb)
        setPaint(id, 'text-halo-color', halo)
      } else if (id.startsWith('place_')) {
        setPaint(id, 'text-color', isSatellite ? '#dce2e8' : p.labelNeighborhood)
        setPaint(id, 'text-halo-color', halo)
      } else if (id === 'roadname_major' || id === 'roadname_pri') {
        setPaint(id, 'text-color', isSatellite ? '#f8f9fb' : p.labelRoadMajor)
        setPaint(id, 'text-halo-color', halo)
      } else if (id.startsWith('roadname_')) {
        setPaint(id, 'text-color', isSatellite ? '#eef2f6' : p.labelRoadMinor)
        setPaint(id, 'text-halo-color', halo)
      } else if (id === MAP_POI_TRANSIT_LAYER_ID) {
        setPaint(id, 'text-color', isSatellite ? '#f0f7ff' : p.labelPoiTransit)
        setPaint(id, 'text-halo-color', halo)
      } else if (id === 'poi_park') {
        setPaint(id, 'text-color', isSatellite ? '#d6f0d0' : p.labelPoiPark)
        setPaint(id, 'text-halo-color', halo)
      } else if (id.startsWith('poi_')) {
        setPaint(id, 'text-color', isSatellite ? '#f4f0e8' : p.labelPoiLandmark)
        setPaint(id, 'text-halo-color', halo)
      }
    }
  }

  try {
    map.setLight(getCartographicLight(isDark))
    map.setSky(getCartographicSky(isDark, preset))
  } catch {
    // Ignore if style does not support sky/light
  }
}
