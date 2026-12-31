import * as THREE from 'three'
import type { RideLightingMode } from '../tracking.ts'
import type { WeatherCondition } from '../weather.ts'

export type RenderQualityTier = 'high' | 'balanced' | 'low'

export type RenderQualityProfile = {
  tier: RenderQualityTier
  shadowEnabled: boolean
  shadowMapSize: number
  shadowRadius: number
  shadowReachMeters: number
  pmremResolution: number
  planarReflectionEnabled: boolean
  planarReflectionSize: number
  planarReflectionEveryNFrames: number
  maxParticles: number
  anisotropy: number
  volumetricFogEnabled: boolean
  cityVisibleMeters: number
  sharpPhotoMeters: number
  clearPhotoMeters: number
  treeDetailMeters: readonly [number, number]
  rainDropletsEnabled: boolean
}

export const RENDER_QUALITY_PROFILES: Record<RenderQualityTier, RenderQualityProfile> = {
  high: {
    tier: 'high',
    shadowEnabled: true,
    shadowMapSize: 2048,
    shadowRadius: 3.2,
    shadowReachMeters: 185,
    pmremResolution: 256,
    planarReflectionEnabled: true,
    planarReflectionSize: 512,
    planarReflectionEveryNFrames: 1,
    maxParticles: 1600,
    anisotropy: 8,
    volumetricFogEnabled: true,
    cityVisibleMeters: 1050,
    sharpPhotoMeters: 130,
    clearPhotoMeters: 460,
    treeDetailMeters: [75, 220],
    rainDropletsEnabled: true,
  },
  balanced: {
    tier: 'balanced',
    shadowEnabled: true,
    shadowMapSize: 1536,
    shadowRadius: 2.6,
    shadowReachMeters: 170,
    pmremResolution: 128,
    planarReflectionEnabled: true,
    planarReflectionSize: 256,
    planarReflectionEveryNFrames: 2,
    maxParticles: 900,
    anisotropy: 4,
    volumetricFogEnabled: true,
    cityVisibleMeters: 950,
    sharpPhotoMeters: 110,
    clearPhotoMeters: 420,
    treeDetailMeters: [60, 190],
    rainDropletsEnabled: false,
  },
  low: {
    tier: 'low',
    shadowEnabled: false,
    shadowMapSize: 0,
    shadowRadius: 1,
    shadowReachMeters: 120,
    pmremResolution: 64,
    planarReflectionEnabled: false,
    planarReflectionSize: 0,
    planarReflectionEveryNFrames: 4,
    maxParticles: 360,
    anisotropy: 2,
    volumetricFogEnabled: false,
    cityVisibleMeters: 560,
    sharpPhotoMeters: 0,
    clearPhotoMeters: 200,
    treeDetailMeters: [0, 160],
    rainDropletsEnabled: false,
  },
}

const QUALITY_STORAGE_KEY = 'namma-radar:render-quality'

function isQualityTier(value: unknown): value is RenderQualityTier {
  return value === 'high' || value === 'balanced' || value === 'low'
}

/** The tier a test or benchmark set for this page. It also stays fixed, however slow the ride gets. */
export function forcedRenderQualityTier(): RenderQualityTier | undefined {
  if (typeof window === 'undefined') return undefined
  const forced = (window as { __nammaRadarQuality?: unknown }).__nammaRadarQuality
  return isQualityTier(forced) ? forced : undefined
}

/**
 * Selects an initial quality tier based on explicit user override, viewport, CPU cores, and memory.
 */
export function detectRenderQualityTier(compact?: boolean): RenderQualityTier {
  if (typeof window !== 'undefined') {
    const forced = forcedRenderQualityTier()
    if (forced) return forced
    try {
      const saved = window.localStorage?.getItem(QUALITY_STORAGE_KEY)
      if (isQualityTier(saved)) return saved
    } catch {
      // Ignore storage errors (private mode / sandboxes).
    }
    const cores = navigator.hardwareConcurrency ?? 4
    const memory = (navigator as { deviceMemory?: number }).deviceMemory
    const width = window.innerWidth
    if (compact || width <= 720 || cores <= 2 || (memory !== undefined && memory <= 4)) {
      return 'low'
    }
    if (cores >= 8 && (memory === undefined || memory >= 8) && width >= 1280) {
      return 'high'
    }
    return 'balanced'
  }
  return compact ? 'low' : 'balanced'
}

export function getQualityProfile(tier: RenderQualityTier): RenderQualityProfile {
  return RENDER_QUALITY_PROFILES[tier]
}

export type ColorGradingConfig = {
  exposure: number
  contrast: number
  saturation: number
  /** Multiplicative RGB balance (subtle warm/cool daylight grade). */
  balance: readonly [number, number, number]
  /** Soft highlight lift tint for subtle filmic roll-off. */
  highlightTint: readonly [number, number, number]
}

/**
 * Cinematic ACES Filmic exposure and subtle color-grading presets tuned to keep
 * BMTC liveries, Namma Metro colors, buildings, roads, and vegetation natural.
 */
export function getColorGradingConfig(
  lighting: RideLightingMode,
  weather: WeatherCondition = 'clear',
): ColorGradingConfig {
  const base: ColorGradingConfig =
    lighting === 'day'
      ? {
          exposure: 1.04,
          contrast: 1.04,
          saturation: 1.03,
          balance: [1.01, 1.0, 0.99],
          highlightTint: [1.02, 1.0, 0.97],
        }
      : lighting === 'sunset'
        ? {
            exposure: 1.08,
            contrast: 1.06,
            saturation: 1.05,
            balance: [1.05, 0.99, 0.94],
            highlightTint: [1.06, 0.98, 0.9],
          }
        : {
            exposure: 1.16,
            contrast: 1.07,
            saturation: 1.02,
            balance: [0.95, 0.99, 1.06],
            highlightTint: [0.96, 1.0, 1.06],
          }

  if (weather === 'cloudy') {
    return {
      exposure: base.exposure * 1.04,
      contrast: base.contrast * 0.98,
      saturation: base.saturation * 0.94,
      balance: [base.balance[0] * 0.98, base.balance[1], base.balance[2] * 1.03],
      highlightTint: [0.99, 1.0, 1.02],
    }
  }
  if (weather === 'rain') {
    return {
      exposure: base.exposure * 1.02,
      contrast: base.contrast * 1.03,
      saturation: base.saturation * 0.95,
      balance: [base.balance[0] * 0.94, base.balance[1] * 0.99, base.balance[2] * 1.06],
      highlightTint: [0.95, 0.99, 1.05],
    }
  }
  if (weather === 'fog') {
    return {
      exposure: base.exposure * 1.03,
      contrast: base.contrast * 0.95,
      saturation: base.saturation * 0.88,
      balance: [base.balance[0] * 0.99, base.balance[1] * 1.0, base.balance[2] * 1.02],
      highlightTint: [1.0, 1.0, 1.01],
    }
  }
  return base
}

/**
 * Applies hardware ACES Filmic tone mapping and calibrated exposure to the shared
 * MapLibre/Three.js WebGLRenderer without altering MapLibre's framebuffer compositing.
 */
export function applyRendererColorManagement(
  renderer: THREE.WebGLRenderer,
  lighting: RideLightingMode,
  weather: WeatherCondition = 'clear',
): ColorGradingConfig {
  const grade = getColorGradingConfig(lighting, weather)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = grade.exposure
  // Three.js r187 removed PCFSoftShadowMap; PCFShadowMap with shadow.radius delivers soft shadows.
  renderer.shadowMap.type = THREE.PCFShadowMap
  return grade
}

export type ColorGradingUniforms = {
  uGradeContrast: { value: number }
  uGradeSaturation: { value: number }
  uGradeBalance: { value: THREE.Vector3 }
  uGradeHighlight: { value: THREE.Vector3 }
}

export function createColorGradingUniforms(): ColorGradingUniforms {
  return {
    uGradeContrast: { value: 1.04 },
    uGradeSaturation: { value: 1.03 },
    uGradeBalance: { value: new THREE.Vector3(1.01, 1.0, 0.99) },
    uGradeHighlight: { value: new THREE.Vector3(1.02, 1.0, 0.97) },
  }
}

export function syncColorGradingUniforms(
  uniforms: ColorGradingUniforms,
  grade: ColorGradingConfig,
): void {
  uniforms.uGradeContrast.value = grade.contrast
  uniforms.uGradeSaturation.value = grade.saturation
  uniforms.uGradeBalance.value.set(grade.balance[0], grade.balance[1], grade.balance[2])
  uniforms.uGradeHighlight.value.set(
    grade.highlightTint[0],
    grade.highlightTint[1],
    grade.highlightTint[2],
  )
}

/**
 * GLSL snippet injected right after `#include <tonemapping_fragment>` for subtle cinematic
 * contrast, saturation, and highlight balance without expensive full-screen post passes.
 */
export const COLOR_GRADING_PARS_GLSL = /* glsl */ `
uniform float uGradeContrast;
uniform float uGradeSaturation;
uniform vec3 uGradeBalance;
uniform vec3 uGradeHighlight;
vec3 applyNammaGrade(vec3 c) {
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  vec3 graded = mix(vec3(luma), c, uGradeSaturation);
  // Subtle pivot contrast keeping blacks clean and highlights unclipped
  graded = max(vec3(0.0), (graded - 0.18) * uGradeContrast + 0.18);
  graded *= mix(uGradeBalance, uGradeHighlight, smoothstep(0.35, 0.95, luma));
  return graded;
}
`

export function injectColorGrading(
  shader: { fragmentShader: string; uniforms: Record<string, THREE.IUniform> },
  uniforms: ColorGradingUniforms,
): void {
  Object.assign(shader.uniforms, uniforms)
  shader.fragmentShader = `${COLOR_GRADING_PARS_GLSL}\n${shader.fragmentShader.replace(
    '#include <tonemapping_fragment>',
    `#include <tonemapping_fragment>
    gl_FragColor.rgb = applyNammaGrade(gl_FragColor.rgb);`,
  )}`
}
