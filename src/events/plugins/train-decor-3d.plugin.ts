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
  createChristmasTrainDecor,
  type ChristmasTrainDecorSystem,
  type FestiveConsist,
} from '../../features/christmas/christmas-train-decor.ts'
import type { EventPluginContext, EventPluginFactory, EventPluginInstance } from './plugin.types.ts'

export type TrainDecor3DPluginHost = {
  worldGroup: THREE.Group
  compact: boolean
  lighting?: RideLightingMode
  tracker?: ThreeResourceTracker
  frameUniforms?: FestiveFrameUniforms
}

export type TrainDecor3DFrameParams = {
  consists: readonly FestiveConsist[]
  trainsVisible: boolean
  lighting: RideLightingMode
  timeSec: number
  reducedMotion: boolean
  projection: THREE.Matrix4
  viewportWidth: number
  viewportHeight: number
}

export type TrainDecor3DPluginInstance = EventPluginInstance & {
  update: (params: TrainDecor3DFrameParams) => void
  readonly system: ChristmasTrainDecorSystem | undefined
}

/**
 * Reusable instanced train decoration plugin (garlands, wreaths, bulbs).
 * Mirrors consist poses read-only without mutating Metro train geometry or tracking state.
 */
export function createTrainDecor3DPlugin(host: TrainDecor3DPluginHost): EventPluginFactory & {
  create: (context: EventPluginContext) => TrainDecor3DPluginInstance
} {
  return {
    pluginType: 'three-train-decor',
    supportedScopes: ['metro-3d'],
    create(context: EventPluginContext): TrainDecor3DPluginInstance {
      const ownsTracker = !host.tracker
      let tracker: ThreeResourceTracker | undefined
      let frame: FestiveFrameUniforms | undefined
      let system: ChristmasTrainDecorSystem | undefined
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
          system = createChristmasTrainDecor({
            tracker,
            frame,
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
          system.update(params.consists, params.trainsVisible)
        },
        dispose() {
          teardown()
        },
      }
    },
  }
}
