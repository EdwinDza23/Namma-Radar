import type { MercatorCoordinate } from 'maplibre-gl'
import type * as THREE from 'three'
import type { RideLightingMode } from '../../core/tracking.ts'

/** Injected corridor/track dimensions so 3D event plugins stay decoupled from Metro constants. */
export type TrackGeometrySpec = {
  deckHalfWidthMeters: number
  trackHalfSpacingMeters: number
  railHalfGaugeMeters?: number
  stationHalfWidthMeters?: number
}

/** Minimal structural track-frame sampler contract passed by host 3D renderers. */
export type Event3DFrameSample = {
  x: number
  y: number
  dx: number
  dy: number
  nx: number
  ny: number
  angle: number
}

export type Event3DFrameSampler = {
  readonly totalLength: number
  sampleAt: (distMeters: number) => Event3DFrameSample
  projectPoint: (x: number, y: number) => { distMeters: number; distSq: number }
}

export type Event3DElevationSample = {
  metroZ: number
  pitchRad?: number
  structure: string
}

export type Event3DElevationSampler = {
  readonly knots: readonly { distMeters: number }[]
  sampleAt: (distMeters: number) => Event3DElevationSample
}

/** Minimal corridor leg passed by host 3D renderers to event scenes/plugins. */
export type Event3DLeg = {
  lineId: string
  group: THREE.Group
  anchor: MercatorCoordinate
  metres: number
  frameSampler?: Event3DFrameSampler
  elevSampler?: Event3DElevationSampler
  stationCenters: readonly number[]
}

export type Event3DFocusPose = {
  x: number
  y: number
  bearing: number
}

export type Event3DVehicleCarPose = {
  lat: number
  lon: number
  bearing: number
  zMeters: number
  localX?: number
  localY?: number
  speedMps?: number
  carKey: string
  isLead?: boolean
}

export type Event3DConsistRef = {
  carGroups: readonly THREE.Group[]
}

/** Host resources shared with 3D event scenes and plugins (no extra renderer or rAF loop). */
export type Event3DHostContext = {
  renderer: Pick<THREE.WebGLRenderer, 'compileAsync' | 'getContext' | 'properties'>
  scene: THREE.Scene
  camera: THREE.Camera
  worldGroup: THREE.Group
  cityGroup: THREE.Group
  legs: readonly Event3DLeg[]
  lighting: RideLightingMode
  reducedMotion: boolean
  compact: boolean
  trackSnow?: boolean
  trackGeometry?: TrackGeometrySpec
  onError?: (error: unknown) => void
}

/** Per-frame snapshot pushed from the host renderer's existing render callback. */
export type Event3DFrameContext = {
  timeSec: number
  dtSec: number
  lighting: RideLightingMode
  reducedMotion: boolean
  frameOrigin: MercatorCoordinate
  frameMetres: number
  baseZMeters: number
  focus?: Event3DFocusPose
  surfaceVisible: boolean
  trainsVisible: boolean
  cars: readonly Event3DVehicleCarPose[]
  consists: readonly Event3DConsistRef[]
  projectLonLat: (lon: number, lat: number) => { x: number; y: number }
  projection: THREE.Matrix4
  viewportWidth: number
  viewportHeight: number
}

/** Lifecycle interface implemented by lazy-loaded 3D event scenes/plugins. */
export type Event3DSceneInstance = {
  update: (frame: Event3DFrameContext) => void
  dispose: () => void
  readonly isReady: boolean
  readonly isFailed?: boolean
  readonly compileError?: unknown
}

export type Event3DSceneFactory = (context: Event3DHostContext) => Event3DSceneInstance

export type Event3DHostAdapterOptions = {
  /** Lazy dynamic importer returning a scene factory function. */
  loadScene: () => Promise<Event3DSceneFactory>
  /** Minimum delay before retrying after a failed import or shader compile (ms). */
  retryCooldownMs?: number
  /** Invoked when the lazy module finishes loading so the host can trigger a repaint. */
  onLoaded?: () => void
  /** Invoked when lazy loading, scene creation, or shader compilation fails. */
  onError?: (error: unknown) => void
  /** Clock function for deterministic retry-cooldown testing. */
  now?: () => number
}

export type Event3DHostAdapterStatus = 'idle' | 'loading' | 'ready' | 'failed' | 'disposed'

export type Event3DHostAdapter = {
  /** Synchronizes activation state, triggers lazy load/retry when needed, and creates scene once ready. */
  sync: (active: boolean, createContext: () => Event3DHostContext | undefined) => boolean
  /** Forwards a single host frame to the active scene instance, if created. */
  update: (frame: Event3DFrameContext) => void
  /** Disposes the active scene instance (e.g. when road geometry changes) while keeping the loaded factory. */
  resetScene: () => void
  /** Disposes the active scene instance and permanently shuts down this adapter. */
  dispose: () => void
  readonly status: Event3DHostAdapterStatus
  readonly isActive: boolean
  readonly lastError: unknown
  readonly loadAttempts: number
}

/**
 * Reusable, event-agnostic adapter bridging MapLibre/Three.js host renderers (`ride3d.ts`,
 * `metro-ride3d.ts`) to lazily loaded 3D event scenes and plugins.
 *
 * Guarantees:
 * - Zero extra WebGLRenderers or independent animation loops.
 * - Inactive events are never imported or initialized.
 * - Failed dynamic imports and shader compiles can be retried after `retryCooldownMs`.
 */
export function createEvent3DHostAdapter(options: Event3DHostAdapterOptions): Event3DHostAdapter {
  const retryCooldownMs = Math.max(0, options.retryCooldownMs ?? 2_000)
  const now = options.now ?? (() => Date.now())

  let factory: Event3DSceneFactory | undefined
  let loadingPromise: Promise<void> | undefined
  let instance: Event3DSceneInstance | undefined
  let status: Event3DHostAdapterStatus = 'idle'
  let lastError: unknown
  let lastFailureAt = -Infinity
  let loadAttempts = 0
  let disposed = false

  const handleError = (error: unknown) => {
    lastError = error
    lastFailureAt = now()
    status = 'failed'
    options.onError?.(error)
  }

  const disposeScene = () => {
    if (!instance) return
    const current = instance
    instance = undefined
    try {
      current.dispose()
    } catch (error) {
      options.onError?.(error)
    }
  }

  const startLoad = () => {
    if (disposed || factory || loadingPromise) return
    if (now() - lastFailureAt < retryCooldownMs) return
    loadAttempts += 1
    status = 'loading'
    loadingPromise = options
      .loadScene()
      .then((loadedFactory) => {
        loadingPromise = undefined
        if (disposed) return
        factory = loadedFactory
        lastError = undefined
        status = 'ready'
        options.onLoaded?.()
      })
      .catch((error: unknown) => {
        loadingPromise = undefined
        if (disposed) return
        handleError(error)
      })
  }

  return {
    sync(active, createContext) {
      if (disposed) return false
      if (!active) {
        disposeScene()
        if (factory) status = 'ready'
        else if (!loadingPromise && status !== 'failed') status = 'idle'
        return false
      }

      if (instance?.isFailed) {
        const failure =
          instance.compileError ?? new Error('3D event scene shader compilation failed')
        disposeScene()
        handleError(failure)
        return false
      }

      if (!factory) {
        startLoad()
        return false
      }

      if (!instance) {
        if (now() - lastFailureAt < retryCooldownMs) return false
        const context = createContext()
        if (!context) return false
        try {
          instance = factory({
            ...context,
            onError: (error) => {
              handleError(error)
              context.onError?.(error)
            },
          })
          lastError = undefined
          status = 'ready'
        } catch (error) {
          disposeScene()
          handleError(error)
          return false
        }
      }

      return true
    },
    update(frame) {
      if (disposed || !instance) return
      try {
        instance.update(frame)
      } catch (error) {
        disposeScene()
        handleError(error)
      }
    },
    resetScene() {
      disposeScene()
    },
    dispose() {
      if (disposed) return
      disposed = true
      disposeScene()
      factory = undefined
      loadingPromise = undefined
      status = 'disposed'
    },
    get status() {
      return status
    },
    get isActive() {
      return instance !== undefined && !instance.isFailed
    },
    get lastError() {
      return lastError
    },
    get loadAttempts() {
      return loadAttempts
    },
  }
}
