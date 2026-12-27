import type { EventExecutionScope } from '../engine/event.types.ts'
import type { EventPluginFactory } from '../plugins/plugin.types.ts'

export type PluginCapability = {
  pluginType: string
  label: string
  category: '2d' | '3d' | 'ui' | 'audio' | 'theme' | 'custom'
  description: string
  supportedScopes: readonly EventExecutionScope[]
  supportedOptions: readonly string[]
  requires3DScene?: boolean
  /** True for plugins registered dynamically outside the core Events Studio bundle. */
  isExtension?: boolean
}

type RegisteredPluginEntry = {
  capability: PluginCapability
  factory?: EventPluginFactory
}

const UNSAFE_PLUGIN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const pluginEntries = new Map<string, RegisteredPluginEntry>()

/**
 * Built-in plugins shipped with Namma Radar Events Studio.
 * Only options genuinely consumed by each plugin implementation are declared.
 */
export const BUILTIN_PLUGIN_CAPABILITIES: readonly PluginCapability[] = [
  {
    pluginType: 'canvas-particles-2d',
    label: 'Canvas 2D Particles',
    category: '2d',
    description:
      'Zero-dependency HTML5 Canvas 2D overlay supporting snowfall, fireworks, confetti, sparkles, petals, lanterns, and rain.',
    supportedScopes: ['map-2d', 'ui-overlay'],
    supportedOptions: [
      'preset',
      'maxParticles',
      'reducedParticles',
      'fpsLimit',
      'speed',
      'intensity',
      'durationSec',
      'order',
      'colors',
      'seed',
    ],
  },
  {
    pluginType: 'ui-greeting-banner',
    label: 'Greeting Banner',
    category: 'ui',
    description: 'Dismissible seasonal or campaign greeting strip with optional badge and CTA.',
    supportedScopes: ['ui-overlay'],
    supportedOptions: [
      'title',
      'subtitle',
      'description',
      'icon',
      'badgeLabel',
      'ctaLabel',
      'ctaUrl',
      'storageKey',
      'resetOnDeactivate',
    ],
  },
  {
    pluginType: 'theme-tokens',
    label: 'Theme Tokens',
    category: 'theme',
    description: 'Reversible CSS class name and custom properties applied to the active shell.',
    supportedScopes: ['global', 'ui-overlay'],
    supportedOptions: ['className', 'tokens'],
  },
  {
    pluginType: 'audio-playlist',
    label: 'Audio Playlist',
    category: 'audio',
    description: 'Lazy-loaded playlist controller with fade-in, looping, mute, and volume.',
    supportedScopes: ['audio', 'global'],
    supportedOptions: ['tracks', 'volume', 'defaultMuted', 'fadeInMs', 'loop', 'autoPlay'],
  },
  {
    pluginType: 'three-gpu-snow',
    label: '3D GPU Snowfall',
    category: '3d',
    description: 'Shared Three.js WebGL snowfall volume for Metro 3D and Bus 3D ride modes.',
    supportedScopes: ['metro-3d', 'bus-3d'],
    supportedOptions: ['maxParticles', 'reducedParticles', 'volumeMeters', 'seed'],
    requires3DScene: true,
  },
  {
    pluginType: 'metro-track-snow',
    label: 'Metro Track Snow',
    category: '3d',
    description: 'Toroidal displacement heightfield and scatter plumes along Metro tracks.',
    supportedScopes: ['metro-3d'],
    supportedOptions: ['fieldSize', 'windowMeters'],
    requires3DScene: true,
  },
  {
    pluginType: 'three-sleigh-flypast',
    label: '3D Sleigh Flypast',
    category: '3d',
    description: 'Corridor-following Santa sleigh flypast rendered inside Metro/Bus 3D rides.',
    supportedScopes: ['metro-3d', 'bus-3d'],
    supportedOptions: [],
    requires3DScene: true,
  },
  {
    pluginType: 'three-city-decor',
    label: '3D City & Station Decor',
    category: '3d',
    description: 'Instanced festive building lights, rooftop props, and station canopy lights.',
    supportedScopes: ['metro-3d', 'bus-3d'],
    supportedOptions: [],
    requires3DScene: true,
  },
  {
    pluginType: 'three-train-decor',
    label: '3D Train Decor',
    category: '3d',
    description: 'Instanced garlands, wreaths, and bulbs attached read-only to Metro cars.',
    supportedScopes: ['metro-3d'],
    supportedOptions: [],
    requires3DScene: true,
  },
] as const

for (const capability of BUILTIN_PLUGIN_CAPABILITIES) {
  pluginEntries.set(capability.pluginType, { capability })
}

/**
 * Registers a reusable plugin capability (and optional runtime factory) into the global
 * Events Studio plugin registry so validation, Admin Studio, and `createPluginDrivenLifecycle()`
 * discover it automatically without modifying core application code.
 */
export function registerEventPlugin(
  capability: PluginCapability,
  factory?: EventPluginFactory,
): () => void {
  const key = capability.pluginType.trim()
  if (!key || UNSAFE_PLUGIN_KEYS.has(key)) {
    throw new Error(`Invalid pluginType "${capability.pluginType}"`)
  }
  if (factory && factory.pluginType !== key) {
    throw new Error(
      `Plugin factory pluginType "${factory.pluginType}" does not match capability "${key}"`,
    )
  }
  const previous = pluginEntries.get(key)
  pluginEntries.set(key, {
    capability: { ...capability, pluginType: key, isExtension: previous?.capability.isExtension ?? true },
    factory,
  })
  return () => {
    const current = pluginEntries.get(key)
    if (current?.factory !== factory) return
    if (previous) pluginEntries.set(key, previous)
    else pluginEntries.delete(key)
  }
}

export function unregisterEventPlugin(pluginType: string): boolean {
  // Built-in capabilities remain intact; only extension plugins can be removed.
  const isBuiltin = BUILTIN_PLUGIN_CAPABILITIES.some((cap) => cap.pluginType === pluginType)
  if (isBuiltin) return false
  return pluginEntries.delete(pluginType)
}

export function isKnownPluginType(pluginType: string): boolean {
  return pluginEntries.has(pluginType)
}

export function getRegisteredPluginCapability(pluginType: string): PluginCapability | undefined {
  return pluginEntries.get(pluginType)?.capability
}

export function getRegisteredPluginFactory(pluginType: string): EventPluginFactory | undefined {
  return pluginEntries.get(pluginType)?.factory
}

export function listRegisteredPluginCapabilities(): readonly PluginCapability[] {
  return Array.from(pluginEntries.values(), (entry) => entry.capability)
}

export function listRegisteredPluginFactories(): readonly EventPluginFactory[] {
  const factories: EventPluginFactory[] = []
  for (const entry of pluginEntries.values()) {
    if (entry.factory) factories.push(entry.factory)
  }
  return factories
}

export function listKnownPluginTypes(): ReadonlySet<string> {
  return new Set(pluginEntries.keys())
}
