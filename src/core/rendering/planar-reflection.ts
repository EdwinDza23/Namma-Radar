import * as THREE from 'three'

export type PlanarReflectionUniforms = {
  uReflectTex: { value: THREE.Texture | null }
  uReflectMatrix: { value: THREE.Matrix4 }
  uReflectStrength: { value: number }
}

export type PlanarReflectionSystem = {
  uniforms: PlanarReflectionUniforms
  /**
   * Updates the horizontal z = 0 reflection render target by mirroring the camera across z = 0.
   * Safely preserves and restores MapLibre's viewport, scissor, and render target bindings.
   */
  update: (params: {
    renderer: THREE.WebGLRenderer
    scene: THREE.Scene
    camera: THREE.Camera
    /** Objects hidden from the reflection pass (e.g. ground plane, particles, fog overlays). */
    exclude: readonly THREE.Object3D[]
    /** Reflection strength 0..1 (typically driven by road wetness / weather). */
    strength: number
    enabled: boolean
    size: number
    everyNFrames: number
  }) => void
  dispose: () => void
}

const BIAS_MATRIX = new THREE.Matrix4().set(
  0.5, 0.0, 0.0, 0.5,
  0.0, 0.5, 0.0, 0.5,
  0.0, 0.0, 0.5, 0.5,
  0.0, 0.0, 0.0, 1.0,
)

/**
 * Selective, MapLibre-safe horizontal planar reflection pass (z = 0 road plane).
 * Throttled and automatically skipped when dry, underground, or on low-end quality tiers.
 */
export function createPlanarReflectionSystem(): PlanarReflectionSystem {
  let target: THREE.WebGLRenderTarget | undefined
  let targetSize = 0
  let frameCounter = 0

  const mirrorCamera = new THREE.Camera()
  const reflectMat = new THREE.Matrix4().makeScale(1, 1, -1)
  const clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0.02)
  const savedViewport = new THREE.Vector4()
  const savedScissor = new THREE.Vector4()
  const savedVisibility: { object: THREE.Object3D; visible: boolean }[] = []

  const uniforms: PlanarReflectionUniforms = {
    uReflectTex: { value: null },
    uReflectMatrix: { value: new THREE.Matrix4() },
    uReflectStrength: { value: 0 },
  }

  const ensureTarget = (size: number) => {
    const safeSize = Math.max(64, Math.min(1024, Math.round(size)))
    if (target && targetSize === safeSize) return target
    target?.dispose()
    target = new THREE.WebGLRenderTarget(safeSize, safeSize, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      type: THREE.UnsignedByteType,
    })
    target.texture.generateMipmaps = false
    targetSize = safeSize
    uniforms.uReflectTex.value = target.texture
    return target
  }

  return {
    uniforms,
    update({ renderer, scene, camera, exclude, strength, enabled, size, everyNFrames }) {
      const clampedStrength = enabled ? Math.max(0, Math.min(1, strength)) : 0
      uniforms.uReflectStrength.value = clampedStrength
      if (!enabled || clampedStrength < 0.02 || size < 64) return

      frameCounter++
      if (everyNFrames > 1 && target && frameCounter % everyNFrames !== 0) {
        return
      }

      const rt = ensureTarget(size)

      // Mirror posed camera across the horizontal z = 0 road plane
      mirrorCamera.matrixAutoUpdate = false
      mirrorCamera.matrixWorldAutoUpdate = false
      mirrorCamera.matrixWorld.multiplyMatrices(reflectMat, camera.matrixWorld)
      mirrorCamera.matrixWorldInverse.copy(mirrorCamera.matrixWorld).invert()
      mirrorCamera.projectionMatrix.copy(camera.projectionMatrix)
      mirrorCamera.projectionMatrixInverse.copy(camera.projectionMatrixInverse)

      // Projective texture matrix mapping world-space road points into reflection UV space
      uniforms.uReflectMatrix.value
        .copy(BIAS_MATRIX)
        .multiply(mirrorCamera.projectionMatrix)
        .multiply(mirrorCamera.matrixWorldInverse)

      // MapLibre drew last in this shared context, so what Three.js believes is bound is out of date
      renderer.resetState()
      const prevTarget = renderer.getRenderTarget()
      const prevAutoClear = renderer.autoClear
      const prevShadowAuto = renderer.shadowMap.autoUpdate
      const prevLocalClip = renderer.localClippingEnabled
      const prevClippingPlanes = renderer.clippingPlanes
      renderer.getViewport(savedViewport)
      renderer.getScissor(savedScissor)
      const prevScissorTest = renderer.getScissorTest()

      savedVisibility.length = 0
      for (const obj of exclude) {
        savedVisibility.push({ object: obj, visible: obj.visible })
        obj.visible = false
      }

      try {
        renderer.setRenderTarget(rt)
        renderer.setScissorTest(false)
        renderer.setViewport(0, 0, rt.width, rt.height)
        renderer.autoClear = false
        renderer.shadowMap.autoUpdate = false
        renderer.localClippingEnabled = true
        renderer.clippingPlanes = [clipPlane]
        renderer.clear(true, true, false)
        renderer.render(scene, mirrorCamera)
      } finally {
        for (const item of savedVisibility) item.object.visible = item.visible
        savedVisibility.length = 0
        renderer.clippingPlanes = prevClippingPlanes
        renderer.localClippingEnabled = prevLocalClip
        renderer.shadowMap.autoUpdate = prevShadowAuto
        renderer.autoClear = prevAutoClear
        renderer.setRenderTarget(prevTarget)
        renderer.setScissorTest(prevScissorTest)
        renderer.setScissor(savedScissor)
        renderer.setViewport(savedViewport)
      }
    },
    dispose() {
      target?.dispose()
      target = undefined
      targetSize = 0
      uniforms.uReflectTex.value = null
      uniforms.uReflectStrength.value = 0
    },
  }
}
