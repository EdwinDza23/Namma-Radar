import * as THREE from 'three'
import type { ThreeResourceTracker } from '../ride3d-utils.ts'

export type PbrTextureSet = {
  roughnessMap: THREE.Texture
  normalMap: THREE.Texture
  aoMap?: THREE.Texture
}

export type SharedPbrTextures = {
  concrete: PbrTextureSet
  asphalt: PbrTextureSet
  brushedMetal: PbrTextureSet
  dispose: () => void
}

function createPrng(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 4294967296
  }
}

function makeTileableNoise(size: number, cells: number, seed: number): Float32Array {
  const rand = createPrng(seed)
  const grid = Float32Array.from({ length: cells * cells }, rand)
  const out = new Float32Array(size * size)
  for (let y = 0; y < size; y++) {
    const gy = (y / size) * cells
    const y0 = Math.floor(gy) % cells
    const y1 = (y0 + 1) % cells
    const fy = gy - Math.floor(gy)
    const sy = fy * fy * (3 - 2 * fy)
    for (let x = 0; x < size; x++) {
      const gx = (x / size) * cells
      const x0 = Math.floor(gx) % cells
      const x1 = (x0 + 1) % cells
      const fx = gx - Math.floor(gx)
      const sx = fx * fx * (3 - 2 * fx)
      const a = grid[y0 * cells + x0]!
      const b = grid[y0 * cells + x1]!
      const c = grid[y1 * cells + x0]!
      const d = grid[y1 * cells + x1]!
      out[y * size + x] = (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy
    }
  }
  return out
}

function heightToNormalData(height: Float32Array, size: number, strength: number): Uint8Array {
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size
    const yp = (y + 1) % size
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size
      const xp = (x + 1) % size
      const dx = (height[y * size + xp]! - height[y * size + xm]!) * strength
      const dy = (height[yp * size + x]! - height[ym * size + x]!) * strength
      const nx = -dx
      const ny = -dy
      const nz = 1.0
      const invLen = 1 / Math.hypot(nx, ny, nz)
      const i = (y * size + x) * 4
      data[i] = Math.round((nx * invLen * 0.5 + 0.5) * 255)
      data[i + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255)
      data[i + 2] = Math.round((nz * invLen * 0.5 + 0.5) * 255)
      data[i + 3] = 255
    }
  }
  return data
}

function createLinearDataTexture(data: Uint8Array, size: number, anisotropy = 4): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = anisotropy
  tex.needsUpdate = true
  return tex
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value * 255)))
}

/**
 * Generates shared procedural PBR normal, roughness, and ambient-occlusion maps for
 * architectural concrete (viaducts, piers, stations), asphalt, and brushed stainless steel.
 * Uses pure typed arrays so it works identically in browsers and headless Node tests.
 */
export function createSharedPbrTextures(
  tracker?: ThreeResourceTracker,
  anisotropy = 4,
): SharedPbrTextures {
  const size = 256
  const owned: THREE.Texture[] = []
  const register = (tex: THREE.DataTexture) => {
    owned.push(tex)
    return tracker ? tracker.trackTex(tex) : tex
  }

  // --- Concrete (precast formwork panels + weathered aggregate + joint AO) ---
  const cMacro = makeTileableNoise(size, 6, 101)
  const cMid = makeTileableNoise(size, 18, 203)
  const cFine = makeTileableNoise(size, 56, 307)
  const cHeight = new Float32Array(size * size)
  const cRoughData = new Uint8Array(size * size * 4)
  const cAoData = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    const seamY = Math.min(y % 64, 64 - (y % 64))
    const joint = seamY < 2 ? 1 - seamY / 2 : 0
    for (let x = 0; x < size; x++) {
      const idx = y * size + x
      const seamX = Math.min(x % 128, 128 - (x % 128))
      const vJoint = seamX < 1.5 ? 1 - seamX / 1.5 : 0
      const jointMask = Math.max(joint, vJoint * 0.75)
      const h = 0.52 * cMacro[idx]! + 0.3 * cMid[idx]! + 0.18 * cFine[idx]! - jointMask * 0.38
      cHeight[idx] = h
      const rough = Math.min(1, Math.max(0.55, 0.78 + (cMid[idx]! - 0.5) * 0.24 + jointMask * 0.14))
      const rByte = clampByte(rough)
      const ao = Math.min(1, Math.max(0.55, 0.96 - jointMask * 0.32 - (1 - cMacro[idx]!) * 0.08))
      const aoByte = clampByte(ao)
      const i = idx * 4
      cRoughData[i] = cRoughData[i + 1] = cRoughData[i + 2] = rByte
      cRoughData[i + 3] = 255
      cAoData[i] = cAoData[i + 1] = cAoData[i + 2] = aoByte
      cAoData[i + 3] = 255
    }
  }
  const concrete: PbrTextureSet = {
    roughnessMap: register(createLinearDataTexture(cRoughData, size, anisotropy)),
    normalMap: register(createLinearDataTexture(heightToNormalData(cHeight, size, 3.2), size, anisotropy)),
    aoMap: register(createLinearDataTexture(cAoData, size, anisotropy)),
  }

  // --- Asphalt (coarse aggregate normal + smoother worn wheel-track roughness) ---
  const aMacro = makeTileableNoise(size, 8, 409)
  const aGrain = makeTileableNoise(size, 64, 521)
  const aFine = makeTileableNoise(size, 96, 613)
  const aHeight = new Float32Array(size * size)
  const aRoughData = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x
      const h = 0.28 * aMacro[idx]! + 0.44 * aGrain[idx]! + 0.28 * aFine[idx]!
      aHeight[idx] = h
      // Patchy tar areas are smoother than dusty aggregate
      const tar = Math.max(0, aMacro[idx]! - 0.56) * 1.4
      const rough = Math.min(0.98, Math.max(0.45, 0.86 - tar * 0.28 + (aGrain[idx]! - 0.5) * 0.18))
      const rByte = clampByte(rough)
      const i = idx * 4
      aRoughData[i] = aRoughData[i + 1] = aRoughData[i + 2] = rByte
      aRoughData[i + 3] = 255
    }
  }
  const asphalt: PbrTextureSet = {
    roughnessMap: register(createLinearDataTexture(aRoughData, size, anisotropy)),
    normalMap: register(createLinearDataTexture(heightToNormalData(aHeight, size, 4.2), size, anisotropy)),
  }

  // --- Brushed stainless steel / painted coach skin (for Namma Metro cars) ---
  const mRand = createPrng(719)
  const mHeight = new Float32Array(size * size)
  const mRoughData = new Uint8Array(size * size * 4)
  const streak = new Float32Array(size)
  for (let y = 0; y < size; y++) {
    streak[y] = (mRand() - 0.5) * 0.5 + (Math.sin(y * 0.35) * 0.2)
  }
  for (let y = 0; y < size; y++) {
    const seamY = Math.min(y % 128, 128 - (y % 128))
    const panelSeam = seamY < 1.2 ? 1 - seamY / 1.2 : 0
    for (let x = 0; x < size; x++) {
      const idx = y * size + x
      const brushed = streak[y]! * 0.65 + (mRand() - 0.5) * 0.12
      mHeight[idx] = 0.5 + brushed * 0.15 - panelSeam * 0.45
      const rough = Math.min(0.75, Math.max(0.18, 0.32 + brushed * 0.12 + panelSeam * 0.32))
      const rByte = clampByte(rough)
      const i = idx * 4
      mRoughData[i] = mRoughData[i + 1] = mRoughData[i + 2] = rByte
      mRoughData[i + 3] = 255
    }
  }
  const brushedMetal: PbrTextureSet = {
    roughnessMap: register(createLinearDataTexture(mRoughData, size, anisotropy)),
    normalMap: register(createLinearDataTexture(heightToNormalData(mHeight, size, 1.8), size, anisotropy)),
  }

  return {
    concrete,
    asphalt,
    brushedMetal,
    dispose() {
      if (tracker) return // Managed by caller's resource tracker
      for (const tex of owned) tex.dispose()
    },
  }
}
