import type { EventCleanupFn, EventId, EventLifecycleState } from './event.types.ts'

/**
 * Valid lifecycle state transitions enforced by the Event Manager.
 *
 * State model:
 * - `registered` -> `initializing` | `disposing`
 * - `initializing` -> `initialized` | `failed` | `disposing`
 * - `initialized` -> `activating` | `disposing`
 * - `activating` -> `active` | `failed` | `deactivating` | `disposing`
 * - `active` -> `deactivating` | `disposing`
 * - `deactivating` -> `deactivated` | `failed` | `disposing`
 * - `deactivated` -> `activating` | `initializing` | `disposing`
 * - `failed` -> `initializing` | `deactivating` | `disposing`
 * - `disposing` -> `disposed` | `failed`
 * - `disposed` is terminal until re-registered.
 */
export const EVENT_LIFECYCLE_TRANSITIONS: Readonly<
  Record<EventLifecycleState, readonly EventLifecycleState[]>
> = {
  registered: ['initializing', 'disposing'],
  initializing: ['initialized', 'failed', 'disposing'],
  initialized: ['activating', 'disposing'],
  activating: ['active', 'failed', 'deactivating', 'disposing'],
  active: ['deactivating', 'disposing'],
  deactivating: ['deactivated', 'failed', 'disposing'],
  deactivated: ['activating', 'initializing', 'disposing'],
  failed: ['initializing', 'deactivating', 'disposing'],
  disposing: ['disposed', 'failed'],
  disposed: [],
}

/** Error raised when code attempts an illegal lifecycle state transition. */
export class InvalidLifecycleTransitionError extends Error {
  readonly eventId: EventId
  readonly from: EventLifecycleState
  readonly to: EventLifecycleState

  constructor(eventId: EventId, from: EventLifecycleState, to: EventLifecycleState) {
    super(`Invalid lifecycle transition for event "${eventId}": ${from} -> ${to}`)
    this.name = 'InvalidLifecycleTransitionError'
    this.eventId = eventId
    this.from = from
    this.to = to
  }
}

export function canTransitionLifecycle(
  from: EventLifecycleState,
  to: EventLifecycleState,
): boolean {
  return EVENT_LIFECYCLE_TRANSITIONS[from].includes(to)
}

export function assertLifecycleTransition(
  eventId: EventId,
  from: EventLifecycleState,
  to: EventLifecycleState,
): void {
  if (!canTransitionLifecycle(from, to)) {
    throw new InvalidLifecycleTransitionError(eventId, from, to)
  }
}

export function isActiveLifecycleState(state: EventLifecycleState): boolean {
  return state === 'active'
}

export function isInitializedLifecycleState(state: EventLifecycleState): boolean {
  return (
    state === 'initialized' ||
    state === 'activating' ||
    state === 'active' ||
    state === 'deactivating' ||
    state === 'deactivated'
  )
}

export function isTerminalLifecycleState(state: EventLifecycleState): boolean {
  return state === 'disposed'
}

export type CleanupScope = {
  /** Registers a cleanup callback to execute when `runAll()` is called. */
  add: (cleanup: EventCleanupFn) => void
  /** Number of currently pending cleanup callbacks. */
  readonly size: number
  /**
   * Executes all registered cleanups in LIFO order and clears the list.
   * Failures are collected rather than aborting remaining cleanups so every listener,
   * timer, particle system, animation loop, and GPU resource still gets released.
   */
  runAll: () => Promise<readonly unknown[]>
}

export function createCleanupScope(): CleanupScope {
  const callbacks: EventCleanupFn[] = []
  let draining = false

  return {
    add(cleanup) {
      if (typeof cleanup === 'function') callbacks.push(cleanup)
    },
    get size() {
      return callbacks.length
    },
    async runAll() {
      if (draining) return []
      draining = true
      const errors: unknown[] = []
      try {
        // Run in reverse registration order so dependent resources dispose before owners.
        while (callbacks.length > 0) {
          const fn = callbacks.pop()!
          try {
            await fn()
          } catch (error) {
            errors.push(error)
          }
        }
      } finally {
        draining = false
      }
      return errors
    },
  }
}
