import type { EventId } from '../engine/event.types.ts'
import { isValidEventId } from '../engine/event-registry.ts'
import type { EventOverride, EventOverrideMap } from '../scheduling/event-scheduler.ts'
import {
  CHRISTMAS_STORAGE_KEY,
  resolveInitialChristmasMode,
  saveChristmasMode,
} from '../../features/christmas/christmas-config.ts'

export const EVENTS_STATE_STORAGE_KEY = 'namma-radar-events-state'
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function safeReadStorage(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null
  } catch {
    return null
  }
}

function safeWriteStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value)
  } catch {
    // Event overrides still work for this tab when storage is blocked.
  }
}

function readStoredOverrides(): Record<EventId, EventOverride> {
  const raw = safeReadStorage(EVENTS_STATE_STORAGE_KEY)
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<EventId, EventOverride> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (UNSAFE_KEYS.has(k) || !isValidEventId(k)) continue
      if (v === 'on' || v === 'off') out[k] = v
    }
    return out
  } catch {
    return {}
  }
}

/**
 * Reads initial user event overrides while preserving full backward compatibility with
 * `bmtcradar-christmas`, `?christmas=1/0`, and `VITE_CHRISTMAS_MODE`.
 */
export function resolveInitialEventOverrides(options?: {
  search?: string
  envChristmas?: string | boolean
}): EventOverrideMap {
  const overrides: Record<EventId, EventOverride> = readStoredOverrides()
  const search =
    options?.search !== undefined
      ? options.search
      : typeof window !== 'undefined'
        ? window.location.search
        : ''

  // Legacy Christmas flag/query/storage precedence.
  const christmasSaved = safeReadStorage(CHRISTMAS_STORAGE_KEY)
  const hasChristmasSignal =
    christmasSaved === 'on' ||
    christmasSaved === 'off' ||
    (search && new URLSearchParams(search).has('christmas')) ||
    options?.envChristmas !== undefined ||
    Boolean(import.meta.env?.VITE_CHRISTMAS_MODE)
  if (hasChristmasSignal) {
    const enabled = resolveInitialChristmasMode({
      search,
      saved: christmasSaved,
      envValue: options?.envChristmas,
    })
    overrides.christmas = enabled ? 'on' : 'off'
  }

  // Generic `?event=<id>` query support plus legacy `?new-year=1/0`.
  if (search) {
    const params = new URLSearchParams(search)
    const ny = params.get('new-year')?.trim().toLowerCase()
    if (ny === '1' || ny === 'true') overrides['new-year'] = 'on'
    else if (ny === '0' || ny === 'false') overrides['new-year'] = 'off'

    const explicitEvent = params.get('event')?.trim().toLowerCase()
    if (explicitEvent === 'none') {
      overrides.christmas = 'off'
      for (const key of Object.keys(overrides)) {
        if (overrides[key] === 'on') overrides[key] = 'off'
      }
      if (params.has('new-year') || overrides['new-year'] !== undefined) {
        overrides['new-year'] = 'off'
      }
    } else if (explicitEvent && !UNSAFE_KEYS.has(explicitEvent) && isValidEventId(explicitEvent)) {
      for (const key of Object.keys(overrides)) {
        if (key !== explicitEvent && overrides[key] === 'on') overrides[key] = 'off'
      }
      overrides[explicitEvent] = 'on'
    }
  }

  return overrides
}

/**
 * Persists a user override for an event. Keeps legacy `bmtcradar-christmas` synchronized and
 * clears stale URL query params that would otherwise override the saved choice on reload.
 */
export function saveEventOverride(eventId: EventId, override: EventOverride | undefined): void {
  if (eventId === 'christmas' && override !== undefined) {
    saveChristmasMode(override === 'on')
  }
  const current = readStoredOverrides()
  if (override === undefined) delete current[eventId]
  else current[eventId] = override
  safeWriteStorage(EVENTS_STATE_STORAGE_KEY, JSON.stringify(current))

  if (typeof window === 'undefined') return
  const url = new URL(window.location.href)
  let changed = false
  if (url.searchParams.has(eventId)) {
    url.searchParams.delete(eventId)
    changed = true
  }
  if (url.searchParams.has('event')) {
    url.searchParams.delete('event')
    changed = true
  }
  if (changed) {
    window.history.replaceState(window.history.state, '', url)
  }
}
