import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { EventConfiguration, EventId } from '../engine/event.types.ts'
import { createDefaultEventStudio } from '../events-catalog.ts'
import { isSafeActionUrl } from '../ecosystem/event-pack.ts'
import {
  createAudioPlaylistController,
  type AudioPlaylistController,
} from '../plugins/audio-playlist.plugin.ts'
import type { Particle2DPreset } from '../plugins/particles-2d.plugin.ts'
import { evaluateEventSchedule, type EventOverrideMap } from '../scheduling/event-scheduler.ts'
import type { EventParticleLayer } from './event-particle-overlay.tsx'
import { resolveInitialEventOverrides, saveEventOverride } from './event-storage.ts'

export type EventStudioSound = {
  playing: boolean
  blocked: boolean
  songTitle: string
  play: () => void
  toggle: () => void
  next: () => void
}

export type ActiveMapEvent = {
  id: EventId
  particleLayers: readonly EventParticleLayer[]
  supports3DScene: boolean
}

export type ActiveEventGreeting = {
  eventId: EventId
  title: string
  subtitle?: string
  icon?: string
  badgeLabel?: string
  ctaLabel?: string
  ctaUrl?: string
  storageKey?: string
  dismissAriaLabel?: string
}

const VALID_PRESETS = new Set<Particle2DPreset>([
  'snow',
  'confetti',
  'fireworks',
  'sparkles',
  'petals',
  'lanterns',
  'rain',
])

const CSS_VAR_PATTERN = /^--[a-z0-9-]+$/i

/**
 * Extracts declarative CSS custom properties from an event's `theme` block and
 * enabled `theme-tokens` effect so new events theme the app shell with zero CSS edits.
 */
export function extractEventThemeStyle(config: EventConfiguration | undefined): CSSProperties | undefined {
  if (!config || !config.theme.enabled) return undefined
  const vars: Record<string, string> = {}
  for (const [k, v] of Object.entries(config.theme.tokens ?? {})) {
    if (CSS_VAR_PATTERN.test(k) && typeof v === 'string') vars[k] = v
  }
  const themeEffect = config.effects.find(
    (entry) => entry.enabled && entry.pluginType === 'theme-tokens',
  )
  const effectTokens = themeEffect?.options?.tokens
  if (effectTokens && typeof effectTokens === 'object' && !Array.isArray(effectTokens)) {
    for (const [k, v] of Object.entries(effectTokens as Record<string, unknown>)) {
      if (CSS_VAR_PATTERN.test(k) && typeof v === 'string') vars[k] = v
    }
  }
  // Bridge legacy gold/accent token names so generic `.event-button` / `.event-greeting` always match.
  if (!vars['--event-accent']) {
    if (vars['--festive-gold']) vars['--event-accent'] = vars['--festive-gold']
    else if (vars['--festive-berry']) vars['--event-accent'] = vars['--festive-berry']
  }
  return Object.keys(vars).length > 0 ? (vars as CSSProperties) : undefined
}

/** Returns the focus-return CSS selector for an event toggle button without hardcoding IDs. */
export function getEventButtonSelector(eventId: EventId | undefined): string {
  if (!eventId) return '.event-button'
  if (eventId === 'christmas') return '.christmas-button'
  return `.event-button-${eventId}`
}

export function extractParticleLayers(config: EventConfiguration): EventParticleLayer[] {
  const layers: EventParticleLayer[] = []
  for (const effect of config.effects) {
    if (!effect.enabled || effect.pluginType !== 'canvas-particles-2d') continue
    const rawPreset = typeof effect.options?.preset === 'string' ? effect.options.preset : 'snow'
    if (!VALID_PRESETS.has(rawPreset as Particle2DPreset)) continue
    layers.push({
      id: effect.id,
      preset: rawPreset as Particle2DPreset,
      maxParticles:
        typeof effect.options?.maxParticles === 'number' ? effect.options.maxParticles : undefined,
      reducedParticles:
        typeof effect.options?.reducedParticles === 'number'
          ? effect.options.reducedParticles
          : undefined,
      fpsLimit:
        typeof effect.options?.fpsLimit === 'number'
          ? effect.options.fpsLimit
          : config.animation.fpsLimit,
      speed: typeof effect.options?.speed === 'number' ? effect.options.speed : undefined,
      intensity:
        typeof effect.options?.intensity === 'number' ? effect.options.intensity : undefined,
      durationSec:
        typeof effect.options?.durationSec === 'number' ? effect.options.durationSec : undefined,
      order: typeof effect.options?.order === 'number' ? effect.options.order : undefined,
      seed: typeof effect.options?.seed === 'number' ? effect.options.seed : undefined,
      colors: Array.isArray(effect.options?.colors)
        ? effect.options.colors.filter((c): c is string => typeof c === 'string')
        : undefined,
    })
  }
  return layers.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
}

function extractGreeting(config: EventConfiguration): ActiveEventGreeting | undefined {
  const effect = config.effects.find(
    (entry) => entry.enabled && entry.pluginType === 'ui-greeting-banner',
  )
  if (!effect) return undefined
  const opts = effect.options ?? {}
  const rawCtaUrl =
    typeof opts.ctaUrl === 'string'
      ? opts.ctaUrl
      : typeof config.settings.ctaUrl === 'string'
        ? config.settings.ctaUrl
        : undefined
  const safeCtaUrl = rawCtaUrl && isSafeActionUrl(rawCtaUrl) ? rawCtaUrl : undefined
  const ctaLabel =
    typeof opts.ctaLabel === 'string'
      ? opts.ctaLabel
      : typeof config.settings.ctaLabel === 'string'
        ? config.settings.ctaLabel
        : undefined
  const badgeLabel =
    typeof opts.badgeLabel === 'string'
      ? opts.badgeLabel
      : typeof config.settings.badgeLabel === 'string'
        ? config.settings.badgeLabel
        : undefined
  return {
    eventId: config.id,
    title: typeof opts.title === 'string' ? opts.title : config.name,
    subtitle:
      typeof opts.subtitle === 'string'
        ? opts.subtitle
        : typeof opts.description === 'string'
          ? opts.description
          : undefined,
    icon:
      typeof opts.icon === 'string'
        ? opts.icon
        : typeof config.settings.icon === 'string'
          ? config.settings.icon
          : undefined,
    badgeLabel,
    ctaLabel: safeCtaUrl ? ctaLabel : undefined,
    ctaUrl: safeCtaUrl,
    storageKey: typeof opts.storageKey === 'string' ? opts.storageKey : undefined,
    dismissAriaLabel:
      typeof config.settings.dismissAriaLabel === 'string'
        ? config.settings.dismissAriaLabel
        : undefined,
  }
}

/**
 * React bridge connecting the Events Studio (`EventManager`, `EventScheduler`, and reusable
 * audio/particle/greeting plugins) to the Namma Radar application shell.
 */
export function useEventStudio() {
  const studioRef = useRef<ReturnType<typeof createDefaultEventStudio> | undefined>(undefined)
  studioRef.current ??= createDefaultEventStudio()
  const { catalog, manager, configsById } = studioRef.current

  const [overrides, setOverrides] = useState<EventOverrideMap>(() => resolveInitialEventOverrides())
  const scheduleResult = useMemo(
    () => evaluateEventSchedule(catalog.events, { overrides }),
    [catalog.events, overrides],
  )

  const activeEventId = scheduleResult.activeEventIds[0]
  const activeEvent = activeEventId ? configsById.get(activeEventId) : undefined
  const activeClassName = activeEvent?.theme.enabled ? activeEvent.theme.className : undefined
  const activeThemeStyle = useMemo(() => extractEventThemeStyle(activeEvent), [activeEvent])

  // Keeps the greeting mounted briefly after deactivation so exit animation completes.
  const lastGreetingRef = useRef<ActiveEventGreeting | undefined>(undefined)
  const activeGreeting = useMemo(
    () => (activeEvent ? extractGreeting(activeEvent) : undefined),
    [activeEvent],
  )
  if (activeGreeting) lastGreetingRef.current = activeGreeting

  // Synchronize EventManager lifecycle with scheduler outcome.
  useEffect(() => {
    for (const config of catalog.events) {
      if (config.id === activeEventId) {
        void manager.activate(config.id)
      } else {
        void manager.deactivate(config.id)
      }
    }
  }, [activeEventId, catalog.events, manager])

  useEffect(() => {
    return () => {
      void manager.disposeAll()
    }
  }, [manager])

  // Audio playlist bound to whichever active event configures enabled tracks.
  const audioRef = useRef<AudioPlaylistController | undefined>(undefined)
  const audioEventIdRef = useRef<EventId | undefined>(undefined)
  const audioUnsubRef = useRef<(() => void) | undefined>(undefined)
  const [soundState, setSoundState] = useState({
    playing: false,
    blocked: false,
    songTitle: '',
  })

  const teardownAudio = useCallback(() => {
    audioUnsubRef.current?.()
    audioUnsubRef.current = undefined
    audioRef.current?.dispose()
    audioRef.current = undefined
    audioEventIdRef.current = undefined
  }, [])

  const ensureAudioForEvent = useCallback(
    (config: EventConfiguration) => {
      if (audioEventIdRef.current === config.id && audioRef.current) return audioRef.current
      teardownAudio()
      if (!config.sound.enabled || config.sound.tracks.length === 0) return undefined
      const controller = createAudioPlaylistController({
        tracks: config.sound.tracks,
        volume: config.sound.volume,
        muted: config.sound.defaultMuted,
        fadeInMs: config.sound.fadeInMs,
        loop: config.sound.loop,
      })
      audioRef.current = controller
      audioEventIdRef.current = config.id
      audioUnsubRef.current = controller.subscribe((next) => {
        setSoundState({
          playing: next.playing,
          blocked: next.blocked,
          songTitle: next.track?.title ?? '',
        })
      })
      setSoundState({
        playing: false,
        blocked: false,
        songTitle: config.sound.tracks[0]?.title ?? '',
      })
      return controller
    },
    [teardownAudio],
  )

  useEffect(() => {
    if (!activeEvent || !activeEvent.sound.enabled || activeEvent.sound.tracks.length === 0) {
      teardownAudio()
      setSoundState({ playing: false, blocked: false, songTitle: '' })
      return
    }
    ensureAudioForEvent(activeEvent)
  }, [activeEvent, ensureAudioForEvent, teardownAudio])

  useEffect(() => teardownAudio, [teardownAudio])

  const toggleEvent = useCallback(
    (eventId: EventId) => {
      const targetConfig = configsById.get(eventId)
      if (!targetConfig) return
      const turningOn = activeEventId !== eventId

      setOverrides((prev) => {
        const next: Record<EventId, 'on' | 'off' | undefined> = { ...prev }
        if (turningOn) {
          // Enforce exclusiveGroup switching immediately in persisted overrides.
          if (targetConfig.exclusiveGroup) {
            for (const sibling of catalog.events) {
              if (
                sibling.id !== eventId &&
                sibling.exclusiveGroup === targetConfig.exclusiveGroup &&
                next[sibling.id] === 'on'
              ) {
                next[sibling.id] = 'off'
                saveEventOverride(sibling.id, 'off')
              }
            }
          }
          next[eventId] = 'on'
          saveEventOverride(eventId, 'on')
        } else {
          next[eventId] = 'off'
          saveEventOverride(eventId, 'off')
        }
        return next
      })

      // Start playback synchronously inside the click gesture to satisfy browser autoplay rules.
      if (turningOn && targetConfig.sound.enabled && targetConfig.sound.tracks.length > 0) {
        ensureAudioForEvent(targetConfig)?.play()
      } else {
        audioRef.current?.stop()
      }
    },
    [activeEventId, catalog.events, configsById, ensureAudioForEvent],
  )

  const sound: EventStudioSound = useMemo(
    () => ({
      ...soundState,
      play: () => audioRef.current?.play(),
      toggle: () => audioRef.current?.toggle(),
      next: () => audioRef.current?.next(),
    }),
    [soundState],
  )

  const activeMapEvent: ActiveMapEvent | undefined = useMemo(() => {
    if (!activeEvent) return undefined
    return {
      id: activeEvent.id,
      particleLayers: extractParticleLayers(activeEvent),
      supports3DScene: activeEvent.settings.supports3DScene === true,
    }
  }, [activeEvent])

  return {
    events: catalog.events,
    activeEvent,
    activeEventId,
    activeClassName,
    activeThemeStyle,
    activeMapEvent,
    activeGreeting,
    lastGreeting: lastGreetingRef.current,
    christmasMode: activeEventId === 'christmas',
    schedule: scheduleResult,
    toggleEvent,
    sound,
  }
}
