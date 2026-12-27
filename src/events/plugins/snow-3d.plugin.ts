import type * as THREE from 'three'
import type { ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import {
  createChristmasSnowSystem,
  type ChristmasSnow3DSystem,
  type ChristmasSnow3DUpdateParams,
} from '../../features/christmas/christmas-snow3d.ts'
import type { EventPluginContext, EventPluginFactory, EventPluginInstance } from './plugin.types.ts'

export type Snow3DPluginHost = {
  worldGroup: THREE.Group
  lighting?: RideLightingMode
  tracker?: ThreeResourceTracker
}

export type Snow3DPluginInstance = EventPluginInstance & {
  update: (params: ChristmasSnow3DUpdateParams) => void
  readonly system: ChristmasSnow3DSystem | undefined
}

function readVolume(raw: unknown): readonly [number, number, number] | undefined {
  if (!Array.isArray(raw) || raw.length !== 3) return undefined
  const nums = raw.map((v) => Number(v))
  if (nums.some((n) => !Number.isFinite(n) || n <= 0)) return undefined
  return [nums[0]!, nums[1]!, nums[2]!]
}

/**
 * Reusable GPU-driven 3D snowfall plugin sharing the host Three.js scene and renderer.
 * Never creates an independent WebGLRenderer or animation loop.
 */
export function createSnow3DPlugin(host: Snow3DPluginHost): EventPluginFactory & {
  create: (context: EventPluginContext) => Snow3DPluginInstance
} {
  return {
    pluginType: 'three-gpu-snow',
    supportedScopes: ['metro-3d', 'bus-3d'],
    create(context: EventPluginContext): Snow3DPluginInstance {
      const opts = context.effect.options ?? {}
      let system: ChristmasSnow3DSystem | undefined

      const teardown = () => {
        if (!system) return
        const current = system
        system = undefined
        current.group.removeFromParent()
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
          system = createChristmasSnowSystem({
            particleCount: typeof opts.maxParticles === 'number' ? opts.maxParticles : undefined,
            volumeSize: readVolume(opts.volumeMeters),
            lighting: host.lighting ?? 'day',
            reducedMotion: context.reducedMotion,
            seed: typeof opts.seed === 'number' ? opts.seed : undefined,
            tracker: host.tracker,
          })
          host.worldGroup.add(system.group)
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
