import type { EventEffectConfig } from '../../engine/event.types.ts'
import type { Particle2DPreset } from '../../plugins/particles-2d.plugin.ts'
import {
  BUILTIN_PLUGIN_CAPABILITIES,
  getRegisteredPluginCapability,
  listKnownPluginTypes,
  listRegisteredPluginCapabilities,
  type PluginCapability,
} from '../../ecosystem/event-plugin-registry.ts'
import { EVENT_ICON_IDS } from '../../ecosystem/event-icon-registry.ts'

export type { PluginCapability }

/**
 * Built-in capabilities kept exported for backward compatibility.
 * Prefer `listRegisteredPluginCapabilities()` / `isKnownPluginType()` for dynamic extensions.
 */
export const PLUGIN_CAPABILITIES: readonly PluginCapability[] = BUILTIN_PLUGIN_CAPABILITIES

export const KNOWN_PLUGIN_TYPES: ReadonlySet<string> = listKnownPluginTypes()

export const PARTICLE_2D_PRESETS: readonly Particle2DPreset[] = [
  'snow',
  'fireworks',
  'confetti',
  'sparkles',
  'petals',
  'lanterns',
  'rain',
] as const

export const GREETING_ICONS = EVENT_ICON_IDS

export function getPluginCapability(pluginType: string): PluginCapability | undefined {
  return getRegisteredPluginCapability(pluginType)
}

export { listRegisteredPluginCapabilities, listKnownPluginTypes }

export function createDefaultParticleEffect(preset: Particle2DPreset, order = 0): EventEffectConfig {
  const defaults: Record<Particle2DPreset, { maxParticles: number; reducedParticles: number }> = {
    snow: { maxParticles: 90, reducedParticles: 28 },
    fireworks: { maxParticles: 80, reducedParticles: 24 },
    confetti: { maxParticles: 45, reducedParticles: 16 },
    sparkles: { maxParticles: 55, reducedParticles: 18 },
    petals: { maxParticles: 65, reducedParticles: 20 },
    lanterns: { maxParticles: 36, reducedParticles: 12 },
    rain: { maxParticles: 110, reducedParticles: 36 },
  }
  const counts = defaults[preset]
  return {
    id: `${preset}-2d`,
    pluginType: 'canvas-particles-2d',
    enabled: true,
    scopes: ['map-2d'],
    options: {
      preset,
      maxParticles: counts.maxParticles,
      reducedParticles: counts.reducedParticles,
      speed: 1,
      intensity: 1,
      order,
      ...(preset === 'fireworks' ? { durationSec: 1.4 } : {}),
    },
  }
}
