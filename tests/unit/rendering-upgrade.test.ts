import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as THREE from 'three'
import {
  createVolumetricFogUniforms,
  getAtmosphericFogConfig,
  syncVolumetricFogUniforms,
} from '../../src/core/rendering/atmospheric-fog.ts'
import { getHdriSkyPalette } from '../../src/core/rendering/hdri-environment.ts'
import { createEnvironmentalParticleSystem } from '../../src/core/rendering/particle-system.ts'
import { createSharedPbrTextures } from '../../src/core/rendering/pbr-textures.ts'
import { createPlanarReflectionSystem } from '../../src/core/rendering/planar-reflection.ts'
import {
  applyRendererColorManagement,
  createColorGradingUniforms,
  getColorGradingConfig,
  getQualityProfile,
  syncColorGradingUniforms,
} from '../../src/core/rendering/render-quality.ts'
import { createThreeResourceTracker } from '../../src/core/ride3d-utils.ts'
import type { RideLightingMode } from '../../src/core/tracking.ts'
import type { WeatherCondition } from '../../src/core/weather.ts'
import { createVehicleMaterial } from '../../src/features/city/vehicles/vehicle-material.ts'
import { paintAtlas } from '../../src/features/city/vehicles/vehicle-paint.ts'
import { createInfrastructureMaterials } from '../../src/features/metro/metro-infrastructure3d.ts'
import { createTunnelMaterials } from '../../src/features/metro/metro-tunnel3d.ts'

const LIGHTINGS: readonly RideLightingMode[] = ['day', 'sunset', 'night']
const WEATHERS: readonly WeatherCondition[] = ['clear', 'cloudy', 'rain', 'fog']

describe('Photorealistic 3D rendering core', () => {
  it('provides consistent quality profiles across desktop and low-power tiers', () => {
    const high = getQualityProfile('high')
    const balanced = getQualityProfile('balanced')
    const low = getQualityProfile('low')

    assert.equal(high.shadowEnabled, true)
    assert.ok(high.shadowMapSize >= balanced.shadowMapSize)
    assert.ok(high.planarReflectionEnabled)
    assert.equal(low.shadowEnabled, false)
    assert.equal(low.planarReflectionEnabled, false)
    assert.ok(high.maxParticles > balanced.maxParticles)
    assert.ok(balanced.maxParticles > low.maxParticles)
  })

  it('configures ACES Filmic color grading across all lighting and weather combinations', () => {
    const uniforms = createColorGradingUniforms()
    for (const lighting of LIGHTINGS) {
      for (const weather of WEATHERS) {
        const grade = getColorGradingConfig(lighting, weather)
        assert.ok(grade.exposure > 0.8 && grade.exposure < 1.4)
        assert.ok(grade.contrast >= 0.9 && grade.contrast <= 1.2)
        assert.ok(grade.saturation >= 0.8 && grade.saturation <= 1.2)
        syncColorGradingUniforms(uniforms, grade)
        assert.equal(uniforms.uGradeContrast.value, grade.contrast)
      }
    }

    const fakeRenderer = {
      outputColorSpace: '',
      toneMapping: 0,
      toneMappingExposure: 0,
      shadowMap: { type: 0 },
    } as unknown as THREE.WebGLRenderer
    applyRendererColorManagement(fakeRenderer, 'day', 'clear')
    assert.equal(fakeRenderer.outputColorSpace, THREE.SRGBColorSpace)
    assert.equal(fakeRenderer.toneMapping, THREE.ACESFilmicToneMapping)
    assert.equal(fakeRenderer.shadowMap.type, THREE.PCFShadowMap)
  })

  it('produces HDRI sky palettes with weather-responsive sun boost and cloud coverage', () => {
    for (const lighting of LIGHTINGS) {
      const clear = getHdriSkyPalette(lighting, 'clear')
      const cloudy = getHdriSkyPalette(lighting, 'cloudy')
      const rain = getHdriSkyPalette(lighting, 'rain')
      const fog = getHdriSkyPalette(lighting, 'fog')

      assert.ok(cloudy.cloudCoverage > clear.cloudCoverage)
      assert.ok(rain.cloudCoverage > cloudy.cloudCoverage)
      assert.ok(clear.sunDiskBoost > rain.sunDiskBoost)
      assert.ok(fog.envIntensity > 0)
    }
  })

  it('scales volumetric fog density by weather while keeping near-field clear', () => {
    const uniforms = createVolumetricFogUniforms()
    const sunDir = new THREE.Vector3(1, -1, 2).normalize()
    for (const lighting of LIGHTINGS) {
      const clear = getAtmosphericFogConfig(lighting, 'clear')
      const rain = getAtmosphericFogConfig(lighting, 'rain')
      const fog = getAtmosphericFogConfig(lighting, 'fog')

      assert.ok(rain.hazeAtOneKm > clear.hazeAtOneKm)
      assert.ok(fog.hazeAtOneKm > rain.hazeAtOneKm)
      assert.ok(clear.nearClearMeters > 0)
      assert.ok(fog.nearClearMeters > 0)
      syncVolumetricFogUniforms(uniforms, fog, sunDir, true)
      assert.equal(uniforms.uAtmoEnabled.value, 1)
    }
  })

  it('generates procedural PBR texture sets headless and disposes cleanly', () => {
    const pbr = createSharedPbrTextures()
    for (const set of [pbr.concrete, pbr.asphalt, pbr.brushedMetal]) {
      assert.ok(set.normalMap instanceof THREE.DataTexture)
      assert.ok(set.roughnessMap instanceof THREE.DataTexture)
      assert.equal(set.normalMap.image.width, 256)
      assert.equal(set.roughnessMap.image.width, 256)
    }
    assert.ok(pbr.concrete.aoMap instanceof THREE.DataTexture)
    assert.doesNotThrow(() => pbr.dispose())
  })

  it('skips planar reflection rendering when disabled or dry and disposes cleanly', () => {
    const reflections = createPlanarReflectionSystem()
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const mockRenderer = {} as THREE.WebGLRenderer
    reflections.update({
      renderer: mockRenderer,
      scene,
      camera,
      exclude: [],
      strength: 0,
      enabled: true,
      size: 256,
      everyNFrames: 1,
    })
    assert.equal(reflections.uniforms.uReflectStrength.value, 0)
    assert.equal(reflections.uniforms.uReflectTex.value, null)
    assert.doesNotThrow(() => reflections.dispose())
  })

  it('manages rain, ambient dust/leaves/mist, and vehicle spray particles with reduced motion', () => {
    const sys = createEnvironmentalParticleSystem({ maxParticles: 600 })
    sys.update({
      timeSec: 1.5,
      lighting: 'day',
      weather: 'rain',
      reducedMotion: false,
      originX: 0,
      originY: 0,
      baseZ: 0,
      viewportHeight: 900,
      maxParticles: 600,
      enabled: true,
    })
    assert.equal(sys.stats.rainActive, 600)
    assert.ok(sys.stats.ambientActive > 0)

    sys.updateVehicleEffects({
      vehicles: [{ x: 0, y: 0, z: 0, dx: 0, dy: 1, speedMps: 12 }],
      wetness: 1,
      timeSec: 1.5,
      lighting: 'day',
      enabled: true,
    })
    assert.equal(sys.stats.sprayActive, 2)

    sys.update({
      timeSec: 2,
      lighting: 'day',
      weather: 'rain',
      reducedMotion: true,
      originX: 0,
      originY: 0,
      baseZ: 0,
      viewportHeight: 900,
      maxParticles: 600,
      enabled: true,
    })
    assert.equal(sys.stats.rainActive, 0)
    assert.equal(sys.stats.ambientActive, 0)
    assert.doesNotThrow(() => sys.dispose())
  })

  it('builds physical vehicle and PBR infrastructure/tunnel materials cleanly in headless mode', () => {
    const tracker = createThreeResourceTracker()
    const pbr = createSharedPbrTextures(tracker)
    const atlas = paintAtlas(4, 4, () => {})
    tracker.trackTex(atlas.color)
    tracker.trackTex(atlas.surface)

    const vehicleMat = createVehicleMaterial(atlas, {
      fogUniforms: createVolumetricFogUniforms(),
      colorGrading: createColorGradingUniforms(),
    })
    assert.ok(vehicleMat.material instanceof THREE.MeshPhysicalMaterial)
    assert.equal(vehicleMat.material.clearcoat, 1)
    assert.doesNotThrow(() => vehicleMat.setLighting('night', 'rain'))

    const infra = createInfrastructureMaterials(tracker, 'day', pbr)
    assert.ok(infra.materials.concreteDeck.normalMap)
    assert.ok(infra.materials.roadFlyover.roughnessMap)
    assert.doesNotThrow(() => infra.applyWetness?.(1))
    assert.ok(infra.materials.roadFlyover.roughness < 0.4)

    const tunnel = createTunnelMaterials(tracker, 'day', pbr)
    assert.ok(tunnel.materials.lining.normalMap)
    assert.ok(tunnel.materials.portalConcrete.roughnessMap)

    tracker.disposeAll()
  })
})
