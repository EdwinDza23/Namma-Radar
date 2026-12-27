import type { EventPluginContext, EventPluginFactory, EventPluginInstance } from './plugin.types.ts'

export type GreetingBannerStorage = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

export type GreetingBannerConfig = {
  title: string
  description?: string
  icon?: string
  storageKey?: string
  resetOnDeactivate?: boolean
}

export type GreetingBannerState = {
  visible: boolean
  dismissed: boolean
  title: string
  description: string | undefined
  icon: string | undefined
}

export type GreetingBannerController = {
  show: () => void
  hide: () => void
  dismiss: () => void
  resetDismissal: () => void
  getState: () => GreetingBannerState
  subscribe: (listener: (state: GreetingBannerState) => void) => () => void
  dispose: () => void
}

function defaultStorage(): GreetingBannerStorage | undefined {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : undefined
  } catch {
    return undefined
  }
}

function safeReadDismissed(storage: GreetingBannerStorage | undefined, key: string | undefined) {
  if (!storage || !key) return false
  try {
    return storage.getItem(key) === 'dismissed'
  } catch {
    return false
  }
}

function safeWriteDismissed(
  storage: GreetingBannerStorage | undefined,
  key: string | undefined,
  dismissed: boolean,
) {
  if (!storage || !key) return
  try {
    if (dismissed) storage.setItem(key, 'dismissed')
    else storage.removeItem(key)
  } catch {
    // Banner still works in memory if storage is blocked or unavailable.
  }
}

/**
 * Reusable controller managing greeting banner visibility and dismissal persistence.
 */
export function createGreetingBannerController(
  config: GreetingBannerConfig,
  storage: GreetingBannerStorage | undefined = defaultStorage(),
): GreetingBannerController {
  const listeners = new Set<(state: GreetingBannerState) => void>()
  let active = false
  let dismissed = safeReadDismissed(storage, config.storageKey)
  let disposed = false

  const snapshot = (): GreetingBannerState => ({
    visible: active && !dismissed && !disposed,
    dismissed,
    title: config.title,
    description: config.description,
    icon: config.icon,
  })

  const emit = () => {
    const state = snapshot()
    for (const listener of listeners) {
      try {
        listener(state)
      } catch {
        // Isolate observer failures.
      }
    }
  }

  return {
    show() {
      if (disposed) return
      active = true
      emit()
    },
    hide() {
      if (disposed) return
      active = false
      if (config.resetOnDeactivate ?? true) {
        dismissed = false
        safeWriteDismissed(storage, config.storageKey, false)
      }
      emit()
    },
    dismiss() {
      if (disposed) return
      dismissed = true
      safeWriteDismissed(storage, config.storageKey, true)
      emit()
    },
    resetDismissal() {
      if (disposed) return
      dismissed = false
      safeWriteDismissed(storage, config.storageKey, false)
      emit()
    },
    getState: snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      active = false
      listeners.clear()
    },
  }
}

export type GreetingBannerPluginOptions = {
  storage?: GreetingBannerStorage
  onControllerReady?: (controller: GreetingBannerController, eventId: string) => void
}

/**
 * Standardized `EventPluginFactory` for configurable seasonal greeting banners.
 */
export function createGreetingBannerPlugin(
  pluginOptions: GreetingBannerPluginOptions = {},
): EventPluginFactory {
  return {
    pluginType: 'ui-greeting-banner',
    supportedScopes: ['ui-overlay'],
    create(context: EventPluginContext): EventPluginInstance {
      const opts = context.effect.options ?? {}
      const controller = createGreetingBannerController(
        {
          title: typeof opts.title === 'string' ? opts.title : context.effect.id,
          description:
            typeof opts.subtitle === 'string'
              ? opts.subtitle
              : typeof opts.description === 'string'
                ? opts.description
                : undefined,
          icon: typeof opts.icon === 'string' ? opts.icon : undefined,
          storageKey: typeof opts.storageKey === 'string' ? opts.storageKey : undefined,
          resetOnDeactivate:
            typeof opts.resetOnDeactivate === 'boolean' ? opts.resetOnDeactivate : true,
        },
        pluginOptions.storage,
      )
      pluginOptions.onControllerReady?.(controller, context.eventId)

      return {
        activate() {
          controller.show()
        },
        deactivate() {
          controller.hide()
        },
        dispose() {
          controller.dispose()
        },
      }
    },
  }
}
