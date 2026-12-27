import type * as THREE from 'three'
import { createThreeResourceTracker, type ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import {
  applyFestiveLighting,
  createFestiveFrameUniforms,
  resolveProjectionEye,
  type FestiveFrameUniforms,
} from '../../features/christmas/christmas-festive-materials.ts'
import {
  createChristmasSleigh,
  type ChristmasSleighSystem,
  type ChristmasSleighUpdateParams,
  type FestiveLeg,
} from '../../features/christmas/christmas-sleigh3d.ts'
import type { EventPluginContext, EventPluginFactory, EventPluginInstance } from './plugin.types.ts'

export type Sleigh3DPluginHost = {
  worldGroup: THREE.Group
  legs: readonly FestiveLeg[]
  compact: boolean
  lighting?: RideLightingMode
  tracker?: ThreeResourceTracker
  frameUniforms?: FestiveFrameUniforms
}

export type Sleigh3DFrameParams = ChristmasSleighUpdateParams & {
  lighting: RideLightingMode
  projection: THREE.Matrix4
  viewportWidth: number
  viewportHeight: number
}

export type Sleigh3DPluginInstance = EventPluginInstance & {
  update: (params: Sleigh3DFrameParams) => void
  readonly system: ChristmasSleighSystem | undefined
}

/**
 * Reusable Santa & sleigh flypast 3D plugin sharing the host WebGL scene and camera.
 * Uses the host tracker/uniforms when provided, or owns and disposes its own on teardown.
 */
export function createSleigh3DPlugin(host: Sleigh3DPluginHost): EventPluginFactory & {
  create: (context: EventPluginContext) => Sleigh3DPluginInstance
} {
  return {
    pluginType: 'three-sleigh-flypast',
    supportedScopes: ['metro-3d', 'bus-3d'],
    create(context: EventPluginContext): Sleigh3DPluginInstance {
      const ownsTracker = !host.tracker
      let tracker: ThreeResourceTracker | undefined
      let frame: FestiveFrameUniforms | undefined
      let system: ChristmasSleighSystem | undefined
      let lastLighting: RideLightingMode = host.lighting ?? 'day'

      const teardown = () => {
        if (system) {
          system.dispose()
          system = undefined
        }
        if (ownsTracker && tracker) {
          tracker.disposeAll()
          tracker = undefined
        }
        frame = undefined
      }

      context.registerCleanup(teardown)

      return {
        get system() {
          return system
        },
        activate() {
          if (system) return
          tracker = host.tracker ?? createThreeResourceTracker()
          frame = host.frameUniforms ?? createFestiveFrameUniforms(lastLighting)
          system = createChristmasSleigh({
            tracker,
            frame,
            legs: host.legs,
            compact: host.compact,
          })
          host.worldGroup.add(system.group)
        },
        deactivate() {
          teardown()
        },
        update(params) {
          if (!system || !frame) return
          if (!host.frameUniforms) {
            if (params.lighting !== lastLighting) {
              lastLighting = params.lighting
              applyFestiveLighting(frame, params.lighting)
            }
            frame.uTwinkle.value = params.reducedMotion ? 0 : 1
            frame.uTime.value = params.reducedMotion ? 0 : params.timeSec % 3600
            frame.uViewport.value.set(params.viewportWidth, params.viewportHeight)
            resolveProjectionEye(params.projection, frame.uEye.value)
          }
          system.update(params)
        },
        dispose() {
          teardown()
        },
      }
    },
  }
}
