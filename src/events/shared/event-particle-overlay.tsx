import { useEffect, useRef, useState } from 'react'
import {
  createCanvas2DParticleEngine,
  type Particle2DPreset,
} from '../plugins/particles-2d.plugin.ts'
import { detectReducedMotion } from './event-utils.ts'

export type EventParticleLayer = {
  id?: string
  preset: Particle2DPreset
  maxParticles?: number
  reducedParticles?: number
  fpsLimit?: number
  speed?: number
  intensity?: number
  durationSec?: number
  order?: number
  colors?: readonly string[]
  seed?: number
}

export type EventParticleOverlayProps = {
  /** Active event ID (used for CSS/data-attribute compatibility). */
  eventId: string
  /** One or more Canvas 2D particle presets stacked inside the shared overlay canvas layer. */
  layers: readonly EventParticleLayer[]
  /** Current map color theme for particle contrast adjustment. */
  mapTheme: 'light' | 'dark'
  /** Optional override for reduced-motion detection. */
  reducedMotion?: boolean
}

function useReducedMotionPreference(override?: boolean): boolean {
  const [systemReduced, setSystemReduced] = useState<boolean>(() => detectReducedMotion())

  useEffect(() => {
    if (override !== undefined || typeof window === 'undefined' || !window.matchMedia) return
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = (event: MediaQueryListEvent) => setSystemReduced(event.matches)
    setSystemReduced(query.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [override])

  return override ?? systemReduced
}

function ParticleCanvasLayer({
  layer,
  mapTheme,
  reducedMotion,
}: {
  layer: EventParticleLayer
  mapTheme: 'light' | 'dark'
  reducedMotion: boolean
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const engineRef = useRef<ReturnType<typeof createCanvas2DParticleEngine> | undefined>(undefined)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const engine = createCanvas2DParticleEngine(canvas, {
      preset: layer.preset,
      theme: mapTheme,
      maxParticles: layer.maxParticles,
      reducedParticles: layer.reducedParticles,
      reducedMotion,
      fpsLimit: layer.fpsLimit,
      speed: layer.speed,
      intensity: layer.intensity,
      durationSec: layer.durationSec,
      colors: layer.colors,
      seed: layer.seed,
    })
    engineRef.current = engine
    engine.start()
    return () => {
      engine.dispose()
      engineRef.current = undefined
    }
  }, [
    layer.preset,
    layer.maxParticles,
    layer.reducedParticles,
    layer.fpsLimit,
    layer.speed,
    layer.intensity,
    layer.durationSec,
    layer.seed,
    layer.colors,
  ])

  useEffect(() => {
    engineRef.current?.updateConfig({ theme: mapTheme, reducedMotion })
  }, [mapTheme, reducedMotion])

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: layer.order ?? 0,
      }}
    />
  )
}

/**
 * Lightweight, zero-dependency Canvas 2D particle overlay shared by Christmas, New Year,
 * and future events. Replaces `@tsparticles/slim` on the map surface while keeping
 * `.christmas-snow-overlay` and `data-christmas-snow="2d"` compatible with existing E2E checks.
 */
export function EventParticleOverlay({
  eventId,
  layers,
  mapTheme,
  reducedMotion: reducedMotionOverride,
}: EventParticleOverlayProps) {
  const reducedMotion = useReducedMotionPreference(reducedMotionOverride)
  const isChristmas = eventId === 'christmas'

  const orderedLayers = [...layers].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))

  return (
    <div
      className={
        isChristmas ? 'christmas-snow-overlay event-particle-overlay' : 'event-particle-overlay'
      }
      aria-hidden="true"
      data-event-particles={eventId}
      {...(isChristmas ? { 'data-christmas-snow': '2d' } : {})}
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        zIndex: 2,
        overflow: 'hidden',
      }}
    >
      {orderedLayers.map((layer, index) => (
        <ParticleCanvasLayer
          key={`${eventId}-${layer.id ?? layer.preset}-${index}`}
          layer={layer}
          mapTheme={mapTheme}
          reducedMotion={reducedMotion}
        />
      ))}
    </div>
  )
}

export default EventParticleOverlay
