import type {
  EventConfiguration,
  EventDefinition,
  EventLifecycleHooks,
} from '../engine/event.types.ts'
import type { EventPluginFactory, EventPluginInstance } from '../plugins/plugin.types.ts'
import { getRegisteredPluginFactory } from '../ecosystem/event-plugin-registry.ts'

export const CHRISTMAS_EVENT_ID = 'christmas' as const

export type PluginDrivenEventOptions = {
  /** Optional plugin factories used to materialize enabled event effects at initialize time. */
  plugins?: readonly EventPluginFactory[]
}

/**
 * Builds lifecycle hooks that instantiate, activate, deactivate, and dispose matching
 * `EventPluginFactory` plugins from the event's validated JSON configuration.
 */
export function createPluginDrivenLifecycle(
  options: PluginDrivenEventOptions = {},
): EventLifecycleHooks {
  const pluginMap = new Map<string, EventPluginFactory>()
  for (const factory of options.plugins ?? []) {
    pluginMap.set(factory.pluginType, factory)
  }
  const activeInstances: EventPluginInstance[] = []

  return {
    async initialize(context) {
      activeInstances.length = 0
      for (const effect of context.config.effects) {
        if (!effect.enabled) continue
        const factory = pluginMap.get(effect.pluginType) ?? getRegisteredPluginFactory(effect.pluginType)
        if (!factory) continue
        const instance = await factory.create({
          eventId: context.eventId,
          effect,
          signal: context.signal,
          reducedMotion: context.reducedMotion,
          registerCleanup: context.registerCleanup,
        })
        activeInstances.push(instance)
      }
      context.registerCleanup(async () => {
        const list = activeInstances.splice(0, activeInstances.length)
        for (const instance of list.reverse()) {
          await instance.dispose()
        }
      })
    },
    async activate(context) {
      for (const instance of activeInstances) {
        await instance.activate?.({
          eventId: context.eventId,
          effect: {
            id: context.eventId,
            pluginType: 'lifecycle',
            enabled: true,
            scopes: context.config.scopes,
          },
          signal: context.signal,
          reducedMotion: context.reducedMotion,
          registerCleanup: context.registerCleanup,
        })
      }
    },
    async deactivate() {
      for (const instance of [...activeInstances].reverse()) {
        await instance.deactivate?.()
      }
    },
    async dispose() {
      const list = activeInstances.splice(0, activeInstances.length)
      for (const instance of list.reverse()) {
        await instance.dispose()
      }
    },
  }
}

/**
 * Migrated Christmas Mode event definition powered by the Events Studio lifecycle and plugins.
 */
export function createChristmasEventDefinition(
  config?: EventConfiguration,
  options?: PluginDrivenEventOptions,
): EventDefinition {
  return {
    id: CHRISTMAS_EVENT_ID,
    metadata: {
      name: config?.name ?? 'Christmas Mode',
      version: config?.version ?? '1.0.0',
      category: config?.category ?? 'seasonal',
      supportedScopes: config?.scopes ?? ['map-2d', 'metro-3d', 'bus-3d', 'ui-overlay', 'audio'],
      description:
        config?.description ??
        'Seasonal snowfall, Santa sleigh flypast, festive lights, greeting banner, and carols.',
    },
    defaultConfig: config,
    lifecycle: createPluginDrivenLifecycle(options),
  }
}
