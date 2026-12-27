import type {
  EventConfiguration,
  EventEffectConfig,
  EventStatus,
} from '../../engine/event.types.ts'
import { createDefaultParticleEffect } from './plugin-capabilities.ts'

/** Deep-clones an event configuration or catalog so repository singletons are never mutated. */
export function cloneEventConfig(config: EventConfiguration): EventConfiguration {
  return JSON.parse(JSON.stringify(config)) as EventConfiguration
}

export function cloneEventCatalog(
  events: readonly EventConfiguration[],
): EventConfiguration[] {
  return events.map(cloneEventConfig)
}

export function updateEventStatus(
  config: EventConfiguration,
  status: EventStatus,
): EventConfiguration {
  return { ...config, status }
}

export function upsertEventEffect(
  config: EventConfiguration,
  effect: EventEffectConfig,
): EventConfiguration {
  const index = config.effects.findIndex((entry) => entry.id === effect.id)
  if (index === -1) {
    return { ...config, effects: [...config.effects, effect] }
  }
  const next = [...config.effects]
  next[index] = effect
  return { ...config, effects: next }
}

export function removeEventEffect(
  config: EventConfiguration,
  effectId: string,
): EventConfiguration {
  return { ...config, effects: config.effects.filter((entry) => entry.id !== effectId) }
}

export function createCustomEventTemplate(existingIds: ReadonlySet<string>): EventConfiguration {
  let suffix = 1
  let candidate = 'custom-event'
  while (existingIds.has(candidate)) {
    suffix += 1
    candidate = `custom-event-${suffix}`
  }

  return {
    schema: 1,
    id: candidate,
    name: `Custom Event ${suffix}`,
    description: 'Draft seasonal event created in Events Studio.',
    version: '1.0.0',
    category: 'festival',
    status: 'draft',
    activationMode: 'manual',
    priority: 50,
    scopes: ['map-2d', 'ui-overlay'],
    exclusiveGroup: 'seasonal-theme',
    schedule: {
      startDate: '2026-11-01T00:00:00+05:30',
      endDate: '2026-11-03T23:59:59+05:30',
      timezone: 'Asia/Kolkata',
      recurrence: 'annual',
    },
    effects: [
      createDefaultParticleEffect('sparkles', 0),
      {
        id: 'greeting-banner',
        pluginType: 'ui-greeting-banner',
        enabled: true,
        scopes: ['ui-overlay'],
        options: {
          title: `Happy Event, Bengaluru`,
          subtitle: 'Configured with Namma Radar Events Studio.',
          icon: 'sparkles',
          storageKey: `bmtcradar-${candidate}-greeting`,
        },
      },
      {
        id: 'theme-tokens',
        pluginType: 'theme-tokens',
        enabled: true,
        scopes: ['global', 'ui-overlay'],
        options: {
          className: `is-${candidate}`,
          tokens: {
            '--event-accent': '#168567',
          },
        },
      },
    ],
    animation: {
      enabled: true,
      respectReducedMotion: true,
      fpsLimit: 60,
      preset: 'sparkles-ambient',
    },
    sound: {
      enabled: false,
      defaultMuted: true,
      volume: 0.4,
      fadeInMs: 800,
      loop: false,
      tracks: [],
    },
    theme: {
      enabled: true,
      className: `is-${candidate}`,
      tokens: {
        '--event-accent': '#168567',
      },
    },
    settings: {
      storageKey: `bmtcradar-${candidate}`,
      greetingStorageKey: `bmtcradar-${candidate}-greeting`,
      supports3DScene: false,
      toggleAriaLabel: `Custom Event ${suffix}`,
      dismissAriaLabel: `Dismiss Custom Event ${suffix} greeting`,
      allowManualOnDisabled: false,
    },
    tags: ['custom'],
  }
}

export function extractAllowManualOnDisabled(config: EventConfiguration): boolean {
  return config.settings.allowManualOnDisabled === true
}
