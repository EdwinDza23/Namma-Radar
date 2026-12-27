import {
  EVENT_CONFIG_SCHEMA_VERSION,
  validateEventCatalog,
  validateEventConfiguration,
} from '../../configuration/event.schema.ts'
import type { EventConfiguration, EventId } from '../../engine/event.types.ts'
import { evaluateEventSchedule } from '../../scheduling/event-scheduler.ts'
import { isKnownPluginType } from '../../ecosystem/event-plugin-registry.ts'
import { isSafeActionUrl } from '../../ecosystem/event-pack.ts'
import { getPluginCapability } from '../configuration/plugin-capabilities.ts'

export type DiagnosticSeverity = 'error' | 'warning'

export type DiagnosticCategory =
  | 'schema'
  | 'schedule'
  | 'timezone'
  | 'recurrence'
  | 'duplicate-id'
  | 'plugin'
  | 'scope'
  | 'exclusive-group'
  | 'priority'

export type DiagnosticIssue = {
  id: string
  severity: DiagnosticSeverity
  category: DiagnosticCategory
  eventId: EventId | undefined
  path: string
  message: string
}

export type ScheduleConflict = {
  exclusiveGroup: string
  winnerId: EventId
  suppressedId: EventId
  detectedAtMs: number
  isPriorityTie: boolean
  priority: number
  winnerPriority: number
  suppressedPriority: number
}

export type CatalogAnalysis = {
  valid: boolean
  canExport: boolean
  errorCount: number
  warningCount: number
  issues: readonly DiagnosticIssue[]
  issuesByEventId: ReadonlyMap<EventId, readonly DiagnosticIssue[]>
  conflicts: readonly ScheduleConflict[]
}

function classifySchemaPath(path: string, message: string): DiagnosticCategory {
  if (message.includes('duplicate event id')) return 'duplicate-id'
  if (path.includes('.timezone')) return 'timezone'
  if (path.includes('.recurrence')) return 'recurrence'
  if (path.includes('.schedule')) return 'schedule'
  return 'schema'
}

function collectBoundaryTimestamps(events: readonly EventConfiguration[]): number[] {
  const set = new Set<number>()
  for (const event of events) {
    if (event.schedule.startDate) {
      const ms = Date.parse(event.schedule.startDate)
      if (Number.isFinite(ms)) {
        set.add(ms)
        set.add(ms + 1_000)
        // Probe both 2026 and 2027 to catch annual recurrence overlaps across year boundaries.
        const d = new Date(ms)
        set.add(Date.UTC(2026, d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes()))
        set.add(Date.UTC(2027, d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes()))
      }
    }
    if (event.schedule.endDate) {
      const ms = Date.parse(event.schedule.endDate)
      if (Number.isFinite(ms)) {
        set.add(ms - 1_000)
        set.add(ms)
      }
    }
  }
  return Array.from(set).sort((a, b) => a - b)
}

function detectConflicts(events: readonly EventConfiguration[]): ScheduleConflict[] {
  const activeCandidates = events.filter(
    (e) => e.status !== 'disabled' && e.status !== 'archived' && Boolean(e.exclusiveGroup),
  )
  if (activeCandidates.length < 2) return []

  // Probe scheduling windows with automatic mode temporarily assumed for conflict visibility
  // so admins see potential overlaps even before flipping manual events to automatic.
  const probed = activeCandidates.map((event) => ({
    ...event,
    activationMode: 'automatic' as const,
  }))

  const timestamps = collectBoundaryTimestamps(activeCandidates)
  const seenPairs = new Set<string>()
  const conflicts: ScheduleConflict[] = []

  for (const now of timestamps) {
    const result = evaluateEventSchedule(probed, { now })
    for (const evaluation of result.evaluations) {
      if (!evaluation.suppressedBy || !evaluation.exclusiveGroup) continue
      const pairKey = `${evaluation.exclusiveGroup}:${evaluation.suppressedBy}:${evaluation.eventId}`
      if (seenPairs.has(pairKey)) continue
      seenPairs.add(pairKey)
      const winner = result.byId.get(evaluation.suppressedBy)
      const winnerPriority = winner?.priority ?? 0
      conflicts.push({
        exclusiveGroup: evaluation.exclusiveGroup,
        winnerId: evaluation.suppressedBy,
        suppressedId: evaluation.eventId,
        detectedAtMs: now,
        isPriorityTie: winnerPriority === evaluation.priority,
        priority: evaluation.priority,
        winnerPriority,
        suppressedPriority: evaluation.priority,
      })
    }
  }

  return conflicts
}

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const UNSAFE_URL_SCHEME_RE = /^\s*(?:javascript|data|vbscript):/i

function findUnsafeKey(value: unknown, path: string): string | undefined {
  if (!value || typeof value !== 'object') return undefined
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findUnsafeKey(value[i], `${path}[${i}]`)
      if (hit) return hit
    }
    return undefined
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) return `${path}.${key}`
    const hit = findUnsafeKey((value as Record<string, unknown>)[key], `${path}.${key}`)
    if (hit) return hit
  }
  return undefined
}

/**
 * Performs comprehensive validation & conflict detection over an event catalog,
 * reusing `validateEventCatalog()`, `validateEventConfiguration()`, and `evaluateEventSchedule()`.
 */
export function analyzeCatalog(events: readonly EventConfiguration[]): CatalogAnalysis {
  const issues: DiagnosticIssue[] = []
  let seq = 0
  const push = (
    severity: DiagnosticSeverity,
    category: DiagnosticCategory,
    eventId: EventId | undefined,
    path: string,
    message: string,
  ) => {
    seq += 1
    issues.push({
      id: `${category}-${seq}`,
      severity,
      category,
      eventId,
      path,
      message,
    })
  }

  if (events.length === 0) {
    push('warning', 'schema', undefined, '$.events', 'Event catalog contains no events.')
  }

  // 1. Catalog-level schema validation (including duplicate event IDs).
  const catalogResult = validateEventCatalog({
    schema: EVENT_CONFIG_SCHEMA_VERSION,
    events,
  })
  if (!catalogResult.ok) {
    for (const err of catalogResult.errors) {
      const match = /^\$\.events\[(\d+)\]/.exec(err.path)
      const index = match ? Number(match[1]) : -1
      const eventId = index >= 0 ? events[index]?.id : undefined
      push('error', classifySchemaPath(err.path, err.message), eventId, err.path, err.message)
    }
  }

  // 2. Also validate events individually for duplicate-ID cases skipped by catalog validation.
  const idCounts = new Map<string, number>()
  for (const event of events) {
    idCounts.set(event.id, (idCounts.get(event.id) ?? 0) + 1)
  }
  for (const [id, count] of idCounts) {
    if (count > 1) {
      const alreadyReported = issues.some(
        (i) => i.category === 'duplicate-id' && i.eventId === id,
      )
      if (!alreadyReported) {
        push('error', 'duplicate-id', id, `$.events[id=${id}]`, `duplicate event id "${id}"`)
      }
    }
  }

  // 3. Per-event semantic checks (recurrence completeness, plugin references, scopes).
  for (const event of events) {
    const single = validateEventConfiguration(event)
    if (!single.ok && catalogResult.ok) {
      for (const err of single.errors) {
        push('error', classifySchemaPath(err.path, err.message), event.id, err.path, err.message)
      }
    }

    // Recurrence validation.
    if (event.schedule.recurrence === 'annual') {
      if (!event.schedule.startDate || !event.schedule.endDate) {
        push(
          'error',
          'recurrence',
          event.id,
          '$.schedule.recurrence',
          'Annual recurrence requires both startDate and endDate.',
        )
      }
    } else if (
      (event.activationMode === 'automatic' || event.activationMode === 'hybrid') &&
      !event.schedule.startDate &&
      !event.schedule.endDate
    ) {
      push(
        'warning',
        'schedule',
        event.id,
        '$.schedule',
        'Automatic/hybrid event has no startDate or endDate, so its schedule window will never open.',
      )
    }

    // Plugin reference, scope, and particle budget validation.
    for (let i = 0; i < event.effects.length; i++) {
      const effect = event.effects[i]!
      const unsafePath = findUnsafeKey(effect.options, `$.effects[${i}].options`)
      if (unsafePath) {
        push('error', 'schema', event.id, unsafePath, `Unsafe object key detected at ${unsafePath}.`)
      }
      if (!isKnownPluginType(effect.pluginType)) {
        push(
          'error',
          'plugin',
          event.id,
          `$.effects[${i}].pluginType`,
          `Unknown plugin reference "${effect.pluginType}".`,
        )
        continue
      }
      if (effect.options?.ctaUrl !== undefined && !isSafeActionUrl(effect.options.ctaUrl)) {
        push(
          'error',
          'schema',
          event.id,
          `$.effects[${i}].options.ctaUrl`,
          `Unsafe CTA URL "${String(effect.options.ctaUrl)}". Use a relative path or http(s) URL.`,
        )
      }
      const cap = getPluginCapability(effect.pluginType)
      if (cap && effect.enabled) {
        const supportsGlobal = event.scopes.includes('global')
        const incompatible =
          !supportsGlobal &&
          !effect.scopes.some((scope) => event.scopes.includes(scope) || scope === 'global')
        if (incompatible) {
          push(
            'warning',
            'scope',
            event.id,
            `$.effects[${i}].scopes`,
            `Effect "${effect.id}" scopes (${effect.scopes.join(', ')}) do not overlap event scopes (${event.scopes.join(', ')}).`,
          )
        }
      }
      if (effect.pluginType === 'canvas-particles-2d' && effect.options) {
        const maxP = effect.options.maxParticles
        const redP = effect.options.reducedParticles
        const speed = effect.options.speed
        const intensity = effect.options.intensity
        if (typeof maxP === 'number' && maxP <= 0) {
          push(
            'warning',
            'plugin',
            event.id,
            `$.effects[${i}].options.maxParticles`,
            `Effect "${effect.id}" has maxParticles <= 0; no particles will render.`,
          )
        }
        if (typeof maxP === 'number' && typeof redP === 'number' && redP > maxP) {
          push(
            'warning',
            'plugin',
            event.id,
            `$.effects[${i}].options.reducedParticles`,
            `Effect "${effect.id}" reducedParticles (${redP}) exceeds maxParticles (${maxP}).`,
          )
        }
        if (typeof speed === 'number' && speed <= 0) {
          push(
            'warning',
            'plugin',
            event.id,
            `$.effects[${i}].options.speed`,
            `Effect "${effect.id}" speed must be positive; runtime falls back to 1.0.`,
          )
        }
        if (typeof intensity === 'number' && intensity <= 0) {
          push(
            'warning',
            'plugin',
            event.id,
            `$.effects[${i}].options.intensity`,
            `Effect "${effect.id}" intensity must be positive; runtime falls back to 1.0.`,
          )
        }
      }
    }

    // Animation FPS sanity check.
    if (
      typeof event.animation.fpsLimit === 'number' &&
      (event.animation.fpsLimit < 15 || event.animation.fpsLimit > 60)
    ) {
      push(
        'warning',
        'schema',
        event.id,
        '$.animation.fpsLimit',
        `FPS limit ${event.animation.fpsLimit} is outside the recommended 15–60 range.`,
      )
    }

    // Audio track safety checks.
    if (event.settings.ctaUrl !== undefined && !isSafeActionUrl(event.settings.ctaUrl)) {
      push(
        'error',
        'schema',
        event.id,
        '$.settings.ctaUrl',
        `Unsafe CTA URL "${String(event.settings.ctaUrl)}". Use a relative path or http(s) URL.`,
      )
    }
    if (event.sound.enabled && event.sound.tracks.length === 0) {
      push(
        'warning',
        'schema',
        event.id,
        '$.sound.tracks',
        'Audio is enabled but no tracks are configured.',
      )
    }
    for (let i = 0; i < event.sound.tracks.length; i++) {
      const track = event.sound.tracks[i]!
      if (UNSAFE_URL_SCHEME_RE.test(track.src)) {
        push(
          'error',
          'schema',
          event.id,
          `$.sound.tracks[${i}].src`,
          `Unsafe audio track URL scheme in "${track.src}".`,
        )
      }
    }
  }

  // 4. Exclusive-group & priority conflict detection powered by evaluateEventSchedule().
  const conflicts = detectConflicts(events)
  for (const conflict of conflicts) {
    if (conflict.isPriorityTie) {
      push(
        'warning',
        'priority',
        conflict.suppressedId,
        '$.priority',
        `Priority tie (${conflict.priority}) in group "${conflict.exclusiveGroup}" between "${conflict.winnerId}" and "${conflict.suppressedId}". Tie-break falls back to alphabetical ID.`,
      )
    } else {
      push(
        'warning',
        'exclusive-group',
        conflict.suppressedId,
        '$.exclusiveGroup',
        `Overlapping window in group "${conflict.exclusiveGroup}": "${conflict.suppressedId}" (priority ${conflict.suppressedPriority}) will be suppressed by "${conflict.winnerId}" (priority ${conflict.winnerPriority}).`,
      )
    }
  }

  const issuesByEventId = new Map<EventId, DiagnosticIssue[]>()
  for (const issue of issues) {
    if (!issue.eventId) continue
    const list = issuesByEventId.get(issue.eventId) ?? []
    list.push(issue)
    issuesByEventId.set(issue.eventId, list)
  }

  const errorCount = issues.filter((i) => i.severity === 'error').length
  const warningCount = issues.filter((i) => i.severity === 'warning').length

  return {
    valid: errorCount === 0,
    canExport: errorCount === 0,
    errorCount,
    warningCount,
    issues,
    issuesByEventId,
    conflicts,
  }
}
