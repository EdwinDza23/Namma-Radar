import type { EventConfiguration, EventDefinition } from '../engine/event.types.ts'
import {
  createPluginDrivenLifecycle,
  type PluginDrivenEventOptions,
} from '../christmas/christmas.event.ts'

export const NEW_YEAR_EVENT_ID = 'new-year' as const

/**
 * New Year event definition powered exclusively by the reusable Phase 2 plugins
 * (fireworks & confetti 2D Canvas particles, theme tokens, and greeting banner).
 */
export function createNewYearEventDefinition(
  config?: EventConfiguration,
  options?: PluginDrivenEventOptions,
): EventDefinition {
  return {
    id: NEW_YEAR_EVENT_ID,
    metadata: {
      name: config?.name ?? 'New Year Mode',
      version: config?.version ?? '1.0.0',
      category: config?.category ?? 'holiday',
      supportedScopes: config?.scopes ?? ['map-2d', 'ui-overlay'],
      description:
        config?.description ??
        'Festive fireworks, confetti overlay, celebration theme, and New Year greeting banner.',
    },
    defaultConfig: config,
    lifecycle: createPluginDrivenLifecycle(options),
  }
}
