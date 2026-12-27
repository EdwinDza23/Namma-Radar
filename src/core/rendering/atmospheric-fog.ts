import * as THREE from 'three'
import type { RideLightingMode } from '../tracking.ts'
import type { WeatherCondition } from '../weather.ts'

export type AtmosphericFogConfig = {
  color: number
  scatterColor: number
  hazeAtOneKm: number
  heightFalloff: number
  scatterStrength: number
  nearClearMeters: number
}

const FOG_BASE: Record<RideLightingMode, AtmosphericFogConfig> = {
  day: {
    color: 0xd0dde8,
    scatterColor: 0xfff0d4,
    hazeAtOneKm: 0.32,
    heightFalloff: 0.016,
    scatterStrength: 0.24,
    nearClearMeters: 42,
  },
  sunset: {
    color: 0xd6ae96,
    scatterColor: 0xffba78,
    hazeAtOneKm: 0.4,
    heightFalloff: 0.014,
    scatterStrength: 0.42,
    nearClearMeters: 36,
  },
  night: {
    color: 0x162238,
    scatterColor: 0x3b5880,
    hazeAtOneKm: 0.38,
    heightFalloff: 0.018,
    scatterStrength: 0.16,
    nearClearMeters: 32,
  },
}

export function getAtmosphericFogConfig(
  lighting: RideLightingMode,
  weather: WeatherCondition = 'clear',
): AtmosphericFogConfig {
  const base = FOG_BASE[lighting]
  if (weather === 'clear') return base
  if (weather === 'cloudy') {
    return {
      ...base,
      color: lighting === 'night' ? 0x1c283b : lighting === 'sunset' ? 0xa98e89 : 0xc6d1db,
      hazeAtOneKm: Math.min(0.6, base.hazeAtOneKm * 1.24),
      scatterStrength: base.scatterStrength * 0.42,
    }
  }
  if (weather === 'rain') {
    return {
      ...base,
      color: lighting === 'night' ? 0x111c2c : lighting === 'sunset' ? 0x5c5868 : 0x8a9aa8,
      hazeAtOneKm: Math.min(0.68, base.hazeAtOneKm * 1.5),
      heightFalloff: 0.011,
      scatterStrength: base.scatterStrength * 0.22,
      nearClearMeters: 22,
    }
  }
  // fog — noticeably denser aerial perspective while keeping foreground navigation crisp
  return {
    ...base,
    color: lighting === 'night' ? 0x243144 : lighting === 'sunset' ? 0xb8a095 : 0xd5dfe6,
    hazeAtOneKm: Math.min(0.84, base.hazeAtOneKm * 2.15),
    heightFalloff: 0.01,
    scatterStrength: base.scatterStrength * 0.3,
    nearClearMeters: 18,
  }
}

export type VolumetricFogUniforms = {
  uAtmoSunDir: { value: THREE.Vector3 }
  uAtmoScatterColor: { value: THREE.Color }
  uAtmoScatterStrength: { value: number }
  uAtmoNearClear: { value: number }
  uAtmoEnabled: { value: number }
}

export function createVolumetricFogUniforms(): VolumetricFogUniforms {
  return {
    uAtmoSunDir: { value: new THREE.Vector3(0.4, -0.55, 0.72).normalize() },
    uAtmoScatterColor: { value: new THREE.Color(FOG_BASE.day.scatterColor) },
    uAtmoScatterStrength: { value: FOG_BASE.day.scatterStrength },
    uAtmoNearClear: { value: FOG_BASE.day.nearClearMeters },
    uAtmoEnabled: { value: 1 },
  }
}

export function syncVolumetricFogUniforms(
  uniforms: VolumetricFogUniforms,
  config: AtmosphericFogConfig,
  sunDirection: THREE.Vector3,
  enabled: boolean,
): void {
  uniforms.uAtmoSunDir.value.copy(sunDirection).normalize()
  uniforms.uAtmoScatterColor.value.setHex(config.scatterColor)
  uniforms.uAtmoScatterStrength.value = config.scatterStrength
  uniforms.uAtmoNearClear.value = config.nearClearMeters
  uniforms.uAtmoEnabled.value = enabled ? 1 : 0
}

/**
 * Enhances Three.js's built-in FogExp2 chunk with near-field navigation clarity and
 * subtle sunward Mie in-scattering for cinematic volumetric depth.
 */
export function injectVolumetricFog(
  shader: { vertexShader: string; fragmentShader: string; uniforms: Record<string, THREE.IUniform> },
  uniforms: VolumetricFogUniforms,
): void {
  Object.assign(shader.uniforms, uniforms)
  if (!shader.vertexShader.includes('vAtmoWorldPos')) {
    shader.vertexShader = `varying vec3 vAtmoWorldPos;\n${shader.vertexShader.replace(
      '#include <project_vertex>',
      `#include <project_vertex>
      vec4 atmoPos = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        atmoPos = instanceMatrix * atmoPos;
      #endif
      vAtmoWorldPos = (modelMatrix * atmoPos).xyz;`,
    )}`
  }
  shader.fragmentShader = `
varying vec3 vAtmoWorldPos;
uniform vec3 uAtmoSunDir;
uniform vec3 uAtmoScatterColor;
uniform float uAtmoScatterStrength;
uniform float uAtmoNearClear;
uniform float uAtmoEnabled;
${shader.fragmentShader.replace(
  '#include <fog_fragment>',
  `#ifdef USE_FOG
    #ifdef FOG_EXP2
      float fogDist = max(0.0, vFogDepth - uAtmoNearClear);
      float heightFactor = mix(1.18, 0.72, clamp(vAtmoWorldPos.z / 75.0, 0.0, 1.0));
      float dScaled = fogDensity * fogDist * mix(1.0, heightFactor, uAtmoEnabled);
      float fogFactor = 1.0 - exp(-dScaled * dScaled);
      vec3 finalFogColor = fogColor;
      if (uAtmoEnabled > 0.5 && uAtmoScatterStrength > 0.001) {
        vec3 rayDir = normalize(vAtmoWorldPos - cameraPosition);
        float sunAlign = max(dot(rayDir, uAtmoSunDir), 0.0);
        float scatter = pow(sunAlign, 5.0) * uAtmoScatterStrength;
        finalFogColor = mix(fogColor, uAtmoScatterColor, clamp(scatter, 0.0, 0.75));
      }
      gl_FragColor.rgb = mix(gl_FragColor.rgb, finalFogColor, clamp(fogFactor, 0.0, 0.92));
    #else
      float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
      gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fogFactor);
    #endif
  #endif`,
)}`
}
