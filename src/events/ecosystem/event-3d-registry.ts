import type { EventId } from '../engine/event.types.ts'
import { isValidEventId } from '../engine/event-registry.ts'
import {
  createEvent3DHostAdapter,
  type Event3DFrameContext,
  type Event3DHostAdapter,
  type Event3DHostContext,
  type Event3DSceneFactory,
} from '../plugins/renderer-host-adapter.ts'

/** Lazy loader returning a 3D event scene factory without bundling inactive 3D assets. */
export type Event3DSceneLoader = () => Promise<Event3DSceneFactory>

const sceneLoaders = new Map<EventId, Event3DSceneLoader>()

// Seed the built-in Christmas 3D scene via the exact same registration API used by Event Packs.
sceneLoaders.set('christmas', async () => {
  const module = await import('../../features/christmas/christmas-ride-scene.ts')
  return (ctx) =>
    module.createChristmasRideScene(
      ctx as Parameters<typeof module.createChristmasRideScene>[0],
    )
})

/**
 * Registers a lazy 3D scene loader for an event so Metro 3D and Bus 3D renderers can load
 * event experiences dynamically without importing event modules directly.
 */
export function registerEvent3DScene(eventId: EventId, loader: Event3DSceneLoader): () => void {
  if (!isValidEventId(eventId)) {
    throw new Error(`Invalid event id for 3D scene registration: "${eventId}"`)
  }
  const previous = sceneLoaders.get(eventId)
  sceneLoaders.set(eventId, loader)
  return () => {
    if (sceneLoaders.get(eventId) !== loader) return
    if (previous) sceneLoaders.set(eventId, previous)
    else sceneLoaders.delete(eventId)
  }
}

export function unregisterEvent3DScene(eventId: EventId): boolean {
  return sceneLoaders.delete(eventId)
}

export function hasEvent3DScene(eventId: EventId): boolean {
  return sceneLoaders.has(eventId)
}

export function getEvent3DSceneLoader(eventId: EventId | undefined): Event3DSceneLoader | undefined {
  if (!eventId) return undefined
  return sceneLoaders.get(eventId)
}

export function listRegisteredEvent3DScenes(): EventId[] {
  return Array.from(sceneLoaders.keys())
}

export type Event3DSceneHost = {
  sync: (
    eventId: EventId | undefined,
    createContext: () => Event3DHostContext | undefined,
  ) => boolean
  update: (frame: Event3DFrameContext) => void
  resetScene: () => void
  dispose: () => void
  readonly activeEventId: EventId | undefined
}

/**
 * Multi-event 3D host coordinator backed by the dynamic 3D scene registry.
 * Core renderers (`ride3d.ts`, `metro-ride3d.ts`) call this without importing any event modules.
 */
export function createEvent3DSceneHost(options?: {
  onLoaded?: () => void
  onError?: (error: unknown) => void
  retryCooldownMs?: number
}): Event3DSceneHost {
  let activeEventId: EventId | undefined
  let activeAdapter: Event3DHostAdapter | undefined

  const disposeActive = () => {
    activeAdapter?.dispose()
    activeAdapter = undefined
    activeEventId = undefined
  }

  return {
    sync(eventId, createContext) {
      if (!eventId || !hasEvent3DScene(eventId)) {
        if (activeAdapter) disposeActive()
        return false
      }
      if (eventId !== activeEventId || !activeAdapter) {
        disposeActive()
        const targetId = eventId
        activeEventId = targetId
        activeAdapter = createEvent3DHostAdapter({
          loadScene: async () => {
            const loader = getEvent3DSceneLoader(targetId)
            if (!loader) {
              throw new Error(`No 3D scene loader registered for event "${targetId}"`)
            }
            return loader()
          },
          retryCooldownMs: options?.retryCooldownMs,
          onLoaded: options?.onLoaded,
          onError: options?.onError,
        })
      }
      return activeAdapter.sync(true, createContext)
    },
    update(frame) {
      activeAdapter?.update(frame)
    },
    resetScene() {
      activeAdapter?.resetScene()
    },
    dispose() {
      disposeActive()
    },
    get activeEventId() {
      return activeEventId
    },
  }
}
