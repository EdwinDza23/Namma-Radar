import * as THREE from 'three'
import type { MercatorCoordinate } from 'maplibre-gl'
import {
  getAtmosphericFogConfig,
  createVolumetricFogUniforms,
  syncVolumetricFogUniforms,
  type VolumetricFogUniforms,
} from '../../core/rendering/atmospheric-fog.ts'
import { createHdriEnvironmentManager } from '../../core/rendering/hdri-environment.ts'
import type { RenderQualityProfile } from '../../core/rendering/render-quality.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import type { WeatherCondition } from '../../core/weather.ts'

type Sky = {
  zenith: number
  horizon: number
  /** Light bounced up from the ground, as reflected in glass that faces down. */
  ground: number
  glow: number
  strength: number
  haze: number
  /** Share of light the haze has replaced one kilometre away. */
  hazeAtOneKm: number
  /** How much a shadow darkens the satellite photo, which already holds shadows of its own. */
  shadow: number
  /** Tones the midday satellite photo to the time of day; the map's own copy matches it. */
  photo: number
}

export const RIDE_SKIES: Record<RideLightingMode, Sky> = {
  day: {
    zenith: 0x4f89cc,
    horizon: 0xdce8f2,
    ground: 0x586066,
    glow: 0xfff3dc,
    strength: 0.88,
    haze: 0xd0dde8,
    hazeAtOneKm: 0.32,
    shadow: 0.36,
    photo: 0xffffff,
  },
  sunset: {
    zenith: 0x3b4e82,
    horizon: 0xf5ab73,
    ground: 0x5a4c44,
    glow: 0xffc17d,
    strength: 0.82,
    haze: 0xd6ae96,
    hazeAtOneKm: 0.4,
    shadow: 0.32,
    photo: 0xe6ccb8,
  },
  night: {
    zenith: 0x0a1324,
    horizon: 0x2c3d59,
    ground: 0x11151b,
    glow: 0x3a5a85,
    strength: 0.68,
    haze: 0x162238,
    hazeAtOneKm: 0.38,
    shadow: 0.24,
    photo: 0x3c4660,
  },
}

/** Lamps of a ride's scene: light from the whole sky, the sun or moon, and a soft fill opposite. */
export const RIDE_LIGHTS: Record<
  RideLightingMode,
  {
    hemiSky: number
    hemiGround: number
    hemiIntensity: number
    sunColor: number
    sunIntensity: number
    sunPos: [number, number, number]
    fillIntensity: number
  }
> = {
  day: {
    hemiSky: 0xebf4ff,
    hemiGround: 0x5c665a,
    hemiIntensity: 1.05,
    sunColor: 0xfff3de,
    sunIntensity: 2.75,
    // Where the sun stood when the satellite photo was taken, so shadows fall the same way
    sunPos: [38, -55, 74],
    fillIntensity: 0.56,
  },
  sunset: {
    hemiSky: 0xeddcd9,
    hemiGround: 0x4b3f52,
    hemiIntensity: 0.78,
    sunColor: 0xffcca0,
    sunIntensity: 2.45,
    sunPos: [-65, -18, 26],
    fillIntensity: 0.46,
  },
  night: {
    hemiSky: 0x6b8cb8,
    hemiGround: 0x16202d,
    hemiIntensity: 0.72,
    sunColor: 0x9ec0ff,
    sunIntensity: 1.25,
    sunPos: [-25, -35, 55],
    fillIntensity: 0.34,
  },
}

/** How the satellite photo is lit: whatever lies in the photo's plane shares it. */
export type GroundLight = {
  tone: { value: THREE.Color }
  shade: { value: number }
  wetness: { value: number }
}

export function createGroundLight(): GroundLight & {
  setMode: (mode: RideLightingMode, weather?: WeatherCondition) => void
} {
  const tone = { value: new THREE.Color() }
  const shade = { value: 1 }
  const wetness = { value: 0 }
  return {
    tone,
    shade,
    wetness,
    setMode(mode, weather = 'clear') {
      const { photo, shadow } = RIDE_SKIES[mode]
      tone.value.setHex(photo)
      const wet = weather === 'rain' ? 1 : weather === 'fog' ? 0.25 : 0
      wetness.value = wet
      // Slightly soften baked shadow darkening under diffuse rain/cloudy skies
      const shadowScale =
        weather === 'rain' ? 0.62 : weather === 'cloudy' ? 0.78 : weather === 'fog' ? 0.7 : 1
      shade.value = (1 - shadow * shadowScale) ** 2.2
    },
  }
}

export type RideAtmosphere = {
  fogUniforms: VolumetricFogUniforms
  sunDirection: THREE.Vector3
  groundMesh: THREE.Mesh
  setMode: (
    mode: RideLightingMode,
    renderer: THREE.WebGLRenderer,
    weather?: WeatherCondition,
  ) => void
  /** Keeps the shadow map on the train/bus without letting shadow edges crawl. */
  follow: (frameOrigin: MercatorCoordinate, frameMetres: number, baseZ: number) => void
  /** 1 above ground, 0 inside the tunnels. */
  setDaylight: (share: number) => void
  setGroundVisible: (visible: boolean) => void
  /** Applies updated quality profile to shadows and volumetric fog. */
  applyQuality: (profile: RenderQualityProfile, renderer: THREE.WebGLRenderer) => void
  /** Stops casting shadows without recompiling every material, for devices that cannot keep up. */
  dropShadows: (renderer: THREE.WebGLRenderer) => void
  dispose: () => void
}

/**
 * HDRI sky reflections, volumetric aerial haze, and soft PCF shadows for a scene drawn over
 * MapLibre's flat ground. MapLibre draws the satellite photo itself, so a clear plane on top of
 * it carries the shadows and the haze.
 */
export function createRideAtmosphere(params: {
  scene: THREE.Scene
  sun: THREE.DirectionalLight
  compact: boolean
  quality?: RenderQualityProfile
  fogUniforms?: VolumetricFogUniforms
  /** Repeating noise that gives the blurred photo some grain close to the camera. */
  noise?: THREE.Texture
}): RideAtmosphere {
  const { scene, sun, compact, quality, noise } = params
  const fog = new THREE.FogExp2(RIDE_SKIES.day.haze, 0)
  scene.fog = fog
  const fogUniforms = params.fogUniforms ?? createVolumetricFogUniforms()

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(30_000, 30_000),
    new THREE.ShadowMaterial({ depthWrite: false, fog: true }),
  )
  const drift = { value: new THREE.Vector2() }
  ground.material.onBeforeCompile = (shader) => {
    if (noise) {
      shader.uniforms.grainMap = { value: noise }
      shader.uniforms.grainDrift = drift
      shader.vertexShader = `varying vec2 vGrain;\n${shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvGrain = position.xy;',
      )}`
    }
    const declared = noise
      ? 'uniform sampler2D grainMap; uniform vec2 grainDrift; varying vec2 vGrain;\n'
      : ''
    shader.fragmentShader =
      declared +
      shader.fragmentShader.replace(
        '#include <fog_fragment>',
        `float hazeShare = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
      ${
        noise
          ? `vec2 spot = vGrain + grainDrift;
      float near = smoothstep(55.0, 6.0, vFogDepth);
      float rough = texture2D(grainMap, spot * 0.37).r * 0.5 + texture2D(grainMap, spot * 0.11).b * 0.7 + texture2D(grainMap, spot * 0.9).g * 0.35;
      gl_FragColor.a = 1.0 - (1.0 - gl_FragColor.a) * (1.0 - near * 0.62 * smoothstep(0.45, 1.05, rough));`
          : ''
      }
      float clear = (1.0 - gl_FragColor.a) * (1.0 - hazeShare);
      gl_FragColor = vec4(fogColor * hazeShare / max(1.0 - clear, 0.0001), 1.0 - clear);`,
      )
  }
  ground.receiveShadow = true
  ground.renderOrder = -30
  ground.frustumCulled = false
  scene.add(ground)

  let shadowReach = quality?.shadowReachMeters ?? 170
  let shadows = quality ? quality.shadowEnabled : !compact
  let volumetricEnabled = quality?.volumetricFogEnabled ?? !compact

  const configureShadowCamera = (reach: number, mapSize: number, radius: number) => {
    shadowReach = reach
    const { camera } = sun.shadow
    if (mapSize > 0) sun.shadow.mapSize.set(mapSize, mapSize)
    sun.shadow.radius = radius
    camera.left = camera.bottom = -reach
    camera.right = camera.top = reach
    camera.near = 1
    camera.far = 920
    camera.updateProjectionMatrix()
    sun.shadow.normalBias = 0.28
    sun.shadow.bias = -0.00035
    if (sun.shadow.map) {
      sun.shadow.map.dispose()
      sun.shadow.map = null
    }
  }

  sun.castShadow = shadows
  configureShadowCamera(
    shadowReach,
    quality && quality.shadowMapSize > 0 ? quality.shadowMapSize : 1536,
    quality?.shadowRadius ?? 2.6,
  )
  scene.add(sun.target)

  const sunDirection = new THREE.Vector3(0, 0, 1)
  const right = new THREE.Vector3()
  const up = new THREE.Vector3()
  const offset = new THREE.Vector3()
  const hdri = createHdriEnvironmentManager()
  let anchor: { x: number; y: number; metres: number } | undefined
  let strength = 1
  let lastMode: RideLightingMode = 'day'
  let lastWeather: WeatherCondition = 'clear'

  return {
    fogUniforms,
    sunDirection,
    groundMesh: ground,
    setMode(mode, renderer, weather = 'clear') {
      lastMode = mode
      lastWeather = weather
      const sky = RIDE_SKIES[mode]
      const fogConfig = getAtmosphericFogConfig(mode, weather)
      sunDirection.copy(sun.position).normalize()
      right.set(0, 1, 0).cross(sunDirection).normalize()
      up.crossVectors(sunDirection, right)

      const env = hdri.getEnvironment(renderer, mode, weather, sunDirection)
      scene.environment = env.texture
      strength = env.intensity
      scene.environmentIntensity = strength

      fog.color.setHex(fogConfig.color)
      fog.density = Math.sqrt(-Math.log(1 - fogConfig.hazeAtOneKm)) / 1000
      syncVolumetricFogUniforms(fogUniforms, fogConfig, sunDirection, volumetricEnabled)

      const shadowWeatherScale =
        weather === 'rain' ? 0.55 : weather === 'cloudy' ? 0.72 : weather === 'fog' ? 0.65 : 1
      ground.material.opacity = sky.shadow * shadowWeatherScale
    },
    follow(frameOrigin, frameMetres, baseZ) {
      anchor ??= { x: frameOrigin.x, y: frameOrigin.y, metres: frameMetres }
      offset.set(
        (frameOrigin.x - anchor.x) / anchor.metres,
        (anchor.y - frameOrigin.y) / anchor.metres,
        baseZ,
      )
      // The ground moves along with the ride, its grain must not
      drift.value.set(offset.x % 10_000, offset.y % 10_000)
      const mapW = Math.max(1, sun.shadow.mapSize.x)
      const texel = (2 * shadowReach) / mapW
      const snapRight = offset.dot(right) % texel
      const snapUp = offset.dot(up) % texel
      sun.target.position
        .set(0, 0, baseZ)
        .addScaledVector(right, -snapRight)
        .addScaledVector(up, -snapUp)
      sun.position.copy(sun.target.position).addScaledVector(sunDirection, 420)
    },
    setDaylight(share) {
      scene.environmentIntensity = strength * share
      sun.shadow.intensity = shadows ? share : 0
    },
    setGroundVisible(visible) {
      ground.visible = visible
    },
    applyQuality(profile, renderer) {
      volumetricEnabled = profile.volumetricFogEnabled
      shadows = profile.shadowEnabled
      sun.castShadow = shadows
      sun.shadow.intensity = shadows ? 1 : 0
      renderer.shadowMap.enabled = shadows
      renderer.shadowMap.autoUpdate = shadows
      if (shadows && profile.shadowMapSize > 0) {
        configureShadowCamera(
          profile.shadowReachMeters,
          profile.shadowMapSize,
          profile.shadowRadius,
        )
      }
      const fogConfig = getAtmosphericFogConfig(lastMode, lastWeather)
      syncVolumetricFogUniforms(fogUniforms, fogConfig, sunDirection, volumetricEnabled)
    },
    dropShadows(renderer) {
      shadows = false
      sun.shadow.intensity = 0
      renderer.shadowMap.autoUpdate = false
    },
    dispose() {
      hdri.dispose()
      scene.environment = null
      ground.geometry.dispose()
      ground.material.dispose()
      sun.shadow.dispose()
    },
  }
}
