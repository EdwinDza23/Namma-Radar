import * as THREE from 'three'
import type { RideLightingMode } from '../tracking.ts'
import type { WeatherCondition } from '../weather.ts'

export type EnvironmentalParticleMode = 'dust' | 'rain' | 'leaves' | 'mist'

export type EnvironmentalParticleOptions = {
  maxParticles?: number
  seed?: number
}

export type EnvironmentalParticleUpdate = {
  timeSec: number
  lighting: RideLightingMode
  weather: WeatherCondition
  reducedMotion: boolean
  /** World-space origin shift in metres so particles stay locked in world space while moving. */
  originX: number
  originY: number
  baseZ: number
  viewportHeight: number
  maxParticles: number
  enabled: boolean
}

export type ExhaustBurstInput = {
  x: number
  y: number
  z: number
  dx: number
  dy: number
  speedMps: number
}

export type EnvironmentalParticleSystem = {
  group: THREE.Group
  update: (params: EnvironmentalParticleUpdate) => void
  /** Updates subtle exhaust / road-spray puffs emitted near active moving vehicles. */
  updateVehicleEffects: (params: {
    vehicles: readonly ExhaustBurstInput[]
    wetness: number
    timeSec: number
    lighting: RideLightingMode
    enabled: boolean
  }) => void
  dispose: () => void
  readonly stats: {
    rainActive: number
    ambientActive: number
    sprayActive: number
  }
}

function createPrng(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 4294967296
  }
}

const RAIN_VERTEX_SHADER = /* glsl */ `
attribute float aSeed;
attribute float aSpeed;
uniform float uTime;
uniform vec3 uVolume;
uniform vec2 uOrigin;
uniform float uBaseZ;
uniform float uViewportHeight;
varying float vAlpha;

void main() {
  float halfW = uVolume.x * 0.5;
  float halfD = uVolume.y * 0.5;
  float h = uVolume.z;
  float fall = (22.0 + aSpeed * 14.0) * uTime;
  float z = mod(position.z - fall, h);
  if (z < 0.0) z += h;
  float x = mod(position.x - uOrigin.x + fall * 0.08 + halfW, uVolume.x) - halfW;
  float y = mod(position.y - uOrigin.y + fall * 0.04 + halfD, uVolume.y) - halfD;
  vec3 worldPos = vec3(x, y, z + uBaseZ - 4.0);
  float edge = 1.0 - smoothstep(0.75, 1.0, max(abs(x) / halfW, abs(y) / halfD));
  float zFade = smoothstep(0.0, 0.1, z / h) * (1.0 - smoothstep(0.85, 1.0, z / h));
  vAlpha = edge * zFade * (0.38 + 0.42 * aSeed);
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  gl_Position = clip;
  float focal = length(vec3(projectionMatrix[0][1], projectionMatrix[1][1], projectionMatrix[2][1]));
  float pxPerM = focal * 0.5 * uViewportHeight / max(1e-5, clip.w);
  float screenScale = max(1.0, uViewportHeight / 900.0);
  gl_PointSize = clamp(pxPerM * (0.85 + 0.55 * aSeed), 2.0 * screenScale, 20.0 * screenScale);
}
`

const RAIN_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
varying float vAlpha;

void main() {
  vec2 uv = gl_PointCoord - 0.5;
  // Wind-angled thin rain streak
  vec2 rot = vec2(uv.x * 0.99 + uv.y * 0.12, -uv.x * 0.12 + uv.y * 0.99);
  float streakX = exp(-pow(abs(rot.x) * 28.0, 2.0));
  float streakY = smoothstep(0.5, 0.06, abs(rot.y));
  float alpha = streakX * streakY * vAlpha * uOpacity;
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(uColor, alpha);
}
`

const AMBIENT_VERTEX_SHADER = /* glsl */ `
attribute float aSeed;
attribute float aSize;
uniform float uTime;
uniform vec3 uVolume;
uniform vec2 uOrigin;
uniform float uBaseZ;
uniform float uViewportHeight;
uniform float uDrift;
uniform float uFall;
varying float vSeed;
varying float vAlpha;

void main() {
  vSeed = aSeed;
  float halfW = uVolume.x * 0.5;
  float halfD = uVolume.y * 0.5;
  float h = uVolume.z;
  float z = mod(position.z - uTime * (0.4 + aSeed * 1.1) * uFall, h);
  if (z < 0.0) z += h;
  float phase = uTime * (0.35 + aSeed * 0.55) + aSeed * 6.28318;
  float x = mod(position.x - uOrigin.x + sin(phase) * (2.5 + aSeed * 4.0) * uDrift + halfW, uVolume.x) - halfW;
  float y = mod(position.y - uOrigin.y + cos(phase * 0.8 + aSeed * 3.1) * (2.0 + aSeed * 3.5) * uDrift + halfD, uVolume.y) - halfD;
  vec3 worldPos = vec3(x, y, z + uBaseZ - 1.0);
  float edge = 1.0 - smoothstep(0.72, 1.0, max(abs(x) / halfW, abs(y) / halfD));
  float zFade = smoothstep(0.0, 0.14, z / h) * (1.0 - smoothstep(0.84, 1.0, z / h));
  vAlpha = edge * zFade;
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  gl_Position = clip;
  float focal = length(vec3(projectionMatrix[0][1], projectionMatrix[1][1], projectionMatrix[2][1]));
  float pxPerM = focal * 0.5 * uViewportHeight / max(1e-5, clip.w);
  float screenScale = max(1.0, uViewportHeight / 900.0);
  gl_PointSize = clamp(aSize * pxPerM * 0.45, 1.6 * screenScale, 12.0 * screenScale);
}
`

const AMBIENT_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform float uOpacity;
uniform float uMode; // 0 = dust/motes, 1 = falling leaves, 2 = mist
varying float vSeed;
varying float vAlpha;

void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float alpha = 0.0;
  vec3 col = mix(uColorA, uColorB, vSeed);
  if (uMode > 0.5 && uMode < 1.5) {
    // Leaf oval shape rotated by seed
    float ang = vSeed * 6.28318;
    float ca = cos(ang);
    float sa = sin(ang);
    vec2 r = vec2(uv.x * ca - uv.y * sa, uv.x * sa + uv.y * ca);
    float leaf = smoothstep(0.45, 0.28, length(vec2(r.x * 1.15, r.y * 2.1)));
    alpha = leaf * vAlpha * uOpacity;
  } else {
    float r = length(uv);
    float soft = smoothstep(0.5, 0.0, r);
    alpha = soft * soft * vAlpha * uOpacity;
  }
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(col, alpha);
}
`

const SPRAY_MAX = 140

const SPRAY_VERTEX_SHADER = /* glsl */ `
attribute float aAlpha;
attribute float aSize;
uniform float uViewportHeight;
varying float vAlpha;
void main() {
  vAlpha = aAlpha;
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = clip;
  float focal = length(vec3(projectionMatrix[0][1], projectionMatrix[1][1], projectionMatrix[2][1]));
  float pxPerM = focal * 0.5 * uViewportHeight / max(1e-5, clip.w);
  float screenScale = max(1.0, uViewportHeight / 900.0);
  gl_PointSize = clamp(aSize * pxPerM, 2.0 * screenScale, 32.0 * screenScale);
}
`

const SPRAY_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uColor;
varying float vAlpha;
void main() {
  float r = length(gl_PointCoord - 0.5);
  float soft = smoothstep(0.5, 0.08, r);
  float a = soft * soft * vAlpha;
  if (a < 0.01) discard;
  gl_FragColor = vec4(uColor, a);
}
`

/**
 * Reusable GPU environmental particle system shared by BMTC and Namma Metro 3D scenes.
 * Supports rain streaks, sunlight dust motes, falling leaves, atmospheric mist, and
 * subtle trailing road-spray / exhaust vapor puffs near moving vehicles.
 */
export function createEnvironmentalParticleSystem(
  options: EnvironmentalParticleOptions = {},
): EnvironmentalParticleSystem {
  const cap = Math.max(120, Math.min(2000, options.maxParticles ?? 1600))
  const rand = createPrng(options.seed ?? 0x51a9d3)
  const group = new THREE.Group()
  group.name = 'environmental-particles'

  // 1) Rain streaks layer
  const rainCount = cap
  const rainPos = new Float32Array(rainCount * 3)
  const rainSeed = new Float32Array(rainCount)
  const rainSpeed = new Float32Array(rainCount)
  const rainVol = new THREE.Vector3(110, 110, 56)
  for (let i = 0; i < rainCount; i++) {
    rainPos[i * 3] = (rand() - 0.5) * rainVol.x
    rainPos[i * 3 + 1] = (rand() - 0.5) * rainVol.y
    rainPos[i * 3 + 2] = rand() * rainVol.z
    rainSeed[i] = rand()
    rainSpeed[i] = rand()
  }
  const rainGeo = new THREE.BufferGeometry()
  rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3))
  rainGeo.setAttribute('aSeed', new THREE.BufferAttribute(rainSeed, 1))
  rainGeo.setAttribute('aSpeed', new THREE.BufferAttribute(rainSpeed, 1))
  const rainMat = new THREE.ShaderMaterial({
    vertexShader: RAIN_VERTEX_SHADER,
    fragmentShader: RAIN_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uVolume: { value: rainVol },
      uOrigin: { value: new THREE.Vector2() },
      uBaseZ: { value: 0 },
      uViewportHeight: { value: 900 },
      uColor: { value: new THREE.Color(0xc8d8e8) },
      uOpacity: { value: 0.42 },
    },
  })
  const rainPoints = new THREE.Points(rainGeo, rainMat)
  rainPoints.frustumCulled = false
  rainPoints.renderOrder = 15
  rainPoints.visible = false
  group.add(rainPoints)

  // 2) Ambient atmospheric layer (dust motes, falling leaves, or mist depending on weather)
  const ambientCap = Math.min(480, Math.round(cap * 0.35))
  const ambPos = new Float32Array(ambientCap * 3)
  const ambSeed = new Float32Array(ambientCap)
  const ambSize = new Float32Array(ambientCap)
  const ambVol = new THREE.Vector3(96, 96, 28)
  for (let i = 0; i < ambientCap; i++) {
    ambPos[i * 3] = (rand() - 0.5) * ambVol.x
    ambPos[i * 3 + 1] = (rand() - 0.5) * ambVol.y
    ambPos[i * 3 + 2] = rand() * ambVol.z
    ambSeed[i] = rand()
    ambSize[i] = 0.45 + rand() * 0.85
  }
  const ambGeo = new THREE.BufferGeometry()
  ambGeo.setAttribute('position', new THREE.BufferAttribute(ambPos, 3))
  ambGeo.setAttribute('aSeed', new THREE.BufferAttribute(ambSeed, 1))
  ambGeo.setAttribute('aSize', new THREE.BufferAttribute(ambSize, 1))
  const ambMat = new THREE.ShaderMaterial({
    vertexShader: AMBIENT_VERTEX_SHADER,
    fragmentShader: AMBIENT_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uVolume: { value: ambVol },
      uOrigin: { value: new THREE.Vector2() },
      uBaseZ: { value: 0 },
      uViewportHeight: { value: 900 },
      uDrift: { value: 1 },
      uFall: { value: 0.4 },
      uColorA: { value: new THREE.Color(0xf2e8d0) },
      uColorB: { value: new THREE.Color(0xdccaa4) },
      uOpacity: { value: 0.2 },
      uMode: { value: 0 },
    },
  })
  const ambPoints = new THREE.Points(ambGeo, ambMat)
  ambPoints.frustumCulled = false
  ambPoints.renderOrder = 14
  ambPoints.visible = false
  group.add(ambPoints)

  // 3) Vehicle movement effects (subtle tire road-spray in rain, light dust/exhaust puffs when dry)
  const sprayPos = new Float32Array(SPRAY_MAX * 3)
  const sprayAlpha = new Float32Array(SPRAY_MAX)
  const spraySize = new Float32Array(SPRAY_MAX)
  const sprayGeo = new THREE.BufferGeometry()
  sprayGeo.setAttribute('position', new THREE.BufferAttribute(sprayPos, 3))
  sprayGeo.setAttribute('aAlpha', new THREE.BufferAttribute(sprayAlpha, 1))
  sprayGeo.setAttribute('aSize', new THREE.BufferAttribute(spraySize, 1))
  const sprayMat = new THREE.ShaderMaterial({
    vertexShader: SPRAY_VERTEX_SHADER,
    fragmentShader: SPRAY_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uViewportHeight: { value: 900 },
      uColor: { value: new THREE.Color(0xb8c0c6) },
    },
  })
  const sprayPoints = new THREE.Points(sprayGeo, sprayMat)
  sprayPoints.frustumCulled = false
  sprayPoints.renderOrder = 12
  sprayPoints.visible = false
  group.add(sprayPoints)

  let lastRainActive = 0
  let lastAmbientActive = 0
  let lastSprayActive = 0

  return {
    group,
    get stats() {
      return {
        rainActive: lastRainActive,
        ambientActive: lastAmbientActive,
        sprayActive: lastSprayActive,
      }
    },
    update(params) {
      const {
        timeSec,
        lighting,
        weather,
        reducedMotion,
        originX,
        originY,
        baseZ,
        viewportHeight,
        maxParticles,
        enabled,
      } = params

      group.visible = enabled && !reducedMotion
      if (!group.visible) {
        rainPoints.visible = false
        ambPoints.visible = false
        sprayPoints.visible = false
        lastRainActive = lastAmbientActive = lastSprayActive = 0
        return
      }

      const animTime = reducedMotion ? 0 : timeSec
      const isRain = weather === 'rain'
      const isFog = weather === 'fog'

      rainMat.uniforms.uViewportHeight!.value = viewportHeight
      ambMat.uniforms.uViewportHeight!.value = viewportHeight
      sprayMat.uniforms.uViewportHeight!.value = viewportHeight

      // Rain streaks
      rainPoints.visible = isRain
      if (isRain) {
        const count = Math.min(rainCount, maxParticles)
        rainGeo.setDrawRange(0, count)
        lastRainActive = count
        rainMat.uniforms.uTime!.value = animTime
        rainMat.uniforms.uOrigin!.value.set(originX % rainVol.x, originY % rainVol.y)
        rainMat.uniforms.uBaseZ!.value = baseZ
        rainMat.uniforms.uColor!.value.setHex(
          lighting === 'night' ? 0x6f89ab : lighting === 'sunset' ? 0xb59ca6 : 0xd2e0eb,
        )
        rainMat.uniforms.uOpacity!.value = lighting === 'night' ? 0.34 : 0.42
      } else {
        lastRainActive = 0
      }

      // Ambient particles (dust motes, falling leaves, or mist)
      const ambCount = Math.min(
        ambientCap,
        Math.round(maxParticles * (isFog ? 0.35 : isRain ? 0.14 : 0.22)),
      )
      ambPoints.visible = ambCount > 0
      lastAmbientActive = ambCount
      if (ambPoints.visible) {
        ambGeo.setDrawRange(0, ambCount)
        ambMat.uniforms.uTime!.value = animTime
        ambMat.uniforms.uOrigin!.value.set(originX % ambVol.x, originY % ambVol.y)
        ambMat.uniforms.uBaseZ!.value = baseZ
        if (isFog) {
          ambMat.uniforms.uMode!.value = 2
          ambMat.uniforms.uFall!.value = 0.08
          ambMat.uniforms.uDrift!.value = 0.65
          ambMat.uniforms.uColorA!.value.setHex(lighting === 'night' ? 0x3b4d66 : 0xdde5ec)
          ambMat.uniforms.uColorB!.value.setHex(lighting === 'night' ? 0x263447 : 0xc5d2dc)
          ambMat.uniforms.uOpacity!.value = lighting === 'night' ? 0.14 : 0.22
        } else if (weather === 'cloudy' || lighting === 'sunset') {
          // Subtle warm falling foliage leaves drifting in the breeze
          ambMat.uniforms.uMode!.value = 1
          ambMat.uniforms.uFall!.value = 0.68
          ambMat.uniforms.uDrift!.value = 1.25
          ambMat.uniforms.uColorA!.value.setHex(0x8c9648)
          ambMat.uniforms.uColorB!.value.setHex(0xb88240)
          ambMat.uniforms.uOpacity!.value = lighting === 'night' ? 0.16 : 0.42
        } else {
          // Clear daylight / night atmospheric motes
          ambMat.uniforms.uMode!.value = 0
          ambMat.uniforms.uFall!.value = 0.15
          ambMat.uniforms.uDrift!.value = 0.9
          ambMat.uniforms.uColorA!.value.setHex(lighting === 'night' ? 0x6f8db8 : 0xfff0cc)
          ambMat.uniforms.uColorB!.value.setHex(lighting === 'night' ? 0x4b6387 : 0xd9c9aa)
          ambMat.uniforms.uOpacity!.value = lighting === 'night' ? 0.12 : 0.22
        }
      }
    },
    updateVehicleEffects({ vehicles, wetness, timeSec, lighting, enabled }) {
      if (!enabled || !group.visible || vehicles.length === 0) {
        sprayPoints.visible = false
        lastSprayActive = 0
        return
      }
      let n = 0
      const isWet = wetness > 0.25
      sprayMat.uniforms.uColor!.value.setHex(
        isWet
          ? lighting === 'night'
            ? 0x4f6478
            : 0xc2d0dc
          : lighting === 'night'
            ? 0x3b444f
            : 0xb0a390,
      )
      for (let i = 0; i < vehicles.length && n + 2 <= SPRAY_MAX; i++) {
        const v = vehicles[i]!
        if (v.speedMps < 3.5) continue
        const intensity = Math.min(1, (v.speedMps - 3.5) / 14)
        for (let k = 0; k < 2; k++) {
          const cycle = (timeSec * (1.8 + k * 0.4) + i * 0.37 + k * 0.5) % 1
          const back = 2.0 + cycle * (isWet ? 4.2 : 2.8)
          const side = (k === 0 ? -1 : 1) * (0.45 + cycle * 0.55)
          const idx = n * 3
          sprayPos[idx] = v.x - v.dx * back + v.dy * side
          sprayPos[idx + 1] = v.y - v.dy * back - v.dx * side
          sprayPos[idx + 2] = v.z + (isWet ? 0.25 + cycle * 0.8 : 0.3 + cycle * 0.65)
          sprayAlpha[n] =
            (1 - cycle) * cycle * 3.4 * intensity * (isWet ? 0.32 * wetness : 0.1)
          spraySize[n] = (isWet ? 0.75 : 0.55) + cycle * (isWet ? 1.85 : 1.1)
          n++
        }
      }
      lastSprayActive = n
      sprayPoints.visible = n > 0
      if (n > 0) {
        sprayGeo.setDrawRange(0, n)
        sprayGeo.getAttribute('position').needsUpdate = true
        sprayGeo.getAttribute('aAlpha').needsUpdate = true
        sprayGeo.getAttribute('aSize').needsUpdate = true
      }
    },
    dispose() {
      rainGeo.dispose()
      rainMat.dispose()
      ambGeo.dispose()
      ambMat.dispose()
      sprayGeo.dispose()
      sprayMat.dispose()
      group.clear()
    },
  }
}
