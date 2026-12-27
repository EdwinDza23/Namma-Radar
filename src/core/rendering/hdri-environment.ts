import * as THREE from 'three'
import type { RideLightingMode } from '../tracking.ts'
import type { WeatherCondition } from '../weather.ts'

export type HdriSkyPalette = {
  zenith: number
  midSky: number
  horizon: number
  ground: number
  groundBounce: number
  glow: number
  cloudColor: number
  cloudCoverage: number
  sunDiskBoost: number
  envIntensity: number
}

const BASE_HDRI_PALETTES: Record<RideLightingMode, HdriSkyPalette> = {
  day: {
    zenith: 0x3b78c2,
    midSky: 0x7cb0e0,
    horizon: 0xdce8f2,
    ground: 0x525a5f,
    groundBounce: 0x78746c,
    glow: 0xfff4d9,
    cloudColor: 0xf4f7fb,
    cloudCoverage: 0.32,
    sunDiskBoost: 3.4,
    envIntensity: 0.88,
  },
  sunset: {
    zenith: 0x2e3f73,
    midSky: 0x8e6b82,
    horizon: 0xf5ab73,
    ground: 0x453a38,
    groundBounce: 0x7c5a4a,
    glow: 0xffc17d,
    cloudColor: 0xffcba0,
    cloudCoverage: 0.42,
    sunDiskBoost: 4.0,
    envIntensity: 0.82,
  },
  night: {
    zenith: 0x091122,
    midSky: 0x16243d,
    horizon: 0x2d3f5e,
    ground: 0x0e1218,
    groundBounce: 0x1c2533,
    glow: 0x4f76ad,
    cloudColor: 0x24324a,
    cloudCoverage: 0.25,
    sunDiskBoost: 1.4,
    envIntensity: 0.68,
  },
}

export function getHdriSkyPalette(
  lighting: RideLightingMode,
  weather: WeatherCondition = 'clear',
): HdriSkyPalette {
  const base = BASE_HDRI_PALETTES[lighting]
  if (weather === 'clear') return base
  if (weather === 'cloudy') {
    return {
      ...base,
      zenith: lighting === 'night' ? 0x0f1726 : lighting === 'sunset' ? 0x3f4760 : 0x7e94aa,
      midSky: lighting === 'night' ? 0x1b273b : lighting === 'sunset' ? 0x806a70 : 0xa5b6c7,
      horizon: lighting === 'night' ? 0x2a3548 : lighting === 'sunset' ? 0xbe9082 : 0xd0d9e2,
      cloudColor: lighting === 'night' ? 0x2c384d : lighting === 'sunset' ? 0xcca498 : 0xe4eaef,
      cloudCoverage: 0.72,
      sunDiskBoost: base.sunDiskBoost * 0.35,
      envIntensity: base.envIntensity * 0.96,
    }
  }
  if (weather === 'rain') {
    return {
      ...base,
      zenith: lighting === 'night' ? 0x080f1c : lighting === 'sunset' ? 0x2b3347 : 0x4f6275,
      midSky: lighting === 'night' ? 0x121d2e : lighting === 'sunset' ? 0x4f4e5e : 0x738496,
      horizon: lighting === 'night' ? 0x1e2c40 : lighting === 'sunset' ? 0x7f6f78 : 0x9aaab8,
      ground: lighting === 'night' ? 0x0b1018 : 0x343c44,
      groundBounce: lighting === 'night' ? 0x16202e : 0x4c5864,
      cloudColor: lighting === 'night' ? 0x1e2a3c : lighting === 'sunset' ? 0x6b6472 : 0x8b9bab,
      cloudCoverage: 0.92,
      sunDiskBoost: base.sunDiskBoost * 0.14,
      envIntensity: base.envIntensity * 0.9,
    }
  }
  // fog
  return {
    ...base,
    zenith: lighting === 'night' ? 0x141f30 : lighting === 'sunset' ? 0x6a6476 : 0xb2c2d0,
    midSky: lighting === 'night' ? 0x202d40 : lighting === 'sunset' ? 0x9a8985 : 0xcad6e0,
    horizon: lighting === 'night' ? 0x2e3d52 : lighting === 'sunset' ? 0xc6afa0 : 0xdee6ec,
    cloudColor: lighting === 'night' ? 0x2e3c4e : 0xdce3e8,
    cloudCoverage: 0.65,
    sunDiskBoost: base.sunDiskBoost * 0.25,
    envIntensity: base.envIntensity * 0.94,
  }
}

export type HdriEnvironmentManager = {
  getEnvironment: (
    renderer: THREE.WebGLRenderer,
    lighting: RideLightingMode,
    weather: WeatherCondition,
    sunDirection: THREE.Vector3,
  ) => { texture: THREE.Texture; intensity: number; palette: HdriSkyPalette }
  dispose: () => void
}

const HDRI_VERTEX_SHADER = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const HDRI_FRAGMENT_SHADER = /* glsl */ `
varying vec3 vDir;
uniform vec3 uZenith;
uniform vec3 uMidSky;
uniform vec3 uHorizon;
uniform vec3 uGround;
uniform vec3 uGroundBounce;
uniform vec3 uGlow;
uniform vec3 uCloudColor;
uniform float uCloudCoverage;
uniform float uSunDiskBoost;
uniform vec3 uSunDir;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float fbmClouds(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * valueNoise(p);
    p *= 2.06;
    a *= 0.5;
  }
  return v;
}

void main() {
  vec3 d = normalize(vDir);
  float h = clamp(d.z, -1.0, 1.0);

  // Physical-feeling sky gradient: bright horizon scatter -> mid sky -> deep zenith
  float tLow = smoothstep(0.0, 0.34, max(h, 0.0));
  float tHigh = smoothstep(0.18, 0.92, max(h, 0.0));
  vec3 sky = mix(uHorizon, uMidSky, tLow);
  sky = mix(sky, uZenith, tHigh);

  // Warm atmospheric horizon band near sun azimuth (Mie scattering)
  float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
  float mie = pow(sunDot, 6.0) * 0.45 + pow(sunDot, 32.0) * 0.55;
  float sunDisk = pow(sunDot, 280.0) * uSunDiskBoost;
  sky += uGlow * (mie * (0.4 + 0.6 * (1.0 - abs(h))) + sunDisk);

  // Subtle procedural cloud deck so metallic/glass reflections look organic and photographic
  if (h > 0.03) {
    vec2 cloudUv = d.xy / (h + 0.22) * 1.45 + vec2(2.3, -1.7);
    float n = fbmClouds(cloudUv);
    float edge = smoothstep(1.0 - uCloudCoverage - 0.16, 1.0 - uCloudCoverage + 0.28, n);
    float cloudMask = edge * smoothstep(0.03, 0.22, h) * 0.78;
    vec3 cloudLit = mix(uCloudColor * 0.85, uCloudColor * 1.2 + uGlow * 0.25, pow(sunDot, 4.0));
    sky = mix(sky, cloudLit, cloudMask);
  }

  // Urban ground bounce + dark nadir for realistic lower-hemisphere car/building reflections
  vec3 groundCol = mix(uGroundBounce, uGround, smoothstep(0.0, -0.45, h));
  // Subtle city-block specular variation on the lower horizon
  float horizonBand = exp(-pow(abs(h) * 8.0, 2.0)) * 0.16;
  vec3 color = mix(sky, groundCol, smoothstep(0.025, -0.09, h));
  color += mix(uHorizon, uGroundBounce, 0.5) * horizonBand;

  gl_FragColor = vec4(color, 1.0);
}
`

/**
 * Generates and caches HDR-like procedural environment maps via PMREMGenerator across
 * lighting modes and weather conditions, matching directional sunlight accurately.
 */
export function createHdriEnvironmentManager(): HdriEnvironmentManager {
  const cache = new Map<string, THREE.WebGLRenderTarget>()

  return {
    getEnvironment(renderer, lighting, weather, sunDirection) {
      const palette = getHdriSkyPalette(lighting, weather)
      const key = `${lighting}:${weather}`
      let target = cache.get(key)
      if (!target) {
        const domeGeo = new THREE.SphereGeometry(50, 40, 28)
        const domeMat = new THREE.ShaderMaterial({
          side: THREE.BackSide,
          depthWrite: false,
          uniforms: {
            uZenith: { value: new THREE.Color(palette.zenith) },
            uMidSky: { value: new THREE.Color(palette.midSky) },
            uHorizon: { value: new THREE.Color(palette.horizon) },
            uGround: { value: new THREE.Color(palette.ground) },
            uGroundBounce: { value: new THREE.Color(palette.groundBounce) },
            uGlow: { value: new THREE.Color(palette.glow) },
            uCloudColor: { value: new THREE.Color(palette.cloudColor) },
            uCloudCoverage: { value: palette.cloudCoverage },
            uSunDiskBoost: { value: palette.sunDiskBoost },
            uSunDir: { value: sunDirection.clone().normalize() },
          },
          vertexShader: HDRI_VERTEX_SHADER,
          fragmentShader: HDRI_FRAGMENT_SHADER,
        })
        const skyScene = new THREE.Scene()
        const dome = new THREE.Mesh(domeGeo, domeMat)
        skyScene.add(dome)

        // Add subtle radiant fill cards simulating bright horizon buildings for crisp reflections
        const cardGeo = new THREE.PlaneGeometry(36, 10)
        const cardIntensity = lighting === 'night' ? 0.55 : lighting === 'sunset' ? 1.15 : 1.35
        const cardMat = new THREE.MeshBasicMaterial({
          color: new THREE.Color(palette.horizon).multiplyScalar(cardIntensity),
          side: THREE.DoubleSide,
        })
        for (let i = 0; i < 4; i++) {
          const angle = (i * Math.PI) / 2 + 0.35
          const card = new THREE.Mesh(cardGeo, cardMat)
          card.position.set(Math.cos(angle) * 32, Math.sin(angle) * 32, 6)
          card.lookAt(0, 0, 6)
          skyScene.add(card)
        }

        const prevToneMapping = renderer.toneMapping
        renderer.toneMapping = THREE.NoToneMapping
        const generator = new THREE.PMREMGenerator(renderer)
        generator.compileEquirectangularShader()
        target = generator.fromScene(skyScene, 0.015, 0.1, 120)
        generator.dispose()
        renderer.toneMapping = prevToneMapping

        domeGeo.dispose()
        domeMat.dispose()
        cardGeo.dispose()
        cardMat.dispose()
        cache.set(key, target)
      }
      return {
        texture: target.texture,
        intensity: palette.envIntensity,
        palette,
      }
    },
    dispose() {
      for (const target of cache.values()) target.dispose()
      cache.clear()
    },
  }
}
