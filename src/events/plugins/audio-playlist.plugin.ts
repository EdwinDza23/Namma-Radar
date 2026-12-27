import type { EventSoundTrackConfig } from '../engine/event.types.ts'
import type { EventPluginContext, EventPluginFactory, EventPluginInstance } from './plugin.types.ts'

export type AudioElementLike = {
  src: string
  volume: number
  muted: boolean
  play: () => Promise<void>
  pause: () => void
  removeAttribute: (name: string) => void
  load: () => void
  addEventListener: (event: string, listener: () => void) => void
  removeEventListener: (event: string, listener: () => void) => void
}

export type AudioPlaylistState = {
  playing: boolean
  muted: boolean
  blocked: boolean
  volume: number
  trackIndex: number
  track: EventSoundTrackConfig | undefined
}

export type AudioPlaylistOptions = {
  tracks: readonly EventSoundTrackConfig[]
  volume?: number
  muted?: boolean
  fadeInMs?: number
  loop?: boolean
  createAudio?: () => AudioElementLike
  onStateChange?: (state: AudioPlaylistState) => void
}

export type AudioPlaylistController = {
  play: (index?: number) => void
  pause: () => void
  stop: () => void
  toggle: () => void
  next: () => void
  setMuted: (muted: boolean) => void
  setVolume: (volume: number) => void
  getState: () => AudioPlaylistState
  subscribe: (listener: (state: AudioPlaylistState) => void) => () => void
  dispose: () => void
}

const DEFAULT_VOLUME = 0.5
const DEFAULT_FADE_IN_MS = 1_200
const FADE_TICK_MS = 50

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_VOLUME
  return Math.max(0, Math.min(1, value))
}

function defaultCreateAudio(): AudioElementLike | undefined {
  if (typeof Audio === 'undefined') return undefined
  return new Audio()
}

function getTimerApi() {
  const host = globalThis as typeof globalThis & {
    setInterval: (cb: () => void, ms: number) => ReturnType<typeof setInterval>
    clearInterval: (id: ReturnType<typeof setInterval>) => void
  }
  return host
}

function getNowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

/**
 * Reusable, framework-agnostic audio playlist controller.
 *
 * Reliability guarantees:
 * - Downloads/plays nothing until explicitly triggered by `play()`/`toggle()`.
 * - Tracks and explicitly removes `ended`, `error`, and `visibilitychange` listeners on teardown.
 * - Clears and resets the fade-in interval on stop, pause, error, and dispose.
 */
export function createAudioPlaylistController(
  options: AudioPlaylistOptions,
): AudioPlaylistController {
  const tracks = options.tracks
  const fadeInMs = Math.max(0, options.fadeInMs ?? DEFAULT_FADE_IN_MS)
  const loop = options.loop ?? true
  const createAudio = options.createAudio ?? defaultCreateAudio
  const listeners = new Set<(state: AudioPlaylistState) => void>()
  if (options.onStateChange) listeners.add(options.onStateChange)

  let volume = clampVolume(options.volume ?? DEFAULT_VOLUME)
  let muted = Boolean(options.muted)
  let playing = false
  let blocked = false
  let trackIndex = 0
  let disposed = false
  let audio: AudioElementLike | undefined
  let onEnded: (() => void) | undefined
  let onError: (() => void) | undefined
  let fadeTimer: ReturnType<typeof setInterval> | undefined
  let pausedByVisibility = false

  const snapshot = (): AudioPlaylistState => ({
    playing,
    muted,
    blocked,
    volume,
    trackIndex,
    track: tracks[trackIndex],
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

  const clearFade = () => {
    if (fadeTimer === undefined) return
    getTimerApi().clearInterval(fadeTimer)
    fadeTimer = undefined
  }

  const detachAudio = () => {
    clearFade()
    if (!audio) return
    const current = audio
    audio = undefined
    if (onEnded) {
      current.removeEventListener('ended', onEnded)
      onEnded = undefined
    }
    if (onError) {
      current.removeEventListener('error', onError)
      onError = undefined
    }
    current.pause()
    current.removeAttribute('src')
    current.load()
  }

  const stop = () => {
    pausedByVisibility = false
    detachAudio()
    playing = false
    emit()
  }

  const handleFailure = (target: AudioElementLike, error: unknown) => {
    if (audio !== target || (error as { name?: string } | undefined)?.name === 'AbortError') return
    detachAudio()
    playing = false
    blocked = true
    emit()
  }

  const startFadeIn = (target: AudioElementLike) => {
    clearFade()
    if (fadeInMs <= 0) {
      target.volume = muted ? 0 : volume
      return
    }
    target.volume = 0
    const startedAt = getNowMs()
    fadeTimer = getTimerApi().setInterval(() => {
      if (audio !== target || disposed) {
        clearFade()
        return
      }
      const progress = Math.min(1, (getNowMs() - startedAt) / fadeInMs)
      target.volume = muted ? 0 : volume * progress
      if (progress >= 1) clearFade()
    }, FADE_TICK_MS)
  }

  const playTrack = (requestedIndex?: number) => {
    if (disposed || tracks.length === 0) return
    const nextIndex =
      requestedIndex !== undefined
        ? ((requestedIndex % tracks.length) + tracks.length) % tracks.length
        : trackIndex
    trackIndex = nextIndex
    blocked = false
    pausedByVisibility = false

    let target = audio
    let createdNew = false
    if (!target) {
      const created = createAudio()
      if (!created) {
        blocked = true
        emit()
        return
      }
      target = created
      audio = created
      createdNew = true
      onEnded = () => {
        if (audio !== created || disposed) return
        if (!loop && trackIndex + 1 >= tracks.length) {
          stop()
          return
        }
        playTrack((trackIndex + 1) % tracks.length)
      }
      onError = () => handleFailure(created, undefined)
      created.addEventListener('ended', onEnded)
      created.addEventListener('error', onError)
      created.muted = muted
      startFadeIn(created)
    }

    target.src = tracks[nextIndex]!.src
    target.muted = muted
    if (!createdNew && fadeTimer === undefined) {
      target.volume = muted ? 0 : volume
    }
    playing = true
    emit()
    target.play().catch((error: unknown) => handleFailure(target!, error))
  }

  const onVisibilityChange = () => {
    if (typeof document === 'undefined' || !audio || disposed) return
    if (document.hidden) {
      if (playing) {
        pausedByVisibility = true
        audio.pause()
      }
    } else if (pausedByVisibility) {
      pausedByVisibility = false
      const current = audio
      current.play().catch((error: unknown) => handleFailure(current, error))
    }
  }

  const hasDocument =
    typeof document !== 'undefined' && typeof document.addEventListener === 'function'
  if (hasDocument) {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }

  return {
    play: playTrack,
    pause() {
      if (!audio) return
      clearFade()
      audio.pause()
      playing = false
      emit()
    },
    stop,
    toggle() {
      if (disposed) return
      blocked = false
      if (audio) stop()
      else playTrack(trackIndex)
    },
    next() {
      if (tracks.length === 0) return
      playTrack((trackIndex + 1) % tracks.length)
    },
    setMuted(nextMuted) {
      muted = Boolean(nextMuted)
      if (audio) {
        audio.muted = muted
        if (muted) clearFade()
        else audio.volume = volume
      }
      emit()
    },
    setVolume(nextVolume) {
      volume = clampVolume(nextVolume)
      if (audio && !muted && fadeTimer === undefined) {
        audio.volume = volume
      }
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
      if (hasDocument) {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
      detachAudio()
      playing = false
      blocked = false
      listeners.clear()
    },
  }
}

export type AudioPlaylistPluginOptions = {
  createAudio?: () => AudioElementLike
}

function parseTracks(raw: unknown): EventSoundTrackConfig[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (item): item is EventSoundTrackConfig =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as EventSoundTrackConfig).id === 'string' &&
      typeof (item as EventSoundTrackConfig).title === 'string' &&
      typeof (item as EventSoundTrackConfig).src === 'string',
  )
}

/**
 * Standardized `EventPluginFactory` for reusable event audio playlists.
 */
export function createAudioPlaylistPlugin(
  pluginOptions: AudioPlaylistPluginOptions = {},
): EventPluginFactory {
  return {
    pluginType: 'audio-playlist',
    supportedScopes: ['audio', 'global'],
    create(context: EventPluginContext): EventPluginInstance {
      const opts = context.effect.options ?? {}
      const controller = createAudioPlaylistController({
        tracks: parseTracks(opts.tracks),
        volume: typeof opts.volume === 'number' ? opts.volume : DEFAULT_VOLUME,
        muted: typeof opts.defaultMuted === 'boolean' ? opts.defaultMuted : true,
        fadeInMs: typeof opts.fadeInMs === 'number' ? opts.fadeInMs : DEFAULT_FADE_IN_MS,
        loop: typeof opts.loop === 'boolean' ? opts.loop : true,
        createAudio: pluginOptions.createAudio,
      })

      const onAbort = () => controller.stop()
      context.signal.addEventListener('abort', onAbort, { once: true })

      return {
        activate() {
          if (opts.autoPlay === true) controller.play()
        },
        deactivate() {
          controller.stop()
        },
        dispose() {
          context.signal.removeEventListener('abort', onAbort)
          controller.dispose()
        },
      }
    },
  }
}
