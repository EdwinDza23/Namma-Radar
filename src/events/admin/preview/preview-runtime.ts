import { createEventManager, type EventManager } from '../../engine/event-manager.ts'
import { createEventRegistry, type EventRegistry } from '../../engine/event-registry.ts'
import type {
  EventConfiguration,
  EventDefinition,
  EventId,
  EventRuntimeSnapshot,
} from '../../engine/event.types.ts'
import {
  evaluateEventSchedule,
  type EventOverrideMap,
  type EventScheduleResult,
} from '../../scheduling/event-scheduler.ts'
import {
  getEventDefinitionFactory,
  registerEventDefinitionFactory,
} from '../../ecosystem/event-extensions.ts'
import { createChristmasEventDefinition, createPluginDrivenLifecycle } from '../../christmas/christmas.event.ts'
import { createNewYearEventDefinition } from '../../new-year/new-year.event.ts'

// Ensure built-in factories are registered even when preview-runtime is imported directly.
if (!getEventDefinitionFactory('christmas')) {
  registerEventDefinitionFactory(
    'christmas',
    (config, options) => createChristmasEventDefinition(config, options),
    { protected: true },
  )
}
if (!getEventDefinitionFactory('new-year')) {
  registerEventDefinitionFactory(
    'new-year',
    (config, options) => createNewYearEventDefinition(config, options),
    { protected: true },
  )
}

export type PreviewClockPreset = {
  id: string
  label: string
  description: string
  iso: string
}

export const PREVIEW_CLOCK_PRESETS: readonly PreviewClockPreset[] = [
  {
    id: 'christmas-start',
    label: 'Dec 20 · Start',
    description: 'Christmas window opens (00:00 IST)',
    iso: '2026-12-20T00:00:00+05:30',
  },
  {
    id: 'christmas-day',
    label: 'Dec 25 · Christmas',
    description: 'Midday Christmas Day in Bengaluru',
    iso: '2026-12-25T12:00:00+05:30',
  },
  {
    id: 'dec-30-end',
    label: 'Dec 30 · 23:59',
    description: 'Last minute before New Year handoff',
    iso: '2026-12-30T23:59:30+05:30',
  },
  {
    id: 'new-year-eve',
    label: 'Dec 31 · NYE',
    description: 'New Year Eve transition & overlap check',
    iso: '2026-12-31T23:30:00+05:30',
  },
  {
    id: 'new-year-day',
    label: 'Jan 1 · New Year',
    description: 'Cross-year window active (2027)',
    iso: '2027-01-01T12:00:00+05:30',
  },
  {
    id: 'post-season',
    label: 'Jan 3 · Post-Season',
    description: 'All default seasonal windows closed',
    iso: '2027-01-03T09:00:00+05:30',
  },
] as const

export type UpcomingScheduleEntry = {
  eventId: EventId
  eventName: string
  status: EventConfiguration['status']
  activationMode: EventConfiguration['activationMode']
  priority: number
  exclusiveGroup: string | undefined
  timezone: string
  nextStartMs: number | undefined
  nextEndMs: number | undefined
  currentlyInWindow: boolean
}

export type TimelineBandSample = {
  dayOfYear: number
  timestampMs: number
  activeEventIds: readonly EventId[]
  suppressedEventIds: readonly EventId[]
}

export type IsolatedPreviewRuntime = {
  readonly registry: EventRegistry
  readonly manager: EventManager
  syncCatalog: (events: readonly EventConfiguration[]) => void
  evaluate: (options: {
    nowMs: number
    overrides?: EventOverrideMap
    simulateAuto?: boolean
    allowManualOnDisabled?: boolean
  }) => EventScheduleResult
  syncManagerToSchedule: (result: EventScheduleResult) => Promise<readonly EventRuntimeSnapshot[]>
  dispose: () => Promise<void>
}

function buildDefinitionForConfig(config: EventConfiguration): EventDefinition {
  const factory = getEventDefinitionFactory(config.id)
  if (factory) return factory(config)
  return {
    id: config.id,
    metadata: {
      name: config.name,
      version: config.version,
      category: config.category,
      supportedScopes: config.scopes,
      description: config.description,
    },
    defaultConfig: config,
    lifecycle: createPluginDrivenLifecycle(),
  }
}

/**
 * Isolated in-memory preview runtime built strictly on `createEventRegistry()`,
 * `createEventManager()`, and `evaluateEventSchedule()`.
 *
 * Simulated time and overrides never mutate the global `Date`, `localStorage`,
 * or the production `useEventStudio()` instance.
 */
export function createIsolatedPreviewRuntime(
  initialEvents: readonly EventConfiguration[],
  options?: { reducedMotion?: () => boolean },
): IsolatedPreviewRuntime {
  const registry = createEventRegistry()
  const manager = createEventManager({
    registry,
    reducedMotion: options?.reducedMotion ?? (() => false),
  })
  let currentConfigs: readonly EventConfiguration[] = []

  const syncCatalog = (events: readonly EventConfiguration[]) => {
    currentConfigs = events
    const seen = new Set<string>()
    for (const config of events) {
      if (!config.id || seen.has(config.id)) continue
      seen.add(config.id)
      try {
        if (!registry.has(config.id)) {
          manager.register(buildDefinitionForConfig(config), config)
        } else {
          manager.configure(config)
        }
      } catch {
        // Ignore temporarily invalid drafts while the admin is still typing.
      }
    }
    // Remove stale IDs that were renamed or deleted so ghost events never linger in preview.
    for (const registeredId of [...registry.listIds()]) {
      if (!seen.has(registeredId)) {
        void manager.deactivate(registeredId)
        registry.unregister(registeredId)
      }
    }
  }

  syncCatalog(initialEvents)

  return {
    registry,
    manager,
    syncCatalog,
    evaluate({ nowMs, overrides, simulateAuto = false, allowManualOnDisabled = false }) {
      const effectiveEvents = simulateAuto
        ? currentConfigs.map((event) =>
            event.activationMode === 'manual' && event.status !== 'disabled' && event.status !== 'archived'
              ? { ...event, activationMode: 'automatic' as const }
              : event,
          )
        : currentConfigs
      return evaluateEventSchedule(effectiveEvents, {
        now: nowMs,
        overrides,
        allowManualOnDisabled,
      })
    },
    async syncManagerToSchedule(result) {
      const activeSet = new Set(result.activeEventIds)
      for (const config of currentConfigs) {
        if (!registry.has(config.id)) continue
        if (activeSet.has(config.id)) {
          await manager.activate(config.id, { force: true })
        } else {
          await manager.deactivate(config.id)
        }
      }
      return manager.getAllSnapshots()
    },
    async dispose() {
      await manager.disposeAll()
    },
  }
}

/**
 * Resolves the next occurrence start/end timestamps for upcoming schedule displays.
 */
export function computeUpcomingSchedule(
  events: readonly EventConfiguration[],
  fromMs: number,
): UpcomingScheduleEntry[] {
  const result: UpcomingScheduleEntry[] = []
  const evalNow = evaluateEventSchedule(events, { now: fromMs })
  const baseYear = new Date(fromMs).getUTCFullYear()

  for (const event of events) {
    let nextStartMs: number | undefined
    let nextEndMs: number | undefined

    if (event.schedule.startDate) {
      const rawStart = Date.parse(event.schedule.startDate)
      if (Number.isFinite(rawStart)) {
        nextStartMs = rawStart
        if (event.schedule.recurrence === 'annual' && rawStart < fromMs) {
          const d = new Date(rawStart)
          for (let yearOffset = 0; yearOffset <= 2; yearOffset++) {
            const candidate = Date.UTC(
              baseYear + yearOffset,
              d.getUTCMonth(),
              d.getUTCDate(),
              d.getUTCHours(),
              d.getUTCMinutes(),
              d.getUTCSeconds(),
            )
            if (candidate >= fromMs) {
              nextStartMs = candidate
              break
            }
          }
        }
      }
    }

    if (event.schedule.endDate) {
      const rawEnd = Date.parse(event.schedule.endDate)
      if (Number.isFinite(rawEnd)) {
        nextEndMs = rawEnd
        if (event.schedule.recurrence === 'annual' && rawEnd < fromMs) {
          const d = new Date(rawEnd)
          for (let yearOffset = 0; yearOffset <= 2; yearOffset++) {
            const candidate = Date.UTC(
              baseYear + yearOffset,
              d.getUTCMonth(),
              d.getUTCDate(),
              d.getUTCHours(),
              d.getUTCMinutes(),
              d.getUTCSeconds(),
            )
            if (candidate >= fromMs) {
              nextEndMs = candidate
              break
            }
          }
        }
      }
    }

    result.push({
      eventId: event.id,
      eventName: event.name,
      status: event.status,
      activationMode: event.activationMode,
      priority: event.priority,
      exclusiveGroup: event.exclusiveGroup,
      timezone: event.schedule.timezone,
      nextStartMs,
      nextEndMs,
      currentlyInWindow: evalNow.byId.get(event.id)?.inWindow ?? false,
    })
  }

  return result.sort((a, b) => {
    if (a.currentlyInWindow !== b.currentlyInWindow) return a.currentlyInWindow ? -1 : 1
    const aStart = a.nextStartMs ?? Number.MAX_SAFE_INTEGER
    const bStart = b.nextStartMs ?? Number.MAX_SAFE_INTEGER
    return aStart - bStart
  })
}

/**
 * Samples a day-by-day slice (default: 40-day seasonal span around Dec 10 → Jan 18) using
 * `evaluateEventSchedule()` so the clock scrubber can display active & conflict bands.
 */
export function sampleSeasonalTimeline(
  events: readonly EventConfiguration[],
  anchorStartMs: number,
  days = 40,
  options?: { overrides?: EventOverrideMap; simulateAuto?: boolean },
): TimelineBandSample[] {
  const effectiveEvents = options?.simulateAuto
    ? events.map((event) =>
        event.activationMode === 'manual' && event.status !== 'disabled' && event.status !== 'archived'
          ? { ...event, activationMode: 'automatic' as const }
          : event,
      )
    : events
  const samples: TimelineBandSample[] = []
  const dayMs = 86_400_000
  for (let i = 0; i < days; i++) {
    // Sample at midday UTC (+05:30 = 17:30 IST) for clean calendar-day representation.
    const timestampMs = anchorStartMs + i * dayMs
    const evalRes = evaluateEventSchedule(effectiveEvents, {
      now: timestampMs,
      overrides: options?.overrides,
    })
    samples.push({
      dayOfYear: i,
      timestampMs,
      activeEventIds: evalRes.activeEventIds,
      suppressedEventIds: evalRes.evaluations
        .filter((e) => Boolean(e.suppressedBy))
        .map((e) => e.eventId),
    })
  }
  return samples
}
