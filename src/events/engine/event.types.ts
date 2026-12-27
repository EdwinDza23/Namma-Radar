/**
 * Core contracts for the Namma Radar Events Management System.
 *
 * Architectural boundary:
 * - Zero runtime dependency on BMTC, Namma Metro, routing, vehicle tracking, MapLibre, or Three.js.
 * - New event types and effect plugins implement these contracts without modifying the engine.
 */

/** Stable lowercase kebab-case event identifier (e.g. `"christmas"`, `"new-year"`). */
export type EventId = string

/** Broad classification used for organization, filtering, and future scheduling policies. */
export type EventCategory =
  'seasonal' | 'holiday' | 'festival' | 'civic' | 'promotional' | 'special' | 'custom'

/** Administrative/configuration status of an event definition. */
export type EventStatus = 'draft' | 'scheduled' | 'active' | 'paused' | 'disabled' | 'archived'

/** How an event is eligible to be started once scheduling is introduced in a later phase. */
export type EventActivationMode = 'manual' | 'automatic' | 'hybrid'

/** Recurrence pattern stored in configuration metadata (evaluated by a future scheduler). */
export type EventRecurrence = 'none' | 'annual'

/** Runtime surface(s) an event or effect plugin may target. */
export type EventExecutionScope =
  'global' | 'map-2d' | 'metro-3d' | 'bus-3d' | 'ui-overlay' | 'audio'

/** Runtime lifecycle states coordinated by the Event Manager. */
export type EventLifecycleState =
  | 'registered'
  | 'initializing'
  | 'initialized'
  | 'activating'
  | 'active'
  | 'deactivating'
  | 'deactivated'
  | 'disposing'
  | 'disposed'
  | 'failed'

/** Named lifecycle operations supported by every event implementation. */
export type EventLifecyclePhase = 'register' | 'initialize' | 'activate' | 'deactivate' | 'dispose'

/** JSON-serializable scheduling metadata. No scheduling engine runs in Phase 1. */
export type EventScheduleConfig = {
  /** ISO-8601 date or timestamp marking start of window, or `null` when unscheduled. */
  startDate: string | null
  /** ISO-8601 date or timestamp marking end of window, or `null` when open-ended/unscheduled. */
  endDate: string | null
  /** Valid IANA timezone identifier (e.g. `"Asia/Kolkata"`). */
  timezone: string
  /** Optional recurrence indicator for future scheduling phases. */
  recurrence: EventRecurrence
}

/** Declarative descriptor for a pluggable visual/behavioral effect attached to an event. */
export type EventEffectConfig = {
  id: string
  pluginType: string
  enabled: boolean
  scopes: readonly EventExecutionScope[]
  options?: Readonly<Record<string, unknown>>
}

/** Animation budget and accessibility settings for an event. */
export type EventAnimationConfig = {
  enabled: boolean
  respectReducedMotion: boolean
  fpsLimit?: number
  preset?: string
  options?: Readonly<Record<string, unknown>>
}

/** Single audio asset entry for events with optional playlists. */
export type EventSoundTrackConfig = {
  id: string
  title: string
  src: string
}

/** Declarative sound settings. Audio playback itself is provided by future plugins. */
export type EventSoundConfig = {
  enabled: boolean
  defaultMuted: boolean
  /** Normalized volume in `[0, 1]`. */
  volume: number
  fadeInMs?: number
  loop?: boolean
  tracks: readonly EventSoundTrackConfig[]
}

/** Theme tokens, CSS hooks, and lighting overrides an event may request. */
export type EventThemeConfig = {
  enabled: boolean
  className?: string
  tokens?: Readonly<Record<string, string>>
  lightingOverrides?: Readonly<Record<string, Readonly<Record<string, string | number>>>>
}

/** Full JSON-serializable configuration describing a single seasonal or special event. */
export type EventConfiguration = {
  schema: 1
  id: EventId
  name: string
  description?: string
  version: string
  category: EventCategory
  status: EventStatus
  activationMode: EventActivationMode
  /** Higher values take precedence when multiple events overlap. */
  priority: number
  scopes: readonly EventExecutionScope[]
  /** Optional conflict group identifier for future exclusivity policies. */
  exclusiveGroup?: string
  schedule: EventScheduleConfig
  effects: readonly EventEffectConfig[]
  animation: EventAnimationConfig
  sound: EventSoundConfig
  theme: EventThemeConfig
  /** Event-specific arbitrary JSON settings owned by the event implementation. */
  settings: Readonly<Record<string, unknown>>
  tags?: readonly string[]
}

/** Root structure of `src/events/configuration/events.json`. */
export type EventCatalogConfig = {
  schema: 1
  events: readonly EventConfiguration[]
}

/** Cleanup callback registered during initialize/activate and executed on deactivate/dispose. */
export type EventCleanupFn = () => void | Promise<void>

/** Read-only metadata exposed by a registered event implementation. */
export type EventPluginMetadata = {
  name: string
  version: string
  category: EventCategory
  supportedScopes: readonly EventExecutionScope[]
  description?: string
}

/** Context passed when an event is registered into an EventRegistry. */
export type EventRegistrationContext = {
  eventId: EventId
  metadata: EventPluginMetadata
}

/** Execution context supplied to initialize, activate, deactivate, and dispose hooks. */
export type EventContext = {
  eventId: EventId
  config: EventConfiguration
  /** Aborted when the current lifecycle scope (activation or entire event) tears down. */
  signal: AbortSignal
  /** Resolved accessibility preference at lifecycle invocation time. */
  reducedMotion: boolean
  /** Registers a sync or async cleanup callback released in LIFO order on teardown. */
  registerCleanup: (cleanup: EventCleanupFn) => void
}

/** Lifecycle contract every event implementation provides. */
export type EventLifecycleHooks = {
  register?: (context: EventRegistrationContext) => void
  initialize?: (context: EventContext) => void | Promise<void>
  activate?: (context: EventContext) => void | Promise<void>
  deactivate?: (context: EventContext) => void | Promise<void>
  dispose?: (context: EventContext) => void | Promise<void>
}

/** Complete registrable event implementation paired with its metadata and lifecycle hooks. */
export type EventDefinition = {
  id: EventId
  metadata: EventPluginMetadata
  defaultConfig?: EventConfiguration
  lifecycle: EventLifecycleHooks
}

/** Structured error emitted when a lifecycle or registration operation fails. */
export type EventManagerError = {
  eventId: EventId
  phase: EventLifecyclePhase
  message: string
  cause?: unknown
  timestamp: number
}

/** Immutable runtime state snapshot tracked by the Event Manager for each registered event. */
export type EventRuntimeSnapshot = {
  id: EventId
  metadata: EventPluginMetadata
  state: EventLifecycleState
  config: EventConfiguration | undefined
  activeScopes: readonly EventExecutionScope[]
  initCount: number
  activationCount: number
  lastTransitionAt: number
  lastError: EventManagerError | undefined
}

/** Non-throwing result returned by Event Manager lifecycle methods. */
export type EventOperationResult = {
  ok: boolean
  eventId: EventId
  phase: EventLifecyclePhase
  state: EventLifecycleState | undefined
  /** True when the call was a safe no-op (e.g. already initialized/active/disposed). */
  skipped?: boolean
  reason?: string
  error?: EventManagerError
}

export type EventStateChangeListener = (snapshot: EventRuntimeSnapshot) => void
export type EventErrorListener = (error: EventManagerError) => void
