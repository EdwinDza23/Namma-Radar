import type {
  EventCleanupFn,
  EventEffectConfig,
  EventExecutionScope,
  EventId,
} from '../engine/event.types.ts'

/**
 * Contract for reusable effect plugins introduced in Phase 2 (e.g. snowfall, confetti,
 * fireworks, audio playlists, banners, theme overrides).
 */
export type EventPluginContext = {
  eventId: EventId
  effect: EventEffectConfig
  signal: AbortSignal
  reducedMotion: boolean
  registerCleanup: (cleanup: EventCleanupFn) => void
}

export type EventPluginInstance = {
  /** Starts or attaches the effect. Repeated calls while active must be idempotent. */
  activate?: (context: EventPluginContext) => void | Promise<void>
  /** Stops or detaches the effect without destroying reusable buffers if desired. */
  deactivate?: () => void | Promise<void>
  /** Releases all listeners, timers, particle systems, animation loops, and GPU resources. */
  dispose: () => void | Promise<void>
}

export type EventPluginFactory = {
  /** Unique plugin identifier matched by `EventEffectConfig.pluginType`. */
  readonly pluginType: string
  /** Runtime surfaces this plugin supports. */
  readonly supportedScopes: readonly EventExecutionScope[]
  /** Creates a new plugin instance for a single event effect configuration. */
  create: (context: EventPluginContext) => EventPluginInstance | Promise<EventPluginInstance>
}
