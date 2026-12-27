import type * as THREE from 'three'
import type { ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import {
  createChristmasTrackSnowSystem,
  type ChristmasTrackSnowSystem,
  type ChristmasTrackSnowUpdateParams,
  type TrackSnowGeometrySpec,
  type TrackSnowLegRegistration,
} from '../../features/christmas/christmas-track-snow.ts'
import type { EventPluginContext, EventPluginFactory, EventPluginInstance } from './plugin.types.ts'

export type TrackSnow3DPluginHost = {
  worldGroup: THREE.Group
  legs: readonly TrackSnowLegRegistration[]
  compact: boolean
  lighting?: RideLightingMode
  tracker?: ThreeResourceTracker
  /** Injected corridor/rail geometry so this plugin stays decoupled from Metro constants. */
  trackGeometry?: TrackSnowGeometrySpec
}

export type TrackSnow3DPluginInstance = EventPluginInstance & {
  update: (params: ChristmasTrackSnowUpdateParams) => void
  readonly system: ChristmasTrackSnowSystem | undefined
}

/**
 * Reusable shader-driven track snow accumulation, displacement, and scatter plugin.
 * Accepts injected `trackGeometry` instead of importing Metro geometry constants directly.
 */
export function createTrackSnow3DPlugin(host: TrackSnow3DPluginHost): EventPluginFactory & {
  create: (context: EventPluginContext) => TrackSnow3DPluginInstance
} {
  return {
    pluginType: 'metro-track-snow',
    supportedScopes: ['metro-3d'],
    create(context: EventPluginContext): TrackSnow3DPluginInstance {
      const opts = context.effect.options ?? {}
      let system: ChristmasTrackSnowSystem | undefined

      const teardown = () => {
        if (!system) return
        const current = system
        system = undefined
        current.scatterGroup.removeFromParent()
        current.dispose()
      }

      context.registerCleanup(teardown)

      return {
        get system() {
          return system
        },
        activate() {
          if (system && !system.isDisposed) {
            system.setVisible(true)
            return
          }
          system = createChristmasTrackSnowSystem({
            tracker: host.tracker,
            lighting: host.lighting ?? 'day',
            reducedMotion: context.reducedMotion,
            compact: host.compact,
            trackGeometry: host.trackGeometry,
            fieldSize: typeof opts.fieldSize === 'number' ? opts.fieldSize : undefined,
            windowMeters: typeof opts.windowMeters === 'number' ? opts.windowMeters : undefined,
          })
          host.worldGroup.add(system.scatterGroup)
          for (const leg of host.legs) {
            system.registerLeg(leg)
          }
        },
        deactivate() {
          teardown()
        },
        update(params) {
          system?.update(params)
        },
        dispose() {
          teardown()
        },
      }
    },
  }
}
