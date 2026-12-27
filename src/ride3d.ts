import * as THREE from 'three'
import { MercatorCoordinate, type CustomLayerInterface, type Map as MapInstance } from 'maplibre-gl'
import { createVolumetricFogUniforms } from './core/rendering/atmospheric-fog.ts'
import {
  createColorGradingUniforms,
  type RenderQualityTier,
} from './core/rendering/render-quality.ts'
import {
  createMapLibreThreeRenderer,
  createSightlineClip,
  createThreeResourceTracker,
  poseCameraFromViewProjection,
} from './core/ride3d-utils.ts'
import { createShaderGate } from './core/shader-gate.ts'
import type { RideCamera, RideLightingMode } from './core/tracking.ts'
import type { WeatherCondition } from './core/weather.ts'
import { createLiveBusScene, toLiveVehicle, type LiveBus } from './features/transit/bus-fleet3d.ts'
import {
  createBusRoadScene,
  type BusRoad,
  type BusRoadScene,
} from './features/bmtc/bus-road-scene.ts'
import { createCityEnvironment, type CityEnvironment } from './features/city/city-environment3d.ts'
import { sharedCityStreets } from './features/city/city-streets.ts'
import {
  createEvent3DSceneHost,
  hasEvent3DScene,
} from './events/ecosystem/event-3d-registry.ts'

export type RideBusPoint = Omit<LiveBus, 'id'>

export type RideBusState = RideBusPoint & {
  camera?: RideCamera
  lighting?: RideLightingMode
  weather?: WeatherCondition
  quality?: RenderQualityTier
  /** The road being driven on; 'loading' holds the street back until its shape has arrived. */
  road?: BusRoad | 'loading'
  /** Other live buses close by. */
  others?: readonly LiveBus[]
  /** History playback: positions are recorded, not live. */
  recorded?: boolean
  christmasMode?: boolean
  /** Generic active event ID resolved through the dynamic 3D scene registry. */
  activeEventId?: string
}

const MAX_OTHER_BUSES = 10
/** A BMTC ride through the shared 3D city: the ridden bus, its stops and the live buses nearby. */
export function createRideBusLayer(
  getState: () => RideBusState | undefined,
  onInitError?: (error: unknown) => void,
  /** XYZ template of the satellite imagery shown on the ground, so that roofs match it. */
  imagery?: string,
  busLabels?: { defaultLabel?: string; defaultDestination?: string },
): CustomLayerInterface {
  const scene = new THREE.Scene()
  const world = new THREE.Group()
  scene.add(world)
  const tracker = createThreeResourceTracker()
  const fogUniforms = createVolumetricFogUniforms()
  const colorGrading = createColorGradingUniforms()
  const buses = createLiveBusScene(world, tracker, {
    fogUniforms,
    colorGrading,
    defaultLabel: busLabels?.defaultLabel,
    defaultDestination: busLabels?.defaultDestination,
  })
  const sightline = createSightlineClip()
  const shaders = createShaderGate()

  const compact =
    typeof window !== 'undefined' &&
    (window.innerWidth <= 720 || (navigator.hardwareConcurrency ?? 4) <= 2)
  const motionQuery =
    typeof window !== 'undefined'
      ? window.matchMedia?.('(prefers-reduced-motion: reduce)')
      : undefined

  const camera = new THREE.Camera()
  const viewProjection = new THREE.Matrix4()
  const translate = new THREE.Matrix4()
  const scale = new THREE.Matrix4()
  const eye = new THREE.Vector3()
  let map: MapInstance | undefined
  let renderer: THREE.WebGLRenderer | undefined
  let city: CityEnvironment | undefined
  let street: { road?: BusRoad; scene: BusRoadScene } | undefined
  let lastRenderMs = 0
  const seasonalEffects = createEvent3DSceneHost({
    onLoaded: () => map?.triggerRepaint(),
    onError: (error) => console.warn('Seasonal 3D effects could not be loaded:', error),
  })

  return {
    id: 'bmtc-ride-bus',
    type: 'custom',
    renderingMode: '3d',
    onAdd(mapInstance, gl) {
      map = mapInstance
      try {
        renderer = createMapLibreThreeRenderer(mapInstance, gl)
        renderer.shadowMap.enabled = !compact
        city = createCityEnvironment({
          scene,
          parent: world,
          tracker,
          compact,
          fogUniforms,
          colorGrading,
          imagery,
          sightline,
          map: mapInstance,
        })
      } catch (error) {
        console.warn('The 3D bus model could not be initialized:', error)
        onInitError?.(error)
      }
    },
    render(_gl, args) {
      const state = getState()
      if (!state || !renderer || !city || !map || state.camera === 'map') return

      const nowMs = performance.now()
      const frameSec = lastRenderMs ? (nowMs - lastRenderMs) / 1000 : 0
      const dtSec = frameSec ? Math.min(0.1, Math.max(0.001, frameSec)) : 1 / 60
      lastRenderMs = nowMs
      const reducedMotion = motionQuery?.matches === true
      const mode = state.lighting ?? 'day'

      // The bus is the origin of the scene, which keeps coordinates small and exact
      const origin = MercatorCoordinate.fromLngLat([state.lon, state.lat])
      const metres = origin.meterInMercatorCoordinateUnits()
      const activeEventId =
        state.activeEventId ?? (state.christmasMode === true ? 'christmas' : undefined)
      const festive = Boolean(activeEventId && hasEvent3DScene(activeEventId))

      if (state.road !== 'loading' && (!street || (state.road && street.road !== state.road))) {
        seasonalEffects.resetScene()
        street?.scene.dispose()
        street = {
          road: state.road,
          scene: createBusRoadScene({
            road: state.road,
            network: sharedCityStreets().network,
            sightline,
          }),
        }
        world.add(street.scene.group)
      }
      street?.scene.update({ origin, metres, lighting: mode })

      const ridden: LiveBus = { ...state, id: 'ridden' }
      const shown = [ridden, ...(state.others ?? []).slice(0, MAX_OTHER_BUSES)]
      const weather: WeatherCondition = state.weather ?? 'clear'
      if (state.quality && state.quality !== city.qualityTier()) {
        city.setQualityTier(state.quality, renderer)
      }
      buses.update(
        shown,
        {
          origin,
          metres,
          dtSec,
          reducedMotion,
          festive,
          lighting: mode,
          weather,
          eye,
          recorded: state.recorded,
        },
        (bus) => bus !== ridden,
      )

      city.update({
        renderer,
        frameOrigin: origin,
        frameMetres: metres,
        lighting: mode,
        weather,
        dtSec,
        frameSec,
        eye,
        baseZ: 0,
        rise: 1,
        snowy: festive,
        still: reducedMotion,
        live: shown.map(toLiveVehicle),
        draw: buses.addShadows,
      })

      translate.makeTranslation(origin.x, origin.y, origin.z)
      scale.makeScale(metres, -metres, metres)
      viewProjection
        .fromArray(args.defaultProjectionData.mainMatrix)
        .multiply(translate)
        .multiply(scale)
      poseCameraFromViewProjection(camera, viewProjection)
      eye.setFromMatrixPosition(camera.matrixWorld)
      const outside = state.camera !== 'front' && state.camera !== 'window'
      sightline.aim(eye, outside)
      city.updateReflections({ renderer, camera })

      const effectsActive = seasonalEffects.sync(
        festive && street !== undefined ? activeEventId : undefined,
        () => {
        if (!street || !renderer || !city) return undefined
        const { leg } = street.scene
        return {
          renderer,
          scene,
          camera,
          worldGroup: world,
          legs: leg ? [leg] : [],
          cityGroup: city.blocks,
          lighting: mode,
          reducedMotion,
          compact,
          trackSnow: false,
        }
      })
      if (effectsActive) {
        seasonalEffects.update({
          timeSec: nowMs / 1000,
          dtSec,
          lighting: mode,
          reducedMotion,
          frameOrigin: origin,
          frameMetres: metres,
          baseZMeters: 0,
          focus: { x: 0, y: 0, bearing: state.bearing ?? 0 },
          surfaceVisible: true,
          trainsVisible: true,
          cars: [],
          consists: [],
          projectLonLat: (lon, lat) => {
            const point = MercatorCoordinate.fromLngLat([lon, lat])
            return { x: (point.x - origin.x) / metres, y: (origin.y - point.y) / metres }
          },
          projection: viewProjection,
          viewportWidth: renderer.domElement.width,
          viewportHeight: renderer.domElement.height,
        })
      }

      renderer.resetState()
      renderer.clearDepth()
      // Drawing the shadow map restores the renderer's own viewport, so keep that at the map's size
      const { width, height } = renderer.domElement
      renderer.setViewport(0, 0, width, height)
      shaders.render(renderer, scene, camera)
    },
    onRemove() {
      seasonalEffects.dispose()
      street?.scene.dispose()
      street = undefined
      buses.dispose()
      city?.dispose()
      city = undefined
      tracker.disposeAll()
      renderer?.dispose()
      renderer = undefined
    },
  }
}
