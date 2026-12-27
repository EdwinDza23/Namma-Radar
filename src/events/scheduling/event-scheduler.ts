import type { EventConfiguration, EventId } from '../engine/event.types.ts'

export type EventOverride = 'on' | 'off'

export type EventOverrideMap = Readonly<Record<EventId, EventOverride | undefined>>

export type EventScheduleOptions = {
  /** Evaluation instant (UTC epoch milliseconds or `Date`). Defaults to `Date.now()`. */
  now?: number | Date
  /** Explicit user opt-in/opt-out overrides keyed by `eventId`. */
  overrides?: EventOverrideMap
  /**
   * When true, `disabled` or `archived` events can still be activated via explicit manual `'on'`
   * override (defaults to `false`).
   */
  allowManualOnDisabled?: boolean
}

export type EventScheduleEvaluation = {
  eventId: EventId
  status: EventConfiguration['status']
  activationMode: EventConfiguration['activationMode']
  priority: number
  exclusiveGroup: string | undefined
  timezone: string
  inWindow: boolean
  override: EventOverride | undefined
  /** True when the event wants to be active before `exclusiveGroup` conflict resolution. */
  eligible: boolean
  /** True when the event is selected to run after priority & exclusivity resolution. */
  active: boolean
  /** Winning event ID when suppressed by another event in the same `exclusiveGroup`. */
  suppressedBy: EventId | undefined
  reason: string
}

export type EventScheduleResult = {
  evaluatedAt: number
  evaluations: readonly EventScheduleEvaluation[]
  activeEventIds: readonly EventId[]
  byId: ReadonlyMap<EventId, EventScheduleEvaluation>
}

type LocalCalendarParts = {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

const formatterCache = new Map<string, Intl.DateTimeFormat>()
const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

function getTimeZoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    formatterCache.set(timeZone, formatter)
  }
  return formatter
}

function getLocalParts(timestampMs: number, timeZone: string): LocalCalendarParts {
  const parts = getTimeZoneFormatter(timeZone).formatToParts(new Date(timestampMs))
  const map: Record<string, number> = {}
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = Number(part.value)
  }
  return {
    year: map.year ?? 1970,
    month: map.month ?? 1,
    day: map.day ?? 1,
    // Intl can emit hour "24" for midnight in some locales/engines.
    hour: map.hour === 24 ? 0 : (map.hour ?? 0),
    minute: map.minute ?? 0,
    second: map.second ?? 0,
  }
}

/** Numeric key (MM * 1e8 + DD * 1e6 + HH * 1e4 + mm * 1e2 + ss) for annual comparisons. */
function annualSortKey(
  p: Pick<LocalCalendarParts, 'month' | 'day' | 'hour' | 'minute' | 'second'>,
) {
  return p.month * 100_000_000 + p.day * 1_000_000 + p.hour * 10_000 + p.minute * 100 + p.second
}

function parseBoundaryParts(
  iso: string,
  timeZone: string,
  boundary: 'start' | 'end',
): { timestampMs: number; local: LocalCalendarParts } | undefined {
  const dateOnlyMatch = DATE_ONLY_PATTERN.exec(iso)
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1])
    const month = Number(dateOnlyMatch[2])
    const day = Number(dateOnlyMatch[3])
    const local: LocalCalendarParts =
      boundary === 'start'
        ? { year, month, day, hour: 0, minute: 0, second: 0 }
        : { year, month, day, hour: 23, minute: 59, second: 59 }
    return {
      timestampMs: Date.parse(boundary === 'start' ? `${iso}T00:00:00Z` : `${iso}T23:59:59.999Z`),
      local,
    }
  }
  const timestampMs = Date.parse(iso)
  if (!Number.isFinite(timestampMs)) return undefined
  return { timestampMs, local: getLocalParts(timestampMs, timeZone) }
}

/**
 * Evaluates whether `nowMs` falls within an event's configured schedule window in its IANA
 * timezone. Supports both exact (`none`) and `annual` recurrence, including cross-year windows
 * such as `Dec 31` -> `Jan 2`.
 */
export function isEventInScheduleWindow(
  event: Pick<EventConfiguration, 'schedule'>,
  nowMs: number,
): boolean {
  const { startDate, endDate, timezone, recurrence } = event.schedule
  if (startDate === null && endDate === null) return false

  let nowLocal: LocalCalendarParts
  try {
    nowLocal = getLocalParts(nowMs, timezone)
  } catch {
    return false
  }

  const start = startDate ? parseBoundaryParts(startDate, timezone, 'start') : undefined
  const end = endDate ? parseBoundaryParts(endDate, timezone, 'end') : undefined
  if (startDate && !start) return false
  if (endDate && !end) return false

  if (recurrence === 'annual' && start && end) {
    const nowKey = annualSortKey(nowLocal)
    const startKey = annualSortKey(start.local)
    const endKey = annualSortKey(end.local)
    if (startKey <= endKey) {
      return nowKey >= startKey && nowKey <= endKey
    }
    // Cross-year window (e.g. Dec 28 -> Jan 3): active at either end of the calendar year.
    return nowKey >= startKey || nowKey <= endKey
  }

  // Exact (non-recurring) window: compare date-only locally, timestamps in UTC epoch ms.
  const isDateOnlyStart = startDate ? DATE_ONLY_PATTERN.test(startDate) : false
  const isDateOnlyEnd = endDate ? DATE_ONLY_PATTERN.test(endDate) : false
  const localEpochKey = (p: LocalCalendarParts) => p.year * 10_000_000_000 + annualSortKey(p)
  const nowEpochKey = localEpochKey(nowLocal)

  if (start) {
    if (isDateOnlyStart) {
      if (nowEpochKey < localEpochKey(start.local)) return false
    } else if (nowMs < start.timestampMs) {
      return false
    }
  }
  if (end) {
    if (isDateOnlyEnd) {
      if (nowEpochKey > localEpochKey(end.local)) return false
    } else if (nowMs > end.timestampMs) {
      return false
    }
  }
  return true
}

function isStatusSchedulable(status: EventConfiguration['status']): boolean {
  return status === 'scheduled' || status === 'active'
}

/**
 * Deterministically evaluates a list of event configurations against the current instant,
 * user overrides, activation modes, priorities, and `exclusiveGroup` conflicts.
 *
 * Precedence rules inside an `exclusiveGroup`:
 * 1. Explicit manual override (`overrides[id] === 'on'`) beats automatic scheduling.
 * 2. Higher integer `priority` wins.
 * 3. Deterministic ascending `id` tie-break.
 */
export function evaluateEventSchedule(
  events: readonly EventConfiguration[],
  options: EventScheduleOptions = {},
): EventScheduleResult {
  const evaluatedAt =
    options.now instanceof Date ? options.now.getTime() : (options.now ?? Date.now())
  const overrides = options.overrides ?? {}
  const allowManualOnDisabled = Boolean(options.allowManualOnDisabled)

  const drafts: EventScheduleEvaluation[] = events.map((event) => {
    const override = overrides[event.id]
    const inWindow = isEventInScheduleWindow(event, evaluatedAt)
    const blockedByStatus = event.status === 'disabled' || event.status === 'archived'
    const schedulable = isStatusSchedulable(event.status)

    let eligible = false
    let reason = 'inactive'

    if (blockedByStatus && !(allowManualOnDisabled && override === 'on')) {
      eligible = false
      reason = `status "${event.status}" blocks activation`
    } else if (override === 'off') {
      eligible = false
      reason = 'manually turned off'
    } else if (override === 'on') {
      eligible = true
      reason = 'manually enabled'
    } else if (event.activationMode === 'manual') {
      eligible = false
      reason = inWindow ? 'manual mode (in window, awaiting opt-in)' : 'manual mode'
    } else if (schedulable && inWindow) {
      eligible = true
      reason = `scheduled window active (${event.activationMode})`
    } else {
      eligible = false
      reason = schedulable ? 'outside schedule window' : `status "${event.status}" not scheduled`
    }

    return {
      eventId: event.id,
      status: event.status,
      activationMode: event.activationMode,
      priority: event.priority,
      exclusiveGroup: event.exclusiveGroup,
      timezone: event.schedule.timezone,
      inWindow,
      override,
      eligible,
      active: false,
      suppressedBy: undefined,
      reason,
    }
  })

  // Resolve exclusiveGroup conflicts deterministically.
  const sorted = [...drafts].sort((a, b) => {
    const aManual = a.override === 'on' ? 1 : 0
    const bManual = b.override === 'on' ? 1 : 0
    if (bManual !== aManual) return bManual - aManual
    if (b.priority !== a.priority) return b.priority - a.priority
    return a.eventId.localeCompare(b.eventId)
  })

  const groupWinners = new Map<string, EventId>()
  for (const item of sorted) {
    if (!item.eligible) continue
    if (!item.exclusiveGroup) {
      item.active = true
      continue
    }
    const existingWinner = groupWinners.get(item.exclusiveGroup)
    if (!existingWinner) {
      groupWinners.set(item.exclusiveGroup, item.eventId)
      item.active = true
    } else {
      item.active = false
      item.suppressedBy = existingWinner
      item.reason = `suppressed by higher-precedence event "${existingWinner}" in group "${item.exclusiveGroup}"`
    }
  }

  const byId = new Map<EventId, EventScheduleEvaluation>()
  const activeEventIds: EventId[] = []
  for (const item of sorted) {
    byId.set(item.eventId, item)
    if (item.active) activeEventIds.push(item.eventId)
  }

  return {
    evaluatedAt,
    evaluations: sorted,
    activeEventIds,
    byId,
  }
}
