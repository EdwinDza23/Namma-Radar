import * as THREE from 'three'
import {
  injectVolumetricFog,
  type VolumetricFogUniforms,
} from '../../../core/rendering/atmospheric-fog.ts'
import {
  injectColorGrading,
  type ColorGradingUniforms,
} from '../../../core/rendering/render-quality.ts'
import type { RideLightingMode } from '../../../core/tracking.ts'
import type { WeatherCondition } from '../../../core/weather.ts'
import type { AtlasTextures } from './vehicle-paint.ts'

const LAMPS: Record<
  RideLightingMode,
  { head: number; tail: number; brake: number; cabin: number }
> = {
  day: { head: 0, tail: 0.02, brake: 1.15, cabin: 0 },
  sunset: { head: 2.4, tail: 0.78, brake: 2.35, cabin: 0.18 },
  night: { head: 4.8, tail: 1.2, brake: 3.6, cabin: 0.48 },
}

export type VehicleMaterial = {
  material: THREE.MeshPhysicalMaterial
  setLighting: (mode: RideLightingMode, weather?: WeatherCondition) => void
}

/**
 * Physically based clearcoat material shared by road vehicles and BMTC buses.
 * The atlas defines paint mask (R), gloss (G), and emissive lights (B); the shader derives
 * physically accurate roughness, metalness, clearcoat, lower-body road dust/AO, and rain wetness
 * so painted steel & glass gleam while rubber, tires, and dusty sills stay matte.
 */
export function createVehicleMaterial(
  atlas: AtlasTextures,
  options?: {
    fogUniforms?: VolumetricFogUniforms
    colorGrading?: ColorGradingUniforms
  },
): VehicleMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    map: atlas.color,
    envMapIntensity: 1.35,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
    reflectivity: 0.75,
    ior: 1.52,
  })
  const uniforms = {
    surfaceMap: { value: atlas.surface },
    lampPower: { value: new THREE.Vector4() },
    wetness: { value: 0 },
  }
  const setLighting = (mode: RideLightingMode, weather: WeatherCondition = 'clear') => {
    const { head, tail, brake, cabin } = LAMPS[mode]
    const wetBoost = weather === 'rain' ? 1.22 : weather === 'fog' ? 1.15 : 1
    uniforms.lampPower.value.set(
      head > 0 ? head * wetBoost : weather === 'rain' ? 1.65 : 0,
      tail * wetBoost + (weather === 'rain' ? 0.35 : 0),
      brake,
      cabin + (weather === 'rain' ? 0.08 : 0),
    )
    uniforms.wetness.value = weather === 'rain' ? 1 : weather === 'fog' ? 0.25 : 0
  }
  setLighting('day')
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = `
      attribute vec4 axle;
      attribute vec4 arch;
      #ifdef USE_INSTANCING
        attribute vec4 motion;
      #else
        uniform vec4 motion;
      #endif
      varying vec3 vSpot;
      varying vec4 vArch;
      varying float vBrake;
      vec3 turnWheel(vec3 v) {
        float roll = -motion.x / axle.z;
        v.yz = mat2(cos(roll), sin(roll), -sin(roll), cos(roll)) * v.yz;
        if (axle.w > 1.5) v.xy = mat2(cos(motion.y), sin(motion.y), -sin(motion.y), cos(motion.y)) * v.xy;
        return v;
      }
      ${shader.vertexShader
        .replace(
          '#include <beginnormal_vertex>',
          '#include <beginnormal_vertex>\nif (axle.w > 0.5) objectNormal = turnWheel(objectNormal);',
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          if (axle.w > 0.5) transformed = axle.xyz + turnWheel(position - axle.xyz);
          vSpot = position;
          vArch = arch;
          vBrake = motion.z;`,
        )}`
    shader.fragmentShader = `
      uniform sampler2D surfaceMap;
      uniform vec4 lampPower;
      uniform float wetness;
      varying vec3 vSpot;
      varying vec4 vArch;
      varying float vBrake;
      ${shader.fragmentShader
        .replace(
          '#include <map_fragment>',
          `
          if (vArch.z > 0.0 && abs(vSpot.x) > 0.3) {
            vec2 gap = vec2(min(abs(vSpot.y - vArch.x), abs(vSpot.y - vArch.y)), vSpot.z - vArch.w);
            if (dot(gap, gap) < vArch.z * vArch.z) discard;
          }
          vec4 surface = texture2D(surfaceMap, vMapUv);
          vec3 drawn = texture2D(map, vMapUv).rgb;
          vec3 painted = vec3(1.0);
          #if defined(USE_COLOR) || defined(USE_INSTANCING_COLOR)
            painted = vColor.rgb;
          #endif
          diffuseColor.rgb = mix(drawn, drawn * painted, surface.r);
          // Road dust creeps up from the sills; wet rain darkens paint & tires naturally
          float dust = 0.32 * smoothstep(0.75, 0.1, vSpot.z) * (1.0 - surface.b);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.28, 0.23, 0.18), dust * (1.0 - wetness * 0.45));
          diffuseColor.rgb *= mix(1.0, 0.86, wetness * (1.0 - surface.b));
          // Subtle undercarriage & sill contact ambient occlusion
          float vehicleAo = mix(0.66, 1.0, smoothstep(0.08, 0.58, vSpot.z));`,
        )
        .replace('#include <color_fragment>', '')
        .replace(
          '#include <roughnessmap_fragment>',
          `float baseRough = 1.0 - surface.g;
          float dustyRough = mix(baseRough, 0.92, dust * (1.0 - wetness * 0.5));
          float roughnessFactor = mix(dustyRough, max(0.06, dustyRough * 0.42), wetness);`,
        )
        .replace(
          '#include <metalnessmap_fragment>',
          `// Bare chrome/alloy/steel patches are neutral bright & glossy with zero paint mask
          float neutralChroma = 1.0 - clamp((max(drawn.r, max(drawn.g, drawn.b)) - min(drawn.r, min(drawn.g, drawn.b))) * 4.0, 0.0, 1.0);
          float lumaMat = dot(drawn, vec3(0.299, 0.587, 0.114));
          float isBareMetal = (1.0 - surface.r) * (1.0 - step(0.15, surface.b)) * smoothstep(0.32, 0.62, lumaMat) * smoothstep(0.55, 0.82, surface.g) * neutralChroma;
          float isMetallicPaint = surface.r * 0.22;
          float metalnessFactor = clamp(isBareMetal * 0.92 + isMetallicPaint, 0.0, 0.96);`,
        )
        .replace(
          '#include <lights_physical_fragment>',
          `#include <lights_physical_fragment>
          #ifdef USE_CLEARCOAT
            // Glossy car paint & glass carry physical clearcoat; rubber, dust & fabric stay matte
            float coatMask = smoothstep(0.45, 0.82, surface.g) * (1.0 - dust * 0.85);
            material.clearcoat = max(coatMask, wetness * 0.65);
            material.clearcoatRoughness = mix(mix(0.28, 0.05, surface.g), 0.04, wetness);
          #endif`,
        )
        .replace(
          '#include <aomap_fragment>',
          `#include <aomap_fragment>
          reflectedLight.indirectDiffuse *= vehicleAo;
          reflectedLight.indirectSpecular *= mix(0.75, 1.0, vehicleAo);`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `
          float forward = step(0.0, vSpot.y);
          totalEmissiveRadiance += drawn * smoothstep(0.62, 0.95, surface.b) * mix(lampPower.y + vBrake * lampPower.z, lampPower.x, forward);
          totalEmissiveRadiance += vec3(1.0, 0.82, 0.56) * smoothstep(0.1, 0.22, surface.b) * smoothstep(0.5, 0.3, surface.b) * lampPower.w;`,
        )}`
    if (options?.colorGrading) injectColorGrading(shader, options.colorGrading)
    if (options?.fogUniforms) injectVolumetricFog(shader, options.fogUniforms)
    if (!shader.uniforms.motion) shader.uniforms.motion = { value: new THREE.Vector4() }
  }
  const hasFog = Boolean(options?.fogUniforms)
  const hasGrade = Boolean(options?.colorGrading)
  material.customProgramCacheKey = () => `road-vehicle-pbr:${hasFog ? 1 : 0}:${hasGrade ? 1 : 0}`
  return { material, setLighting }
}
