import type { EventConfiguration, EventExecutionScope } from '../engine/event.types.ts'

/** Returns true when an event configuration targets the requested execution scope. */
export function eventMatchesScope(
  config: Pick<EventConfiguration, 'scopes'>,
  scope: EventExecutionScope,
): boolean {
  return config.scopes.includes('global') || config.scopes.includes(scope)
}

/**
 * Safely detects `prefers-reduced-motion: reduce` in both browser and Node environments.
 */
export function detectReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Sorts event configurations in execution precedence order (highest priority first, then ID).
 */
export function sortEventsByPriority<T extends Pick<EventConfiguration, 'id' | 'priority'>>(
  events: readonly T[],
): T[] {
  return [...events].sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority
    return a.id.localeCompare(b.id)
  })
}
