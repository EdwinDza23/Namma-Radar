import {
  EVENT_CONFIG_SCHEMA_VERSION,
  validateEventCatalog,
  type ValidationIssue,
  type ValidationResult,
} from '../configuration/event.schema.ts'
import type { EventConfiguration, EventId } from '../engine/event.types.ts'
import { isValidEventId } from '../engine/event-registry.ts'
import {
  registerEventPlugin,
  type PluginCapability,
} from './event-plugin-registry.ts'
import type { EventPluginFactory } from '../plugins/plugin.types.ts'
import { registerEvent3DScene, type Event3DSceneLoader } from './event-3d-registry.ts'
import { registerEventTemplate, type EventTemplate } from './event-templates.ts'
import {
  registerEventDefinitionFactory,
  type EventDefinitionFactory,
} from './event-extensions.ts'

export const EVENT_PACK_SCHEMA_VERSION = 1 as const
export const MAX_EVENT_PACK_BYTES = 2 * 1024 * 1024

const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const UNSAFE_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * Portable, validated Event Pack manifest for sharing festivals, seasonal campaigns,
 * city-wide celebrations, and special mobility experiences without touching core code.
 */
export type EventPackManifest = {
  schema: 1
  packId: string
  name: string
  version: string
  description?: string
  author?: string
  tags?: readonly string[]
  events: readonly EventConfiguration[]
}

/**
 * Code-level extension bundle allowing a feature folder or external module to register
 * events together with custom plugins, 3D scene loaders, templates, and definition hooks.
 */
export type EventPackExtension = {
  manifest: EventPackManifest
  plugins?: readonly { capability: PluginCapability; factory?: EventPluginFactory }[]
  scenes3D?: Readonly<Record<EventId, Event3DSceneLoader>>
  templates?: readonly EventTemplate[]
  definitions?: Readonly<Record<EventId, EventDefinitionFactory>>
}

export type RegisteredEventPackHandle = {
  packId: string
  events: readonly EventConfiguration[]
  unregister: () => void
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function containsUnsafeKeys(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some(containsUnsafeKeys)
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (UNSAFE_JSON_KEYS.has(key)) return true
    if (containsUnsafeKeys((value as Record<string, unknown>)[key])) return true
  }
  return false
}

/**
 * Validates optional CTA / external action URLs inside event settings and greeting banners.
 * Permits only relative app paths (`/foo`), `https://`, and `http://` URLs.
 */
export function isSafeActionUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed) return false
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

/**
 * Validates a shareable `EventPackManifest` JSON payload.
 */
export function validateEventPackManifest(input: unknown): ValidationResult<EventPackManifest> {
  const issues: ValidationIssue[] = []
  if (!isPlainRecord(input)) {
    return { ok: false, errors: [{ path: '$', message: 'must be an object' }] }
  }
  if (containsUnsafeKeys(input)) {
    return {
      ok: false,
      errors: [{ path: '$', message: 'contains forbidden prototype keys' }],
    }
  }
  if (input.schema !== EVENT_PACK_SCHEMA_VERSION) {
    issues.push({
      path: '$.schema',
      message: `expected pack schema version ${EVENT_PACK_SCHEMA_VERSION}`,
    })
  }
  const packId = typeof input.packId === 'string' ? input.packId : ''
  if (!packId || !isValidEventId(packId)) {
    issues.push({
      path: '$.packId',
      message: 'must be a lowercase kebab-case identifier',
    })
  }
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name) {
    issues.push({ path: '$.name', message: 'must be a non-empty string' })
  }
  const version = typeof input.version === 'string' ? input.version : ''
  if (!SEMVER_PATTERN.test(version)) {
    issues.push({
      path: '$.version',
      message: 'must be a semantic version string (e.g. "1.0.0")',
    })
  }
  if (input.description !== undefined && typeof input.description !== 'string') {
    issues.push({ path: '$.description', message: 'must be a string when provided' })
  }
  if (input.author !== undefined && typeof input.author !== 'string') {
    issues.push({ path: '$.author', message: 'must be a string when provided' })
  }
  let tags: string[] | undefined
  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags) || input.tags.some((t) => typeof t !== 'string' || !t.trim())) {
      issues.push({ path: '$.tags', message: 'must be an array of non-empty strings' })
    } else {
      tags = input.tags.map((t) => t.trim())
    }
  }

  const catalogResult = validateEventCatalog({
    schema: EVENT_CONFIG_SCHEMA_VERSION,
    events: input.events,
  })
  if (!catalogResult.ok) {
    issues.push(...catalogResult.errors)
  }

  if (issues.length > 0 || !catalogResult.ok) {
    return { ok: false, errors: issues }
  }

  // Validate optional CTA URLs inside greetings and event settings.
  for (let i = 0; i < catalogResult.data.events.length; i++) {
    const event = catalogResult.data.events[i]!
    if (event.settings.ctaUrl !== undefined && !isSafeActionUrl(event.settings.ctaUrl)) {
      issues.push({
        path: `$.events[${i}].settings.ctaUrl`,
        message: 'must be a relative path or an http(s) URL',
      })
    }
    for (let j = 0; j < event.effects.length; j++) {
      const effect = event.effects[j]!
      if (
        effect.options?.ctaUrl !== undefined &&
        !isSafeActionUrl(effect.options.ctaUrl)
      ) {
        issues.push({
          path: `$.events[${i}].effects[${j}].options.ctaUrl`,
          message: 'must be a relative path or an http(s) URL',
        })
      }
    }
  }

  if (issues.length > 0) {
    return { ok: false, errors: issues }
  }

  return {
    ok: true,
    data: {
      schema: EVENT_PACK_SCHEMA_VERSION,
      packId,
      name,
      version,
      ...(typeof input.description === 'string' ? { description: input.description } : {}),
      ...(typeof input.author === 'string' ? { author: input.author } : {}),
      ...(tags ? { tags } : {}),
      events: catalogResult.data.events,
    },
  }
}

export function assertValidEventPackManifest(input: unknown): EventPackManifest {
  const result = validateEventPackManifest(input)
  if (!result.ok) {
    throw new Error(
      `Invalid event pack: ${result.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`,
    )
  }
  return result.data
}

/**
 * Packages one or more events into a portable, validated `EventPackManifest` JSON bundle.
 */
export function createEventPackFromEvents(
  events: readonly EventConfiguration[],
  meta: {
    packId: string
    name: string
    version?: string
    description?: string
    author?: string
    tags?: readonly string[]
  },
): EventPackManifest {
  return assertValidEventPackManifest({
    schema: EVENT_PACK_SCHEMA_VERSION,
    packId: meta.packId,
    name: meta.name,
    version: meta.version ?? '1.0.0',
    ...(meta.description ? { description: meta.description } : {}),
    ...(meta.author ? { author: meta.author } : {}),
    ...(meta.tags ? { tags: meta.tags } : {}),
    events,
  })
}

/**
 * Non-destructively merges events from an `EventPackManifest` into an existing catalog.
 * Unrelated events in the catalog are always preserved.
 */
export function mergeEventPackIntoCatalog(
  currentEvents: readonly EventConfiguration[],
  pack: EventPackManifest,
  options?: { overwriteExisting?: boolean },
): {
  events: EventConfiguration[]
  addedIds: readonly EventId[]
  updatedIds: readonly EventId[]
  skippedIds: readonly EventId[]
} {
  const overwriteExisting = options?.overwriteExisting ?? true
  const result = [...currentEvents]
  const indexById = new Map<EventId, number>()
  for (let i = 0; i < result.length; i++) {
    indexById.set(result[i]!.id, i)
  }
  const addedIds: EventId[] = []
  const updatedIds: EventId[] = []
  const skippedIds: EventId[] = []

  for (const incoming of pack.events) {
    const existingIdx = indexById.get(incoming.id)
    if (existingIdx === undefined) {
      indexById.set(incoming.id, result.length)
      result.push(incoming)
      addedIds.push(incoming.id)
    } else if (overwriteExisting) {
      result[existingIdx] = incoming
      updatedIds.push(incoming.id)
    } else {
      skippedIds.push(incoming.id)
    }
  }

  return { events: result, addedIds, updatedIds, skippedIds }
}

/**
 * Registers a complete Event Pack extension (plugins, 3D scenes, templates, and definition
 * factories) with rollback-capable teardown.
 */
export function registerEventPack(pack: EventPackExtension): RegisteredEventPackHandle {
  const manifest = assertValidEventPackManifest(pack.manifest)
  const cleanups: (() => void)[] = []

  try {
    for (const plugin of pack.plugins ?? []) {
      cleanups.push(registerEventPlugin(plugin.capability, plugin.factory))
    }
    for (const [eventId, loader] of Object.entries(pack.scenes3D ?? {})) {
      cleanups.push(registerEvent3DScene(eventId, loader))
    }
    for (const template of pack.templates ?? []) {
      cleanups.push(registerEventTemplate(template))
    }
    for (const [eventId, factory] of Object.entries(pack.definitions ?? {})) {
      cleanups.push(registerEventDefinitionFactory(eventId, factory))
    }
  } catch (error) {
    for (const cleanup of cleanups.reverse()) cleanup()
    throw error
  }

  return {
    packId: manifest.packId,
    events: manifest.events,
    unregister() {
      for (const cleanup of cleanups.reverse()) cleanup()
      cleanups.length = 0
    },
  }
}
