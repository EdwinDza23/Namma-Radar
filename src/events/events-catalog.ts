import rawCatalog from './configuration/events.json' with { type: 'json' }
import { assertValidEventCatalog } from './configuration/event.schema.ts'
import { createEventManager, type EventManager } from './engine/event-manager.ts'
import type { EventCatalogConfig, EventConfiguration } from './engine/event.types.ts'
import {
  createChristmasEventDefinition,
  createPluginDrivenLifecycle,
  type PluginDrivenEventOptions,
} from './christmas/christmas.event.ts'
import { createNewYearEventDefinition } from './new-year/new-year.event.ts'
import {
  getEventDefinitionFactory,
  registerEventDefinitionFactory,
} from './ecosystem/event-extensions.ts'

// Register built-in event definitions via the same extension registry available to Event Packs.
registerEventDefinitionFactory(
  'christmas',
  (config, options) => createChristmasEventDefinition(config, options),
  { protected: true },
)
registerEventDefinitionFactory(
  'new-year',
  (config, options) => createNewYearEventDefinition(config, options),
  { protected: true },
)

let cachedCatalog: EventCatalogConfig | undefined

/** Returns the strictly validated repository event catalog (`events.json`). */
export function getEventCatalog(): EventCatalogConfig {
  cachedCatalog ??= assertValidEventCatalog(rawCatalog)
  return cachedCatalog
}

export function getEventConfigById(eventId: string): EventConfiguration | undefined {
  return getEventCatalog().events.find((event) => event.id === eventId)
}

export type DefaultEventStudio = {
  catalog: EventCatalogConfig
  manager: EventManager
  configsById: ReadonlyMap<string, EventConfiguration>
}

/**
 * Creates a pre-registered Events Studio instance containing every event defined in the
 * validated catalog (Christmas, New Year, and any custom exported events).
 * No inactive event effects are initialized at creation time.
 */
export function createDefaultEventStudio(options?: {
  catalog?: EventCatalogConfig
  pluginOptions?: PluginDrivenEventOptions
  reducedMotion?: () => boolean
}): DefaultEventStudio {
  const catalog = options?.catalog ?? getEventCatalog()
  const configsById = new Map<string, EventConfiguration>()
  for (const config of catalog.events) configsById.set(config.id, config)

  const manager = createEventManager({
    configs: catalog.events,
    reducedMotion: options?.reducedMotion,
  })

  for (const config of catalog.events) {
    const extensionFactory = getEventDefinitionFactory(config.id)
    if (extensionFactory) {
      manager.register(extensionFactory(config, options?.pluginOptions), config)
    } else {
      manager.register(
        {
          id: config.id,
          metadata: {
            name: config.name,
            version: config.version,
            category: config.category,
            supportedScopes: config.scopes,
            description: config.description,
          },
          defaultConfig: config,
          lifecycle: createPluginDrivenLifecycle(options?.pluginOptions),
        },
        config,
      )
    }
  }

  return { catalog, manager, configsById }
}
