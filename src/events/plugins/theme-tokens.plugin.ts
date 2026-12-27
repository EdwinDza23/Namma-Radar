import type { EventPluginContext, EventPluginFactory, EventPluginInstance } from './plugin.types.ts'

export type ThemeTargetLike = {
  classList: {
    contains: (token: string) => boolean
    add: (token: string) => void
    remove: (token: string) => void
  }
  style: {
    getPropertyValue: (name: string) => string
    setProperty: (name: string, value: string) => void
    removeProperty: (name: string) => void
  }
}

export type ThemeTokensConfig = {
  className?: string
  tokens?: Readonly<Record<string, string>>
}

export type ThemeTokensController = {
  apply: () => void
  revert: () => void
  readonly isApplied: boolean
}

function defaultTarget(): ThemeTargetLike | undefined {
  if (typeof document === 'undefined') return undefined
  return document.documentElement
}

/**
 * Applies and reverts event-specific CSS class and custom properties on a target element.
 * Snapshots previous inline values and class presence so deactivation restores exact prior state.
 */
export function createThemeTokensController(
  config: ThemeTokensConfig,
  resolveTarget: () => ThemeTargetLike | undefined = defaultTarget,
): ThemeTokensController {
  let applied = false
  let activeTarget: ThemeTargetLike | undefined
  let hadClass = false
  const priorValues = new Map<string, string>()

  const apply = () => {
    if (applied) return
    const target = resolveTarget()
    if (!target) return
    activeTarget = target
    priorValues.clear()

    if (config.className) {
      hadClass = target.classList.contains(config.className)
      target.classList.add(config.className)
    }

    if (config.tokens) {
      for (const [key, value] of Object.entries(config.tokens)) {
        priorValues.set(key, target.style.getPropertyValue(key))
        target.style.setProperty(key, value)
      }
    }

    applied = true
  }

  const revert = () => {
    if (!applied || !activeTarget) return
    if (config.className && !hadClass) {
      activeTarget.classList.remove(config.className)
    }
    for (const [key, previous] of priorValues) {
      if (previous) activeTarget.style.setProperty(key, previous)
      else activeTarget.style.removeProperty(key)
    }
    priorValues.clear()
    activeTarget = undefined
    applied = false
  }

  return {
    apply,
    revert,
    get isApplied() {
      return applied
    },
  }
}

export type ThemeTokensPluginOptions = {
  getTarget?: () => ThemeTargetLike | undefined
}

function extractTokens(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') out[k] = v
  }
  return out
}

/**
 * Standardized `EventPluginFactory` for reversible event CSS classes and custom properties.
 */
export function createThemeTokensPlugin(
  options: ThemeTokensPluginOptions = {},
): EventPluginFactory {
  return {
    pluginType: 'theme-tokens',
    supportedScopes: ['global', 'ui-overlay'],
    create(context: EventPluginContext): EventPluginInstance {
      const opts = context.effect.options ?? {}
      const controller = createThemeTokensController(
        {
          className: typeof opts.className === 'string' ? opts.className : undefined,
          tokens: extractTokens(opts.tokens),
        },
        options.getTarget,
      )

      return {
        activate() {
          controller.apply()
        },
        deactivate() {
          controller.revert()
        },
        dispose() {
          controller.revert()
        },
      }
    },
  }
}
