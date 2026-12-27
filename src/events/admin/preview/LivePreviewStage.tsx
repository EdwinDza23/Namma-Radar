import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Play,
  Pause,
  RotateCcw,
  SkipForward,
  Volume2,
  VolumeX,
  X,
  Layers,
  ShieldAlert,
  Radio,
} from 'lucide-react'
import { EventIcon } from '../../shared/event-icon.tsx'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import type { EventConfiguration, EventRuntimeSnapshot } from '../../engine/event.types.ts'
import {
  createAudioPlaylistController,
  type AudioPlaylistController,
  type AudioPlaylistState,
} from '../../plugins/audio-playlist.plugin.ts'
import {
  createGreetingBannerController,
  type GreetingBannerController,
  type GreetingBannerState,
} from '../../plugins/greeting-banner.plugin.ts'
import { createThemeTokensController } from '../../plugins/theme-tokens.plugin.ts'
import { EventParticleOverlay } from '../../shared/event-particle-overlay.tsx'
import { extractParticleLayers } from '../../shared/use-event-studio.ts'
import type { EventScheduleResult } from '../../scheduling/event-scheduler.ts'
import { formatInTimezone } from '../configuration/timezone-options.ts'

export type LivePreviewStageProps = {
  events: readonly EventConfiguration[]
  schedule: EventScheduleResult | undefined
  snapshots: readonly EventRuntimeSnapshot[]
  simulatedNowMs: number
  timezone: string
  theme: 'light' | 'dark'
  reducedMotion: boolean
  onToggleTheme: () => void
  onToggleReducedMotion: () => void
}

function extractGreetingPreview(config: EventConfiguration) {
  const effect = config.effects.find(
    (entry) => entry.enabled && entry.pluginType === 'ui-greeting-banner',
  )
  if (!effect) return undefined
  const opts = effect.options ?? {}
  return {
    title: typeof opts.title === 'string' ? opts.title : config.name,
    subtitle:
      typeof opts.subtitle === 'string'
        ? opts.subtitle
        : typeof opts.description === 'string'
          ? opts.description
          : undefined,
    icon: typeof opts.icon === 'string' ? opts.icon : undefined,
  }
}

function extractThemeEffect(config: EventConfiguration) {
  const effect = config.effects.find((entry) => entry.enabled && entry.pluginType === 'theme-tokens')
  if (!effect && !config.theme.enabled) return undefined
  const opts = effect?.options ?? {}
  const tokens: Record<string, string> = {
    ...(config.theme.tokens ?? {}),
  }
  if (opts.tokens && typeof opts.tokens === 'object' && !Array.isArray(opts.tokens)) {
    for (const [k, v] of Object.entries(opts.tokens as Record<string, unknown>)) {
      if (typeof v === 'string') tokens[k] = v
    }
  }
  return {
    className:
      typeof opts.className === 'string' ? opts.className : config.theme.className,
    tokens,
  }
}

/**
 * Isolated visual preview stage. Uses the real Canvas 2D particle engine, greeting banner
 * controller, theme tokens controller (scoped strictly to the preview container DOM node),
 * and audio playlist controller — never mutating the host document or localStorage.
 */
export function LivePreviewStage({
  events,
  schedule,
  snapshots,
  simulatedNowMs,
  timezone,
  theme,
  reducedMotion,
  onToggleTheme,
  onToggleReducedMotion,
}: LivePreviewStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null)
  const activeEventId = schedule?.activeEventIds[0]
  const activeEvent = useMemo(
    () => events.find((e) => e.id === activeEventId),
    [events, activeEventId],
  )
  const particleLayers = useMemo(
    () => (activeEvent ? extractParticleLayers(activeEvent) : []),
    [activeEvent],
  )
  const greetingMeta = useMemo(
    () => (activeEvent ? extractGreetingPreview(activeEvent) : undefined),
    [activeEvent],
  )
  const themeMeta = useMemo(
    () => (activeEvent ? extractThemeEffect(activeEvent) : undefined),
    [activeEvent],
  )

  // Scoped Theme Tokens controller targeting ONLY `stageRef.current`.
  useEffect(() => {
    if (!themeMeta) return
    const controller = createThemeTokensController(
      {
        className: themeMeta.className,
        tokens: themeMeta.tokens,
      },
      () => stageRef.current ?? undefined,
    )
    controller.apply()
    return () => {
      controller.revert()
    }
  }, [themeMeta])

  // Isolated in-memory greeting banner controller (no storageKey so localStorage is never touched).
  const greetingControllerRef = useRef<GreetingBannerController | undefined>(undefined)
  const [greetingState, setGreetingState] = useState<GreetingBannerState | undefined>(undefined)
  useEffect(() => {
    if (!greetingMeta) {
      greetingControllerRef.current?.dispose()
      greetingControllerRef.current = undefined
      setGreetingState(undefined)
      return
    }
    const controller = createGreetingBannerController(
      {
        title: greetingMeta.title,
        description: greetingMeta.subtitle,
        icon: greetingMeta.icon,
        resetOnDeactivate: true,
      },
      undefined,
    )
    greetingControllerRef.current = controller
    const unsub = controller.subscribe(setGreetingState)
    controller.show()
    return () => {
      unsub()
      controller.dispose()
      greetingControllerRef.current = undefined
    }
  }, [greetingMeta?.title, greetingMeta?.subtitle, greetingMeta?.icon])

  // Isolated audio playlist controller for preview playback.
  const audioRef = useRef<AudioPlaylistController | undefined>(undefined)
  const [audioState, setAudioState] = useState<AudioPlaylistState | undefined>(undefined)
  useEffect(() => {
    if (!activeEvent || !activeEvent.sound.enabled || activeEvent.sound.tracks.length === 0) {
      audioRef.current?.dispose()
      audioRef.current = undefined
      setAudioState(undefined)
      return
    }
    const controller = createAudioPlaylistController({
      tracks: activeEvent.sound.tracks,
      volume: activeEvent.sound.volume,
      muted: activeEvent.sound.defaultMuted,
      fadeInMs: activeEvent.sound.fadeInMs,
      loop: activeEvent.sound.loop,
    })
    audioRef.current = controller
    setAudioState(controller.getState())
    const unsub = controller.subscribe(setAudioState)
    return () => {
      unsub()
      controller.dispose()
      audioRef.current = undefined
    }
  }, [
    activeEvent?.id,
    activeEvent?.sound.enabled,
    activeEvent?.sound.volume,
    activeEvent?.sound.defaultMuted,
    activeEvent?.sound.fadeInMs,
    activeEvent?.sound.loop,
    activeEvent?.sound.tracks,
  ])

  const suppressedEvaluations = useMemo(
    () => schedule?.evaluations.filter((e) => Boolean(e.suppressedBy)) ?? [],
    [schedule],
  )

  const accentColor =
    themeMeta?.tokens['--event-accent'] ??
    themeMeta?.tokens['--festive-berry'] ??
    themeMeta?.tokens['--festive-gold'] ??
    '#168567'

  const snapshotById = useMemo(
    () => new Map(snapshots.map((s) => [s.id, s])),
    [snapshots],
  )

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={activeEvent ? 'default' : 'secondary'}>
            {activeEvent ? `Active: ${activeEvent.name}` : 'No Event Active'}
          </Badge>
          <span className="text-xs text-muted-foreground">
            Simulated: {formatInTimezone(simulatedNowMs, timezone)}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" size="xs" variant="outline" onClick={onToggleTheme}>
            Preview: {theme === 'dark' ? 'Dark' : 'Light'}
          </Button>
          <Button type="button" size="xs" variant="outline" onClick={onToggleReducedMotion}>
            Motion: {reducedMotion ? 'Reduced' : 'Full'}
          </Button>
        </div>
      </div>

      {/* Isolated Preview Canvas Viewport */}
      <div
        ref={stageRef}
        data-preview-stage="true"
        data-preview-active-event={activeEvent?.id ?? 'none'}
        className={`relative h-[340px] w-full overflow-hidden rounded-xl border transition-colors ${
          theme === 'dark'
            ? 'border-emerald-950/60 bg-gradient-to-b from-[#0b1622] via-[#102030] to-[#0c1a18] text-slate-100'
            : 'border-border bg-gradient-to-b from-[#dfeae6] via-[#eef3ef] to-[#e4ece7] text-[#17231f]'
        }`}
      >
        {/* Subtle Bengaluru map-grid backdrop */}
        <div
          aria-hidden="true"
          className="absolute inset-0 opacity-20"
          style={{
            backgroundImage:
              theme === 'dark'
                ? 'radial-gradient(circle at 1px 1px, rgba(159,227,198,0.45) 1px, transparent 0)'
                : 'radial-gradient(circle at 1px 1px, rgba(22,133,103,0.35) 1px, transparent 0)',
            backgroundSize: '28px 28px',
          }}
        />

        {/* Stylized Metro corridor lines */}
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full opacity-45"
          viewBox="0 0 800 340"
          preserveAspectRatio="none"
        >
          <path d="M 40 210 Q 260 150 420 175 T 760 120" fill="none" stroke="#7c3aed" strokeWidth="4" />
          <path d="M 380 20 Q 400 170 430 320" fill="none" stroke="#16a34a" strokeWidth="4" />
          <path d="M 440 210 Q 590 250 740 280" fill="none" stroke="#eab308" strokeWidth="4" />
        </svg>

        {/* Live Canvas 2D Particles powered by real EventParticleOverlay */}
        {activeEvent && particleLayers.length > 0 && (
          <EventParticleOverlay
            eventId={activeEvent.id}
            layers={particleLayers}
            mapTheme={theme}
            reducedMotion={reducedMotion}
          />
        )}

        {/* Simulated Explorer Sidebar Header + Greeting Strip */}
        <div
          className={`relative z-10 m-4 flex w-[min(320px,calc(100%-2rem))] flex-col overflow-hidden rounded-xl border shadow-lg backdrop-blur-md ${
            theme === 'dark'
              ? 'border-white/10 bg-[#101c18]/90 text-slate-100'
              : 'border-black/10 bg-white/95 text-[#17231f]'
          }`}
        >
          <div
            className="flex items-center justify-between border-b px-3.5 py-2.5"
            style={{
              borderBottomColor: activeEvent ? `${accentColor}55` : undefined,
              boxShadow: activeEvent ? `inset 0 -2px 0 ${accentColor}` : undefined,
            }}
          >
            <div className="flex items-center gap-2">
              <span
                className="grid size-7 place-items-center rounded-lg text-white"
                style={{ backgroundColor: accentColor }}
              >
                <Radio size={15} />
              </span>
              <span className="font-bold tracking-tight text-sm">Namma Radar</span>
            </div>
            <Badge variant="outline" className="text-[10px] px-1.5 py-0">
              {themeMeta?.className ?? 'default'}
            </Badge>
          </div>

          {greetingState?.visible && (
            <div
              className="flex items-start gap-2.5 px-3.5 py-2.5 border-b text-xs"
              style={{
                backgroundColor:
                  theme === 'dark' ? `${accentColor}28` : `${accentColor}14`,
                borderBottomColor: `${accentColor}35`,
              }}
            >
              <span className="mt-0.5 shrink-0" style={{ color: accentColor }}>
                <EventIcon eventId={activeEvent?.id} icon={greetingState.icon} size={15} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-semibold leading-snug">{greetingState.title}</p>
                {greetingState.description && (
                  <p className="mt-0.5 opacity-80 leading-snug">{greetingState.description}</p>
                )}
              </div>
              <button
                type="button"
                className="rounded p-0.5 opacity-70 hover:opacity-100"
                aria-label="Dismiss preview greeting"
                onClick={() => greetingControllerRef.current?.dismiss()}
              >
                <X size={13} />
              </button>
            </div>
          )}

          {greetingMeta && greetingState && !greetingState.visible && (
            <div className="flex items-center justify-between px-3.5 py-2 border-b text-[11px] opacity-80">
              <span>Greeting dismissed in preview</span>
              <button
                type="button"
                className="inline-flex items-center gap-1 underline"
                onClick={() => greetingControllerRef.current?.resetDismissal()}
              >
                <RotateCcw size={11} /> Restore
              </button>
            </div>
          )}

          <div className="px-3.5 py-2.5 text-[11px] space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="opacity-75">2D Particle Layers</span>
              <span className="font-medium">
                {particleLayers.length > 0
                  ? particleLayers.map((l) => l.preset).join(', ')
                  : 'None'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="opacity-75">3D Scene Plugins</span>
              <span className="font-medium">
                {activeEvent?.settings.supports3DScene ? 'Enabled (Ride 3D)' : 'Not configured'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="opacity-75">Manager State</span>
              <span className="font-mono text-[10px]">
                {activeEvent ? (snapshotById.get(activeEvent.id)?.state ?? 'registered') : 'idle'}
              </span>
            </div>
          </div>
        </div>

        {/* Floating Audio Preview Controller */}
        {audioState && activeEvent && (
          <div
            className={`absolute bottom-3 left-4 z-10 flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs shadow backdrop-blur-md ${
              theme === 'dark'
                ? 'border-white/15 bg-[#0f172a]/85 text-slate-100'
                : 'border-black/10 bg-white/95 text-[#17231f]'
            }`}
          >
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={audioState.playing ? 'Pause preview audio' : 'Play preview audio'}
              onClick={() => (audioState.playing ? audioRef.current?.pause() : audioRef.current?.play())}
            >
              {audioState.playing ? <Pause size={13} /> : <Play size={13} />}
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label="Next preview track"
              onClick={() => audioRef.current?.next()}
            >
              <SkipForward size={13} />
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={audioState.muted ? 'Unmute preview audio' : 'Mute preview audio'}
              onClick={() => audioRef.current?.setMuted(!audioState.muted)}
            >
              {audioState.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
            </Button>
            <span className="max-w-[150px] truncate">
              {audioState.track?.title ?? 'No track'}
            </span>
          </div>
        )}

        {/* Active theme token swatches */}
        {themeMeta && Object.keys(themeMeta.tokens).length > 0 && (
          <div
            className={`absolute bottom-3 right-4 z-10 flex flex-wrap items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[10px] backdrop-blur-md ${
              theme === 'dark'
                ? 'border-white/15 bg-[#0f172a]/80 text-slate-200'
                : 'border-black/10 bg-white/90 text-[#17231f]'
            }`}
          >
            <Layers size={11} />
            {Object.entries(themeMeta.tokens)
              .slice(0, 4)
              .map(([name, val]) => (
                <span key={name} className="inline-flex items-center gap-1 font-mono">
                  <span
                    className="inline-block size-2.5 rounded-full border border-black/20"
                    style={{ backgroundColor: val }}
                  />
                  {name.replace('--', '')}
                </span>
              ))}
          </div>
        )}
      </div>

      {/* Exclusive-group conflict alert */}
      {suppressedEvaluations.length > 0 && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-300">
            <ShieldAlert size={14} />
            Exclusive-group suppression active at this simulated instant
          </div>
          <ul className="mt-1.5 space-y-1 text-amber-900/90 dark:text-amber-200/90">
            {suppressedEvaluations.map((item) => (
              <li key={item.eventId}>
                <strong>{item.eventId}</strong> (priority {item.priority}) suppressed by{' '}
                <strong>{item.suppressedBy}</strong> in group{' '}
                <code>{item.exclusiveGroup}</code>.
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Scheduler evaluation table */}
      {schedule && (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-left text-xs">
            <thead className="border-b bg-muted/50 text-[11px] text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Event</th>
                <th className="px-3 py-2 font-medium">Window</th>
                <th className="px-3 py-2 font-medium">Priority</th>
                <th className="px-3 py-2 font-medium">Group</th>
                <th className="px-3 py-2 font-medium">Preview Result</th>
                <th className="px-3 py-2 font-medium">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {schedule.evaluations.map((item) => (
                <tr key={item.eventId}>
                  <td className="px-3 py-2 font-medium">{item.eventId}</td>
                  <td className="px-3 py-2">
                    <Badge variant={item.inWindow ? 'default' : 'outline'}>
                      {item.inWindow ? 'In window' : 'Outside'}
                    </Badge>
                  </td>
                  <td className="px-3 py-2 font-mono">{item.priority}</td>
                  <td className="px-3 py-2 font-mono text-[11px]">
                    {item.exclusiveGroup ?? '—'}
                  </td>
                  <td className="px-3 py-2">
                    <Badge
                      variant={
                        item.active
                          ? 'default'
                          : item.suppressedBy
                            ? 'destructive'
                            : 'secondary'
                      }
                    >
                      {item.active ? 'Active' : item.suppressedBy ? 'Suppressed' : 'Idle'}
                    </Badge>
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{item.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
