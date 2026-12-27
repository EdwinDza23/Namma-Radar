import type * as THREE from 'three'
import { createThreeResourceTracker, type ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import {
  createChristmasCityDecor,
  type ChristmasCityDecorSystem,
} from '../../features/christmas/christmas-city-decor.ts'
import {
  applyFestiveLighting,
  createFestiveFrameUniforms,
  resolveProjectionEye,
  type FestiveFrameUniforms,
} from '../../features/christmas/christmas-festive-materials.ts'
import type { FestiveLeg } from '../../features/christmas/christmas-sleigh3d.ts'
import type { EventPluginContext, EventPluginFactory, EventPluginInstance } from './plugin.types.ts'

export type CityDecor3DPluginHost = {
  cityGroup?: THREE.Group
  legs: readonly FestiveLeg[]
  compact: boolean
  lighting?: RideLightingMode
  tracker?: ThreeResourceTracker
  frameUniforms?: FestiveFrameUniforms
}

export type CityDecor3DFrameParams = {
  surfaceVisible: boolean
  lighting: RideLightingMode
  timeSec: number
  reducedMotion: boolean
  projection: THREE.Matrix4
  viewportWidth: number
  viewportHeight: number
}

export type CityDecor3DPluginInstance = EventPluginInstance & {
  update: (params: CityDecor3DFrameParams) => void
  readonly system: ChristmasCityDecorSystem | undefined
}

/**
 * Reusable city & station decoration plugin (building lights, rooftop props, park trees, canopies).
 * Cleans up automatically when city cells are evicted or the plugin deactivates/disposes.
 */
export function createCityDecor3DPlugin(host: CityDecor3DPluginHost): EventPluginFactory & {
  create: (context: EventPluginContext) => CityDecor3DPluginInstance
} {
  return {
    pluginType: 'three-city-decor',
    supportedScopes: ['metro-3d', 'bus-3d'],
    create(context: EventPluginContext): CityDecor3DPluginInstance {
      const ownsTracker = !host.tracker
      let tracker: ThreeResourceTracker | undefined
      let frame: FestiveFrameUniforms | undefined
      let system: ChristmasCityDecorSystem | undefined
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
          system = createChristmasCityDecor({
            tracker,
            frame,
            legs: host.legs,
            cityGroup: host.cityGroup,
            compact: host.compact,
          })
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
          system.update(params.surfaceVisible)
        },
        dispose() {
          teardown()
        },
      }
    },
  }
}
