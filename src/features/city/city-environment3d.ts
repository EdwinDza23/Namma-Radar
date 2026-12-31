import * as THREE from 'three'
import type { Map as MapInstance, MercatorCoordinate } from 'maplibre-gl'
import type { VolumetricFogUniforms } from '../../core/rendering/atmospheric-fog.ts'
import {
  createEnvironmentalParticleSystem,
  type EnvironmentalParticleSystem,
  type ExhaustBurstInput,
} from '../../core/rendering/particle-system.ts'
import { createSharedPbrTextures, type SharedPbrTextures } from '../../core/rendering/pbr-textures.ts'
import {
  createPlanarReflectionSystem,
  type PlanarReflectionSystem,
} from '../../core/rendering/planar-reflection.ts'
import {
  applyRendererColorManagement,
  createColorGradingUniforms,
  detectRenderQualityTier,
  forcedRenderQualityTier,
  getQualityProfile,
  syncColorGradingUniforms,
  type ColorGradingUniforms,
  type RenderQualityProfile,
  type RenderQualityTier,
} from '../../core/rendering/render-quality.ts'
import type { SightlineClip, ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import { getWeatherAtmosphere, type WeatherCondition } from '../../core/weather.ts'
import {
  createGroundLight,
  createRideAtmosphere,
  RIDE_LIGHTS,
  type RideAtmosphere,
} from './city-atmosphere3d.ts'
import { createCityBlocks } from './city-blocks3d.ts'
import { createMapFallback } from './city-fallback.ts'
import { createVehicleFleet, type VehicleFleet } from './city-fleet3d.ts'
import { createCityRoadSurface, createGroundNoise } from './city-roads3d.ts'
import { CITY_ANCHOR, fromCityPoint, toCityPoint } from './city-roads.ts'
import { sharedCityStreets } from './city-streets.ts'
import { createTrafficSimulation, type LiveVehicle } from './city-traffic.ts'

/** A real vehicle that simulated traffic keeps clear of. */
export type CityLiveVehicle = {
  lat: number
  lon: number
  bearing: number
  speedMps: number
  length: number
  width: number
}

export type CityFrame = {
  renderer: THREE.WebGLRenderer
  /** The scene's origin, and Mercator units per metre there. */
  frameOrigin: MercatorCoordinate
  frameMetres: number
  lighting: RideLightingMode
  /** Current environmental weather condition driving HDRI, fog, wetness, reflections & particles. */
  weather?: WeatherCondition
  dtSec: number
  /** Real time since the last frame, however long, to notice a device that cannot keep up. */
  frameSec: number
  /** The camera in scene coordinates; the last frame's is close enough. */
  eye: THREE.Vector3
  /** Height of the ridden vehicle. */
  baseZ: number
  /** 1 for the whole city, 0 when the ride is underground and the city has sunk away. */
  rise: number
  snowy: boolean
  /** Freezes traffic and particles for people who asked for less motion. */
  still: boolean
  live: readonly CityLiveVehicle[]
  /** Adds vehicles and shadows of the ride's own to the shared fleet. */
  draw?: (fleet: VehicleFleet) => void
}

export type CityEnvironment = {
  /** Everything above ground, in scene coordinates. */
  group: THREE.Group
  /** Blocks of buildings and trees, for decorations. */
  blocks: THREE.Group
  lights: { hemi: THREE.HemisphereLight; sun: THREE.DirectionalLight; fill: THREE.DirectionalLight }
  atmosphere: RideAtmosphere
  qualityTier: () => RenderQualityTier
  qualityProfile: () => RenderQualityProfile
  pbrTextures: SharedPbrTextures
  reflections: PlanarReflectionSystem
  particles: EnvironmentalParticleSystem
  colorGrading: ColorGradingUniforms
  /** True once shadow maps are off, so that a scene can draw simple shadows itself. */
  hasShadows: () => boolean
  /** Updates selective planar reflections once the frame camera is posed. */
  updateReflections: (params: {
    renderer: THREE.WebGLRenderer
    camera: THREE.Camera
    /** Extra objects (e.g. sky overlays, snow) excluded from the mirror pass. */
    extraExclude?: readonly THREE.Object3D[]
  }) => void
  /** Changes rendering quality tier at runtime (high | balanced | low). */
  setQualityTier: (tier: RenderQualityTier, renderer?: THREE.WebGLRenderer) => void
  update: (frame: CityFrame) => void
  dispose: () => void
}

const TRAFFIC_LIMITS = {
  full: { capacity: 170, radius: 340 },
  small: { capacity: 80, radius: 230 },
}
/** A ride slower than this gets a slightly softer picture. */
const SMOOTH_FRAME_SEC = 1 / 45
/** A ride slower than this loses its shadows, then part of the city. */
const SLOW_FRAME_SEC = 1 / 25

/** Fewer pixels for the 3D view: what a sharp screen hides best, and an ordinary one still well. */
export function softerPixelRatio(ratio: number): number {
  return ratio > 1.1 ? Math.max(1, ratio * 0.67) : Math.min(ratio, 0.8)
}

/** Share of daytime traffic. */
const BUSY: Record<RideLightingMode, number> = { day: 1, sunset: 1.1, night: 0.6 }

/**
 * The one Bengaluru that the BMTC and the Metro ride share: HDRI sky & light, soft shadows,
 * volumetric fog, selective planar wet-road reflections, environmental particles, mapped
 * buildings & trees, streets, and simulated traffic.
 */
export function createCityEnvironment(params: {
  scene: THREE.Scene
  parent: THREE.Object3D
  tracker: ThreeResourceTracker
  compact: boolean
  quality?: RenderQualityTier
  weather?: WeatherCondition
  fogUniforms?: VolumetricFogUniforms
  colorGrading?: ColorGradingUniforms
  /** XYZ template of the satellite imagery; without it roofs stay plain. */
  imagery?: string
  sightline: SightlineClip
  /** Its own buildings and streets fill in where the city data has none. */
  map?: MapInstance
  onChange?: () => void
}): CityEnvironment {
  const { scene, parent, tracker, compact, imagery, sightline, map, onChange } = params
  let activeTier: RenderQualityTier = params.quality ?? detectRenderQualityTier(compact)
  let profile: RenderQualityProfile = getQualityProfile(activeTier)

  const { tiles, network, keepAround } = sharedCityStreets()
  const fallback = map ? createMapFallback(map) : undefined
  tiles.setFallback(fallback?.tile)
  const unsubscribe = onChange ? tiles.subscribe(onChange) : undefined

  const hemi = new THREE.HemisphereLight()
  const sun = new THREE.DirectionalLight()
  const fill = new THREE.DirectionalLight()
  fill.position.set(42, 46, 30)
  scene.add(hemi, sun, fill)

  const noise = tracker.trackTex(createGroundNoise())
  const pbrTextures = createSharedPbrTextures(tracker, profile.anisotropy)
  const colorGrading = params.colorGrading ?? createColorGradingUniforms()
  const reflections = createPlanarReflectionSystem()
  const particles = createEnvironmentalParticleSystem({
    maxParticles: profile.maxParticles,
  })
  const atmosphere = createRideAtmosphere({
    scene,
    sun,
    compact,
    quality: profile,
    fogUniforms: params.fogUniforms,
    noise,
  })
  const groundLight = createGroundLight()

  const group = new THREE.Group()
  parent.add(group)
  parent.add(particles.group)

  const blocks = createCityBlocks({
    tiles,
    tracker,
    compact: activeTier === 'low',
    quality: profile,
    imagery,
    sightline,
    light: groundLight,
    fogUniforms: atmosphere.fogUniforms,
    colorGrading,
    onChange,
  })
  const surface = createCityRoadSurface({
    network,
    tracker,
    light: groundLight,
    noise,
    asphaltPbr: pbrTextures.asphalt,
    reflections: reflections.uniforms,
    fogUniforms: atmosphere.fogUniforms,
    colorGrading,
    prepareMaterial: sightline.apply,
  })
  const limits = activeTier === 'low' ? TRAFFIC_LIMITS.small : TRAFFIC_LIMITS.full
  const fleet = createVehicleFleet({
    tracker,
    capacity: limits.capacity + 40,
    compact: activeTier === 'low',
    fogUniforms: atmosphere.fogUniforms,
    colorGrading,
  })
  const traffic = createTrafficSimulation({ network, ...limits })
  group.add(blocks.group, surface.group, fleet.group)

  let lighting: RideLightingMode | undefined
  let activeWeather: WeatherCondition = params.weather ?? 'clear'
  let appliedWeather: WeatherCondition | undefined
  let quality: 'full' | 'no-shadows' | 'small-city' = activeTier === 'low' ? 'small-city' : 'full'
  let softened = false
  let disposed = false
  let rideSec = 0
  let slowSec = 0
  let elapsedSec = 0
  let lastRise = 1
  let lastStill = false
  const worldOffset = { x: 0, y: 0, metres: 0, originX: 0, originY: 0, seeded: false }
  const exhaustBuf: ExhaustBurstInput[] = []
  const excludeBuf: THREE.Object3D[] = []

  /** Steps down after several slow seconds; the first ones are spent loading the city. */
  const watchSpeed = (sinceLast: number, renderer: THREE.WebGLRenderer) => {
    if (forcedRenderQualityTier()) return
    const canSoften = map && !softened
    if (quality === 'small-city' && !canSoften) return
    const frameSec = Math.min(sinceLast, 1)
    rideSec += frameSec
    const limit = canSoften ? SMOOTH_FRAME_SEC : SLOW_FRAME_SEC
    slowSec = Math.max(0, slowSec + (frameSec > limit ? frameSec : -frameSec))
    if (rideSec <= 12 || slowSec <= 5) return
    slowSec = 0
    if (canSoften) {
      softened = true
      queueMicrotask(() => {
        if (disposed) return
        map.setPixelRatio(softerPixelRatio(map.getPixelRatio()))
        map.redraw()
      })
    } else if (quality === 'full') {
      quality = 'no-shadows'
      atmosphere.dropShadows(renderer)
    } else {
      quality = 'small-city'
      activeTier = 'low'
      profile = getQualityProfile('low')
      blocks.reduce()
      traffic.setLimits(TRAFFIC_LIMITS.small)
    }
  }

  const applyLightingAndWeather = (
    mode: RideLightingMode,
    weather: WeatherCondition,
    renderer: THREE.WebGLRenderer,
  ) => {
    if (mode === lighting && weather === appliedWeather) return
    lighting = mode
    appliedWeather = weather
    activeWeather = weather

    const light = RIDE_LIGHTS[mode]
    const wx = getWeatherAtmosphere(mode, weather)
    hemi.color.setHex(light.hemiSky)
    hemi.groundColor.setHex(light.hemiGround)
    hemi.intensity = light.hemiIntensity * wx.hemiMultiplier
    sun.color.setHex(light.sunColor)
    sun.intensity = light.sunIntensity * wx.sunMultiplier
    sun.position.set(...light.sunPos)
    fill.color.setHex(light.hemiSky)
    fill.intensity = light.fillIntensity * wx.hemiMultiplier

    const grade = applyRendererColorManagement(renderer, mode, weather)
    syncColorGradingUniforms(colorGrading, grade)

    groundLight.setMode(mode, weather)
    fleet.setLighting(mode, weather)
    renderer.resetState()
    atmosphere.setMode(mode, renderer, weather)
  }

  const setQualityTier = (tier: RenderQualityTier, renderer?: THREE.WebGLRenderer) => {
    activeTier = tier
    profile = getQualityProfile(tier)
    quality = tier === 'low' ? 'small-city' : profile.shadowEnabled ? 'full' : 'no-shadows'
    if (renderer) {
      atmosphere.applyQuality(profile, renderer)
      if (lighting) applyLightingAndWeather(lighting, activeWeather, renderer)
    }
    if (tier === 'low') {
      blocks.reduce()
      traffic.setLimits(TRAFFIC_LIMITS.small)
    } else {
      traffic.setLimits(TRAFFIC_LIMITS.full)
    }
  }

  return {
    group,
    blocks: blocks.group,
    lights: { hemi, sun, fill },
    atmosphere,
    qualityTier: () => activeTier,
    qualityProfile: () => profile,
    pbrTextures,
    reflections,
    particles,
    colorGrading,
    hasShadows: () => quality === 'full' && profile.shadowEnabled,
    setQualityTier,
    updateReflections({ renderer, camera, extraExclude }) {
      const wetness = groundLight.wetness.value
      // Reflect brightly when wet (rain/fog); subtle specular mirror on high tier dry roads
      const strength =
        wetness > 0.05
          ? Math.min(0.68, wetness * (lighting === 'night' ? 0.65 : 0.48))
          : activeTier === 'high'
            ? 0.07
            : 0
      excludeBuf.length = 0
      excludeBuf.push(surface.group, atmosphere.groundMesh, particles.group)
      if (extraExclude) {
        for (const obj of extraExclude) excludeBuf.push(obj)
      }
      reflections.update({
        renderer,
        scene,
        camera,
        exclude: excludeBuf,
        strength,
        enabled: profile.planarReflectionEnabled && lastRise > 0.25 && strength > 0.02,
        size: profile.planarReflectionSize,
        everyNFrames: profile.planarReflectionEveryNFrames,
      })
    },
    update(frame) {
      const { renderer, frameOrigin, frameMetres, dtSec, eye, baseZ, rise } = frame
      const weather = frame.weather ?? activeWeather
      lastRise = rise
      lastStill = frame.still
      if (!frame.still) elapsedSec += dtSec

      applyLightingAndWeather(frame.lighting, weather, renderer)
      watchSpeed(frame.frameSec, renderer)

      const visible = rise > 0.02
      group.visible = visible
      group.scale.z = Math.max(0.02, rise)
      atmosphere.setGroundVisible(visible)
      atmosphere.follow(frameOrigin, frameMetres, baseZ)

      if (!worldOffset.seeded) {
        worldOffset.originX = frameOrigin.x
        worldOffset.originY = frameOrigin.y
        worldOffset.metres = frameMetres
        worldOffset.seeded = true
      }
      worldOffset.x = (frameOrigin.x - worldOffset.originX) / worldOffset.metres
      worldOffset.y = (worldOffset.originY - frameOrigin.y) / worldOffset.metres

      particles.update({
        timeSec: elapsedSec,
        lighting: frame.lighting,
        weather,
        reducedMotion: lastStill,
        originX: worldOffset.x,
        originY: worldOffset.y,
        baseZ,
        viewportHeight: renderer.domElement.height || 900,
        maxParticles: profile.maxParticles,
        enabled: visible && !frame.snowy,
      })

      if (!visible) return

      const scale = CITY_ANCHOR.metres / frameMetres
      const left = (CITY_ANCHOR.x - frameOrigin.x) / frameMetres
      const bottom = (frameOrigin.y - CITY_ANCHOR.y) / frameMetres
      const focus = { x: -left / scale, y: -bottom / scale }
      keepAround(fromCityPoint(focus.x, focus.y))
      blocks.update(frameOrigin, frameMetres, frame.lighting, weather, elapsedSec, frame.still)
      surface.update({
        frameOrigin,
        frameMetres,
        lighting: frame.lighting,
        snowy: frame.snowy,
        wetness: groundLight.wetness.value,
        timeSec: elapsedSec,
      })

      const live = frame.live.map(({ lat, lon, bearing, speedMps, length, width }): LiveVehicle => {
        const angle = (bearing * Math.PI) / 180
        return {
          ...toCityPoint(lat, lon),
          dx: Math.sin(angle),
          dy: Math.cos(angle),
          speed: speedMps,
          length,
          width,
        }
      })
      traffic.step({ focus, dt: frame.still ? 0 : dtSec, live, busy: BUSY[frame.lighting] })
      fleet.begin(eye)
      exhaustBuf.length = 0
      for (const vehicle of traffic.vehicles) {
        const vx = left + vehicle.x * scale
        const vy = bottom + vehicle.y * scale
        fleet.add({
          kind: vehicle.kind,
          paint: vehicle.paint,
          x: vx,
          y: vy,
          z: 0.02,
          dx: vehicle.dx,
          dy: vehicle.dy,
          rolled: vehicle.rolled,
          steer: vehicle.steer,
          braking: vehicle.braking,
        })
        if (
          exhaustBuf.length < 28 &&
          vehicle.speed > 4 &&
          (vehicle.kind === 'truck' ||
            vehicle.kind === 'coach' ||
            groundLight.wetness.value > 0.25)
        ) {
          const dist = Math.hypot(vx - eye.x, vy - eye.y)
          if (dist < 130) {
            exhaustBuf.push({
              x: vx,
              y: vy,
              z: 0.08,
              dx: vehicle.dx,
              dy: vehicle.dy,
              speedMps: vehicle.speed,
            })
          }
        }
      }
      frame.draw?.(fleet)
      fleet.end()

      particles.updateVehicleEffects({
        vehicles: exhaustBuf,
        wetness: groundLight.wetness.value,
        timeSec: elapsedSec,
        lighting: frame.lighting,
        enabled: visible && !frame.snowy && !lastStill && activeTier !== 'low',
      })
    },
    dispose() {
      disposed = true
      if (softened) map?.setPixelRatio(undefined as unknown as number)
      unsubscribe?.()
      if (fallback) {
        fallback.dispose()
        tiles.setFallback(undefined)
      }
      blocks.dispose()
      surface.dispose()
      fleet.dispose()
      reflections.dispose()
      particles.dispose()
      atmosphere.dispose()
      particles.group.removeFromParent()
      group.removeFromParent()
    },
  }
}
