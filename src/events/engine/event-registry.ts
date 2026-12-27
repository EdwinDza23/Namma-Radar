import type { EventCategory, EventDefinition, EventExecutionScope, EventId } from './event.types.ts'

const EVENT_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function isValidEventId(value: string): value is EventId {
  return EVENT_ID_PATTERN.test(value)
}

/** Raised when registering an event whose ID is already present in the registry. */
export class DuplicateEventError extends Error {
  readonly eventId: EventId

  constructor(eventId: EventId) {
    super(`Event "${eventId}" is already registered`)
    this.name = 'DuplicateEventError'
    this.eventId = eventId
  }
}

/** Raised when an event definition fails structural validation during registration. */
export class InvalidEventDefinitionError extends Error {
  readonly eventId: string | undefined

  constructor(message: string, eventId?: string) {
    super(message)
    this.name = 'InvalidEventDefinitionError'
    this.eventId = eventId
  }
}

/** Raised when an operation explicitly requires a registered event that cannot be found. */
export class EventNotFoundError extends Error {
  readonly eventId: EventId

  constructor(eventId: EventId) {
    super(`Event "${eventId}" is not registered`)
    this.name = 'EventNotFoundError'
    this.eventId = eventId
  }
}

export type EventRegistry = {
  /** Registers a new event implementation; rejects duplicates and malformed definitions. */
  register: (definition: EventDefinition) => void
  /** Removes a registered event definition by ID. Returns true if an entry was removed. */
  unregister: (eventId: EventId) => boolean
  /** Retrieves a registered event definition by ID. */
  get: (eventId: EventId) => EventDefinition | undefined
  /** Checks whether an event ID is currently registered. */
  has: (eventId: EventId) => boolean
  /** Returns all registered event definitions in registration order. */
  list: () => readonly EventDefinition[]
  /** Returns all registered event IDs in registration order. */
  listIds: () => readonly EventId[]
  /** Filters registered events by category. */
  listByCategory: (category: EventCategory) => readonly EventDefinition[]
  /** Filters registered events declaring support for a given execution scope. */
  listByScope: (scope: EventExecutionScope) => readonly EventDefinition[]
  /** Removes all registered event definitions. */
  clear: () => void
  readonly size: number
}

function assertValidDefinition(definition: EventDefinition): void {
  if (!definition || typeof definition !== 'object') {
    throw new InvalidEventDefinitionError('Event definition must be an object')
  }
  if (typeof definition.id !== 'string' || !isValidEventId(definition.id)) {
    throw new InvalidEventDefinitionError(
      `Invalid event id "${String(definition.id)}"; expected lowercase kebab-case`,
      typeof definition.id === 'string' ? definition.id : undefined,
    )
  }
  const { metadata, lifecycle, defaultConfig } = definition
  if (!metadata || typeof metadata !== 'object') {
    throw new InvalidEventDefinitionError(
      `Event "${definition.id}" must provide metadata`,
      definition.id,
    )
  }
  if (typeof metadata.name !== 'string' || metadata.name.trim().length === 0) {
    throw new InvalidEventDefinitionError(
      `Event "${definition.id}" metadata.name must be a non-empty string`,
      definition.id,
    )
  }
  if (typeof metadata.version !== 'string' || metadata.version.trim().length === 0) {
    throw new InvalidEventDefinitionError(
      `Event "${definition.id}" metadata.version must be a non-empty string`,
      definition.id,
    )
  }
  if (!Array.isArray(metadata.supportedScopes) || metadata.supportedScopes.length === 0) {
    throw new InvalidEventDefinitionError(
      `Event "${definition.id}" metadata.supportedScopes must be a non-empty array`,
      definition.id,
    )
  }
  if (!lifecycle || typeof lifecycle !== 'object') {
    throw new InvalidEventDefinitionError(
      `Event "${definition.id}" must provide lifecycle hooks object`,
      definition.id,
    )
  }
  for (const hook of ['register', 'initialize', 'activate', 'deactivate', 'dispose'] as const) {
    if (lifecycle[hook] !== undefined && typeof lifecycle[hook] !== 'function') {
      throw new InvalidEventDefinitionError(
        `Event "${definition.id}" lifecycle.${hook} must be a function when provided`,
        definition.id,
      )
    }
  }
  if (defaultConfig !== undefined && defaultConfig.id !== definition.id) {
    throw new InvalidEventDefinitionError(
      `Event "${definition.id}" defaultConfig.id ("${defaultConfig.id}") does not match definition id`,
      definition.id,
    )
  }
}

/**
 * Creates an isolated Event Registry instance.
 * Multiple registries can be created for tests, previews, or scoped subsystems.
 */
export function createEventRegistry(): EventRegistry {
  const entries = new Map<EventId, EventDefinition>()

  return {
    register(definition) {
      assertValidDefinition(definition)
      if (entries.has(definition.id)) {
        throw new DuplicateEventError(definition.id)
      }
      entries.set(definition.id, definition)
      if (definition.lifecycle.register) {
        try {
          definition.lifecycle.register({
            eventId: definition.id,
            metadata: definition.metadata,
          })
        } catch (error) {
          entries.delete(definition.id)
          throw error
        }
      }
    },
    unregister(eventId) {
      return entries.delete(eventId)
    },
    get(eventId) {
      return entries.get(eventId)
    },
    has(eventId) {
      return entries.has(eventId)
    },
    list() {
      return Array.from(entries.values())
    },
    listIds() {
      return Array.from(entries.keys())
    },
    listByCategory(category) {
      return Array.from(entries.values()).filter((entry) => entry.metadata.category === category)
    },
    listByScope(scope) {
      return Array.from(entries.values()).filter((entry) =>
        entry.metadata.supportedScopes.includes(scope),
      )
    },
    clear() {
      entries.clear()
    },
    get size() {
      return entries.size
    },
  }
}
