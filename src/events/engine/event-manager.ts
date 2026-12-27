import { assertValidEventConfiguration } from '../configuration/event.schema.ts'
import {
  assertLifecycleTransition,
  createCleanupScope,
  type CleanupScope,
} from './event-lifecycle.ts'
import { DuplicateEventError, createEventRegistry, type EventRegistry } from './event-registry.ts'
import type {
  EventConfiguration,
  EventContext,
  EventDefinition,
  EventErrorListener,
  EventId,
  EventLifecyclePhase,
  EventLifecycleState,
  EventManagerError,
  EventOperationResult,
  EventRuntimeSnapshot,
  EventStateChangeListener,
} from './event.types.ts'

export type EventManagerOptions = {
  /** Optional external registry instance; creates an isolated registry when omitted. */
  registry?: EventRegistry
  /** Optional pre-validated event configurations indexed by `config.id`. */
  configs?: readonly EventConfiguration[]
  /** Accessibility probe passed to event lifecycle hooks. */
  reducedMotion?: () => boolean
  /** Optional global error sink called whenever a lifecycle operation fails. */
  onError?: EventErrorListener
  /** Optional listener notified after every lifecycle state transition. */
  onStateChange?: EventStateChangeListener
  /** Clock function for deterministic testing. */
  now?: () => number
}

export type LifecycleOptions = {
  /**
   * Allows initializing/activating an event whose config status is `disabled` or `archived`.
   * Defaults to `false` so inactive events are not started unintentionally.
   */
  force?: boolean
}

export type EventManager = {
  readonly registry: EventRegistry
  /** Registers an event definition (and optional validated config) without initializing it. */
  register: (definition: EventDefinition, config?: EventConfiguration) => void
  /** Validates and stores configuration for an already-registered event. */
  configure: (config: EventConfiguration) => void
  /** Initializes an event once. Repeated calls while initialized or active are safe no-ops. */
  initialize: (eventId: EventId, options?: LifecycleOptions) => Promise<EventOperationResult>
  /** Activates an event once (auto-initializing from `registered`). Prevents duplicate activation. */
  activate: (eventId: EventId, options?: LifecycleOptions) => Promise<EventOperationResult>
  /** Deactivates an active event and releases activation-scoped resources. */
  deactivate: (eventId: EventId) => Promise<EventOperationResult>
  /** Disposes an event (deactivating first if active) and releases all resources. */
  dispose: (eventId: EventId) => Promise<EventOperationResult>
  /** Disposes every managed event safely, isolating individual failures. */
  disposeAll: () => Promise<readonly EventOperationResult[]>
  getState: (eventId: EventId) => EventLifecycleState | undefined
  getSnapshot: (eventId: EventId) => EventRuntimeSnapshot | undefined
  getAllSnapshots: () => readonly EventRuntimeSnapshot[]
  getActiveEvents: () => readonly EventRuntimeSnapshot[]
  subscribe: (listener: EventStateChangeListener) => () => void
  onError: (listener: EventErrorListener) => () => void
}

type ManagedRecord = {
  id: EventId
  definition: EventDefinition
  config: EventConfiguration | undefined
  state: EventLifecycleState
  initCount: number
  activationCount: number
  lastTransitionAt: number
  lastError: EventManagerError | undefined
  initAbort: AbortController | undefined
  initCleanups: CleanupScope
  activationAbort: AbortController | undefined
  activationCleanups: CleanupScope
  /** Serializes concurrent lifecycle operations for this specific event ID. */
  queue: Promise<void>
}

function defaultReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

function isStatusBlocked(config: EventConfiguration | undefined): boolean {
  return config?.status === 'disabled' || config?.status === 'archived'
}

/**
 * Coordinates registration, configuration, initialization, activation, deactivation,
 * and disposal for independent events.
 *
 * Isolation guarantees:
 * - Events are never initialized automatically on registration.
 * - Plugin throws/rejections transition the affected event to `failed` without crashing the host.
 * - Concurrent lifecycle calls for the same event are serialized via a per-event queue.
 * - Cleanups run in LIFO order even when a lifecycle hook throws.
 */
export function createEventManager(options: EventManagerOptions = {}): EventManager {
  const registry = options.registry ?? createEventRegistry()
  const reducedMotion = options.reducedMotion ?? defaultReducedMotion
  const now = options.now ?? (() => Date.now())
  const records = new Map<EventId, ManagedRecord>()
  const pendingConfigs = new Map<EventId, EventConfiguration>()
  const stateListeners = new Set<EventStateChangeListener>()
  const errorListeners = new Set<EventErrorListener>()

  if (options.onStateChange) stateListeners.add(options.onStateChange)
  if (options.onError) errorListeners.add(options.onError)

  if (options.configs) {
    for (const rawConfig of options.configs) {
      const validated = assertValidEventConfiguration(rawConfig)
      pendingConfigs.set(validated.id, validated)
    }
  }

  const ensureRecord = (eventId: EventId): ManagedRecord | undefined => {
    const existing = records.get(eventId)
    if (existing) return existing
    const definition = registry.get(eventId)
    if (!definition) return undefined
    const config = pendingConfigs.get(eventId) ?? definition.defaultConfig
    const record: ManagedRecord = {
      id: eventId,
      definition,
      config,
      state: 'registered',
      initCount: 0,
      activationCount: 0,
      lastTransitionAt: now(),
      lastError: undefined,
      initAbort: undefined,
      initCleanups: createCleanupScope(),
      activationAbort: undefined,
      activationCleanups: createCleanupScope(),
      queue: Promise.resolve(),
    }
    records.set(eventId, record)
    return record
  }

  // Synchronize any events already present in a supplied registry without initializing them.
  for (const definition of registry.list()) {
    ensureRecord(definition.id)
  }

  const toSnapshot = (record: ManagedRecord): EventRuntimeSnapshot => ({
    id: record.id,
    metadata: record.definition.metadata,
    state: record.state,
    config: record.config,
    activeScopes:
      record.state === 'active'
        ? (record.config?.scopes ?? record.definition.metadata.supportedScopes)
        : [],
    initCount: record.initCount,
    activationCount: record.activationCount,
    lastTransitionAt: record.lastTransitionAt,
    lastError: record.lastError,
  })

  const notifyStateChange = (record: ManagedRecord) => {
    if (stateListeners.size === 0) return
    const snapshot = toSnapshot(record)
    for (const listener of stateListeners) {
      try {
        listener(snapshot)
      } catch {
        // Isolate observer errors so host coordination never breaks.
      }
    }
  }

  const recordError = (
    eventId: EventId,
    phase: EventLifecyclePhase,
    cause: unknown,
    record?: ManagedRecord,
  ): EventManagerError => {
    const err: EventManagerError = {
      eventId,
      phase,
      message: formatErrorMessage(cause),
      cause,
      timestamp: now(),
    }
    if (record) record.lastError = err
    for (const listener of errorListeners) {
      try {
        listener(err)
      } catch {
        // Isolate error listener failures.
      }
    }
    return err
  }

  const transition = (record: ManagedRecord, next: EventLifecycleState) => {
    if (record.state === next) return
    assertLifecycleTransition(record.id, record.state, next)
    record.state = next
    record.lastTransitionAt = now()
    notifyStateChange(record)
  }

  const runExclusive = <T>(record: ManagedRecord, task: () => Promise<T>): Promise<T> => {
    const run = record.queue.then(task, task)
    record.queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  const requireConfig = (record: ManagedRecord): EventConfiguration => {
    if (record.config) return record.config
    return {
      schema: 1,
      id: record.id,
      name: record.definition.metadata.name,
      ...(record.definition.metadata.description
        ? { description: record.definition.metadata.description }
        : {}),
      version: record.definition.metadata.version,
      category: record.definition.metadata.category,
      status: 'draft',
      activationMode: 'manual',
      priority: 0,
      scopes: record.definition.metadata.supportedScopes,
      schedule: { startDate: null, endDate: null, timezone: 'Asia/Kolkata', recurrence: 'none' },
      effects: [],
      animation: { enabled: true, respectReducedMotion: true },
      sound: { enabled: false, defaultMuted: true, volume: 0, tracks: [] },
      theme: { enabled: false },
      settings: {},
    }
  }

  const createContext = (
    record: ManagedRecord,
    abort: AbortController,
    cleanups: CleanupScope,
  ): EventContext => ({
    eventId: record.id,
    config: requireConfig(record),
    signal: abort.signal,
    reducedMotion: reducedMotion(),
    registerCleanup: (cleanup) => cleanups.add(cleanup),
  })

  const missingResult = (eventId: EventId, phase: EventLifecyclePhase): EventOperationResult => {
    const error = recordError(eventId, phase, new Error(`Event "${eventId}" is not registered`))
    return { ok: false, eventId, phase, state: undefined, error }
  }

  const initializeInternal = async (
    record: ManagedRecord,
    lifecycleOptions?: LifecycleOptions,
  ): Promise<EventOperationResult> => {
    if (
      record.state === 'initialized' ||
      record.state === 'active' ||
      record.state === 'deactivated'
    ) {
      return {
        ok: true,
        eventId: record.id,
        phase: 'initialize',
        state: record.state,
        skipped: true,
        reason: `Event already in state "${record.state}"`,
      }
    }
    if (record.state === 'disposed') {
      return {
        ok: false,
        eventId: record.id,
        phase: 'initialize',
        state: record.state,
        reason: 'Disposed events cannot be re-initialized',
      }
    }
    if (!lifecycleOptions?.force && isStatusBlocked(record.config)) {
      return {
        ok: false,
        eventId: record.id,
        phase: 'initialize',
        state: record.state,
        skipped: true,
        reason: `Event status "${record.config?.status}" prevents initialization`,
      }
    }

    transition(record, 'initializing')
    const abort = new AbortController()
    record.initAbort = abort
    try {
      const ctx = createContext(record, abort, record.initCleanups)
      await record.definition.lifecycle.initialize?.(ctx)
      record.initCount += 1
      record.lastError = undefined
      transition(record, 'initialized')
      return { ok: true, eventId: record.id, phase: 'initialize', state: record.state }
    } catch (cause) {
      abort.abort(cause)
      await record.initCleanups.runAll()
      record.initAbort = undefined
      const error = recordError(record.id, 'initialize', cause, record)
      transition(record, 'failed')
      return { ok: false, eventId: record.id, phase: 'initialize', state: record.state, error }
    }
  }

  const activateInternal = async (
    record: ManagedRecord,
    lifecycleOptions?: LifecycleOptions,
  ): Promise<EventOperationResult> => {
    if (record.state === 'active') {
      return {
        ok: true,
        eventId: record.id,
        phase: 'activate',
        state: record.state,
        skipped: true,
        reason: 'Event is already active',
      }
    }
    if (record.state === 'disposed') {
      return {
        ok: false,
        eventId: record.id,
        phase: 'activate',
        state: record.state,
        reason: 'Disposed events cannot be activated',
      }
    }
    if (record.state === 'failed') {
      return {
        ok: false,
        eventId: record.id,
        phase: 'activate',
        state: record.state,
        reason: 'Event is in failed state; call initialize() to retry',
        error: record.lastError,
      }
    }
    if (!lifecycleOptions?.force && isStatusBlocked(record.config)) {
      return {
        ok: false,
        eventId: record.id,
        phase: 'activate',
        state: record.state,
        skipped: true,
        reason: `Event status "${record.config?.status}" prevents activation`,
      }
    }

    if (record.state === 'registered') {
      const initResult = await initializeInternal(record, lifecycleOptions)
      if (!initResult.ok) return initResult
    }

    transition(record, 'activating')
    const abort = new AbortController()
    record.activationAbort = abort
    try {
      const ctx = createContext(record, abort, record.activationCleanups)
      await record.definition.lifecycle.activate?.(ctx)
      record.activationCount += 1
      record.lastError = undefined
      transition(record, 'active')
      return { ok: true, eventId: record.id, phase: 'activate', state: record.state }
    } catch (cause) {
      abort.abort(cause)
      await record.activationCleanups.runAll()
      record.activationAbort = undefined
      const error = recordError(record.id, 'activate', cause, record)
      transition(record, 'failed')
      return { ok: false, eventId: record.id, phase: 'activate', state: record.state, error }
    }
  }

  const deactivateInternal = async (record: ManagedRecord): Promise<EventOperationResult> => {
    if (
      record.state === 'registered' ||
      record.state === 'initialized' ||
      record.state === 'deactivated' ||
      record.state === 'disposed'
    ) {
      return {
        ok: true,
        eventId: record.id,
        phase: 'deactivate',
        state: record.state,
        skipped: true,
        reason: `Event is not active (state "${record.state}")`,
      }
    }

    transition(record, 'deactivating')
    const abort = record.activationAbort ?? new AbortController()
    abort.abort()
    record.activationAbort = undefined

    let firstError: unknown
    try {
      const ctx = createContext(record, abort, record.activationCleanups)
      await record.definition.lifecycle.deactivate?.(ctx)
    } catch (cause) {
      firstError = cause
    }
    const cleanupErrors = await record.activationCleanups.runAll()
    if (firstError === undefined && cleanupErrors.length > 0) {
      firstError = cleanupErrors[0]
    }

    if (firstError !== undefined) {
      const error = recordError(record.id, 'deactivate', firstError, record)
      transition(record, 'failed')
      return { ok: false, eventId: record.id, phase: 'deactivate', state: record.state, error }
    }

    transition(record, 'deactivated')
    return { ok: true, eventId: record.id, phase: 'deactivate', state: record.state }
  }

  const disposeInternal = async (record: ManagedRecord): Promise<EventOperationResult> => {
    if (record.state === 'disposed') {
      return {
        ok: true,
        eventId: record.id,
        phase: 'dispose',
        state: record.state,
        skipped: true,
        reason: 'Event is already disposed',
      }
    }

    if (record.state === 'active') {
      await deactivateInternal(record)
    }

    transition(record, 'disposing')
    const initAbort = record.initAbort ?? new AbortController()
    initAbort.abort()
    record.initAbort = undefined
    record.activationAbort?.abort()
    record.activationAbort = undefined

    let firstError: unknown
    try {
      const ctx = createContext(record, initAbort, record.initCleanups)
      await record.definition.lifecycle.dispose?.(ctx)
    } catch (cause) {
      firstError = cause
    }
    const activationCleanupErrors = await record.activationCleanups.runAll()
    const initCleanupErrors = await record.initCleanups.runAll()
    if (firstError === undefined) {
      firstError = activationCleanupErrors[0] ?? initCleanupErrors[0]
    }

    if (firstError !== undefined) {
      const error = recordError(record.id, 'dispose', firstError, record)
      transition(record, 'failed')
      return { ok: false, eventId: record.id, phase: 'dispose', state: record.state, error }
    }

    transition(record, 'disposed')
    return { ok: true, eventId: record.id, phase: 'dispose', state: record.state }
  }

  return {
    registry,
    register(definition, config) {
      const validated = config ? assertValidEventConfiguration(config) : undefined
      if (validated && validated.id !== definition.id) {
        throw new Error(
          `Event config id "${validated.id}" does not match definition id "${definition.id}"`,
        )
      }
      if (records.has(definition.id) && registry.has(definition.id)) {
        throw new DuplicateEventError(definition.id)
      }
      registry.register(definition)
      if (validated) pendingConfigs.set(validated.id, validated)
      // Re-create the managed record if a previously disposed event is re-registered cleanly.
      records.delete(definition.id)
      const record = ensureRecord(definition.id)!
      notifyStateChange(record)
    },
    configure(config) {
      const validated = assertValidEventConfiguration(config)
      pendingConfigs.set(validated.id, validated)
      const record = ensureRecord(validated.id)
      if (record) {
        record.config = validated
        notifyStateChange(record)
      }
    },
    async initialize(eventId, lifecycleOptions) {
      const record = ensureRecord(eventId)
      if (!record) return missingResult(eventId, 'initialize')
      return runExclusive(record, () => initializeInternal(record, lifecycleOptions))
    },
    async activate(eventId, lifecycleOptions) {
      const record = ensureRecord(eventId)
      if (!record) return missingResult(eventId, 'activate')
      return runExclusive(record, () => activateInternal(record, lifecycleOptions))
    },
    async deactivate(eventId) {
      const record = ensureRecord(eventId)
      if (!record) return missingResult(eventId, 'deactivate')
      return runExclusive(record, () => deactivateInternal(record))
    },
    async dispose(eventId) {
      const record = ensureRecord(eventId)
      if (!record) return missingResult(eventId, 'dispose')
      return runExclusive(record, () => disposeInternal(record))
    },
    async disposeAll() {
      const ids = Array.from(new Set([...registry.listIds(), ...records.keys()]))
      const results: EventOperationResult[] = []
      for (const id of ids) {
        const record = ensureRecord(id)
        if (!record) continue
        results.push(await runExclusive(record, () => disposeInternal(record)))
      }
      return results
    },
    getState(eventId) {
      return ensureRecord(eventId)?.state
    },
    getSnapshot(eventId) {
      const record = ensureRecord(eventId)
      return record ? toSnapshot(record) : undefined
    },
    getAllSnapshots() {
      for (const definition of registry.list()) ensureRecord(definition.id)
      return Array.from(records.values(), toSnapshot)
    },
    getActiveEvents() {
      for (const definition of registry.list()) ensureRecord(definition.id)
      return Array.from(records.values())
        .filter((record) => record.state === 'active')
        .map(toSnapshot)
    },
    subscribe(listener) {
      stateListeners.add(listener)
      return () => {
        stateListeners.delete(listener)
      }
    },
    onError(listener) {
      errorListeners.add(listener)
      return () => {
        errorListeners.delete(listener)
      }
    },
  }
}
