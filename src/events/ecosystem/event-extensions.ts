import type { EventConfiguration, EventDefinition, EventId } from '../engine/event.types.ts'
import { isValidEventId } from '../engine/event-registry.ts'
import type { PluginDrivenEventOptions } from '../christmas/christmas.event.ts'

export type EventDefinitionFactory = (
  config: EventConfiguration,
  options?: PluginDrivenEventOptions,
) => EventDefinition

const definitionFactories = new Map<EventId, EventDefinitionFactory>()
const protectedEventIds = new Set<EventId>(['christmas', 'new-year'])

/**
 * Registers a custom event definition builder keyed by `eventId`.
 * Replaces hardcoded `if (id === 'christmas') ... else if (id === 'new-year')` branching
 * across catalog bootstrapping and Admin preview runtimes.
 */
export function registerEventDefinitionFactory(
  eventId: EventId,
  factory: EventDefinitionFactory,
  options?: { protected?: boolean },
): () => void {
  if (!isValidEventId(eventId)) {
    throw new Error(`Invalid event id for definition factory: "${eventId}"`)
  }
  const previous = definitionFactories.get(eventId)
  const wasProtected = protectedEventIds.has(eventId)
  definitionFactories.set(eventId, factory)
  if (options?.protected) protectedEventIds.add(eventId)
  return () => {
    if (definitionFactories.get(eventId) !== factory) return
    if (previous) definitionFactories.set(eventId, previous)
    else definitionFactories.delete(eventId)
    if (options?.protected && !wasProtected) protectedEventIds.delete(eventId)
  }
}

export function getEventDefinitionFactory(eventId: EventId): EventDefinitionFactory | undefined {
  return definitionFactories.get(eventId)
}

export function isProtectedEventId(eventId: EventId): boolean {
  return protectedEventIds.has(eventId)
}

export function listRegisteredEventExtensions(): EventId[] {
  return Array.from(definitionFactories.keys())
}
