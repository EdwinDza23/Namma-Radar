import {
  EVENT_CONFIG_SCHEMA_VERSION,
  validateEventCatalog,
} from '../../configuration/event.schema.ts'
import type { EventCatalogConfig, EventConfiguration } from '../../engine/event.types.ts'
import {
  createEventPackFromEvents,
  mergeEventPackIntoCatalog,
  validateEventPackManifest,
  type EventPackManifest,
} from '../../ecosystem/event-pack.ts'
import { analyzeCatalog, type CatalogAnalysis } from '../validation/schedule-validator.ts'

export type ExportCatalogResult =
  | { ok: true; json: string; catalog: EventCatalogConfig; analysis: CatalogAnalysis }
  | { ok: false; json?: string; analysis: CatalogAnalysis; reason: string }

export type ImportDiffSummary = {
  addedIds: readonly string[]
  updatedIds: readonly string[]
  removedIds: readonly string[]
  unchangedIds: readonly string[]
}

export type ImportCatalogResult =
  | {
      ok: true
      catalog: EventCatalogConfig
      analysis: CatalogAnalysis
      diff: ImportDiffSummary
      /** True when the imported JSON was a shareable Event Pack merged into the current catalog. */
      isPack?: boolean
      packMeta?: Pick<EventPackManifest, 'packId' | 'name' | 'version'>
    }
  | {
      ok: false
      errors: readonly string[]
      analysis?: CatalogAnalysis
    }

/** Maximum allowed JSON import size (2 MiB) to protect the main thread from oversized files. */
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024

const UNSAFE_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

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
 * Validates and serializes the event catalog to formatted `events.json`.
 * Accepts an optional precomputed `CatalogAnalysis` to avoid running validation twice per edit.
 * Blocks export whenever schema errors, duplicate IDs, invalid plugin refs, or schedule errors exist.
 */
export function serializeEventCatalog(
  events: readonly EventConfiguration[],
  precomputedAnalysis?: CatalogAnalysis,
): ExportCatalogResult {
  const analysis = precomputedAnalysis ?? analyzeCatalog(events)
  if (!analysis.canExport) {
    return {
      ok: false,
      analysis,
      reason: `Cannot export: resolve ${analysis.errorCount} validation error${analysis.errorCount === 1 ? '' : 's'} first.`,
    }
  }
  const validated = validateEventCatalog({
    schema: EVENT_CONFIG_SCHEMA_VERSION,
    events,
  })
  if (!validated.ok) {
    return {
      ok: false,
      analysis,
      reason: validated.errors.map((e) => `${e.path}: ${e.message}`).join('; '),
    }
  }
  return {
    ok: true,
    json: `${JSON.stringify(validated.data, null, 2)}\n`,
    catalog: validated.data,
    analysis,
  }
}

/** Triggers a client-side download of the validated `events.json` file. */
export function downloadEventCatalog(
  events: readonly EventConfiguration[],
  filename = 'events.json',
): ExportCatalogResult {
  const result = serializeEventCatalog(events)
  if (!result.ok) return result
  if (typeof document === 'undefined' || typeof Blob === 'undefined') return result
  const blob = new Blob([result.json], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
  return result
}

export function computeCatalogDiff(
  currentEvents: readonly EventConfiguration[],
  incomingEvents: readonly EventConfiguration[],
): ImportDiffSummary {
  const currentById = new Map(currentEvents.map((e) => [e.id, e]))
  const incomingById = new Map(incomingEvents.map((e) => [e.id, e]))
  const addedIds: string[] = []
  const updatedIds: string[] = []
  const unchangedIds: string[] = []
  const removedIds: string[] = []

  for (const [id, next] of incomingById) {
    const prev = currentById.get(id)
    if (!prev) addedIds.push(id)
    else if (JSON.stringify(prev) !== JSON.stringify(next)) updatedIds.push(id)
    else unchangedIds.push(id)
  }
  for (const id of currentById.keys()) {
    if (!incomingById.has(id)) removedIds.push(id)
  }

  return { addedIds, updatedIds, removedIds, unchangedIds }
}

/**
 * Parses and strictly validates an imported `events.json` string without applying it.
 * Returns a preview diff against `currentEvents` so the admin can confirm before applying.
 */
export function parseAndValidateCatalogImport(
  rawJson: string,
  currentEvents: readonly EventConfiguration[],
): ImportCatalogResult {
  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    return { ok: false, errors: ['Import payload is empty.'] }
  }
  if (rawJson.length > MAX_IMPORT_BYTES) {
    return {
      ok: false,
      errors: [`Import file exceeds the ${Math.round(MAX_IMPORT_BYTES / (1024 * 1024))} MB safety limit.`],
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch (error) {
    return {
      ok: false,
      errors: [
        `Invalid JSON syntax: ${error instanceof Error ? error.message : String(error)}`,
      ],
    }
  }

  if (containsUnsafeKeys(parsed)) {
    return {
      ok: false,
      errors: ['Import rejected: payload contains forbidden prototype keys.'],
    }
  }

  // Support shareable Event Pack manifests (non-destructive merge into current catalog).
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    'packId' in parsed
  ) {
    const packResult = validateEventPackManifest(parsed)
    if (!packResult.ok) {
      return {
        ok: false,
        errors: packResult.errors.map((e) => `${e.path}: ${e.message}`),
      }
    }
    const merged = mergeEventPackIntoCatalog(currentEvents, packResult.data, {
      overwriteExisting: true,
    })
    const mergedCatalog: EventCatalogConfig = {
      schema: EVENT_CONFIG_SCHEMA_VERSION,
      events: merged.events,
    }
    const analysis = analyzeCatalog(merged.events)
    if (!analysis.canExport) {
      return {
        ok: false,
        analysis,
        errors: analysis.issues
          .filter((issue) => issue.severity === 'error')
          .map((issue) => `${issue.path}: ${issue.message}`),
      }
    }
    return {
      ok: true,
      catalog: mergedCatalog,
      analysis,
      diff: computeCatalogDiff(currentEvents, merged.events),
      isPack: true,
      packMeta: {
        packId: packResult.data.packId,
        name: packResult.data.name,
        version: packResult.data.version,
      },
    }
  }

  const schemaResult = validateEventCatalog(parsed)
  if (!schemaResult.ok) {
    return {
      ok: false,
      errors: schemaResult.errors.map((e) => `${e.path}: ${e.message}`),
    }
  }

  const analysis = analyzeCatalog(schemaResult.data.events)
  if (!analysis.canExport) {
    return {
      ok: false,
      analysis,
      errors: analysis.issues
        .filter((issue) => issue.severity === 'error')
        .map((issue) => `${issue.path}: ${issue.message}`),
    }
  }

  return {
    ok: true,
    catalog: schemaResult.data,
    analysis,
    diff: computeCatalogDiff(currentEvents, schemaResult.data.events),
  }
}

/**
 * Serializes one or more events into a portable, validated Event Pack JSON bundle.
 */
export function serializeEventPack(
  events: readonly EventConfiguration[],
  meta: { packId: string; name: string; version?: string; description?: string },
): { ok: true; json: string; pack: EventPackManifest } | { ok: false; reason: string } {
  const analysis = analyzeCatalog(events)
  if (!analysis.canExport) {
    return {
      ok: false,
      reason: `Cannot export pack: resolve ${analysis.errorCount} validation error${analysis.errorCount === 1 ? '' : 's'} first.`,
    }
  }
  try {
    const pack = createEventPackFromEvents(events, meta)
    return { ok: true, json: `${JSON.stringify(pack, null, 2)}\n`, pack }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
}

export function downloadEventPack(
  events: readonly EventConfiguration[],
  meta: { packId: string; name: string; version?: string; description?: string },
  filename?: string,
) {
  const result = serializeEventPack(events, meta)
  if (!result.ok) return result
  if (typeof document === 'undefined' || typeof Blob === 'undefined') return result
  const blob = new Blob([result.json], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename ?? `${result.pack.packId}.event-pack.json`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
  return result
}
