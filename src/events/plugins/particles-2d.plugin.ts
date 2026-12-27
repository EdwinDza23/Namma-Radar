import type { EventPluginContext, EventPluginFactory, EventPluginInstance } from './plugin.types.ts'

export type Particle2DPreset =
  | 'snow'
  | 'confetti'
  | 'fireworks'
  | 'sparkles'
  | 'petals'
  | 'lanterns'
  | 'rain'

export type Particle2DConfig = {
  preset: Particle2DPreset
  theme?: 'light' | 'dark'
  maxParticles?: number
  reducedParticles?: number
  reducedMotion?: boolean
  fpsLimit?: number
  seed?: number
  colors?: readonly string[]
  /** Positive multiplier controlling particle motion speed (default 1). */
  speed?: number
  /** Positive multiplier controlling particle size, opacity, and burst intensity (default 1). */
  intensity?: number
  /** Optional effect cycle / particle lifetime duration in seconds (used by fireworks bursts & lifetimes). */
  durationSec?: number
}

export type Particle2DState = {
  x: number
  y: number
  vx: number
  vy: number
  size: number
  alpha: number
  phase: number
  color: string
  rotation: number
  spin: number
  life: number
  maxLife: number
}

export type Particle2DEngineStats = {
  preset: Particle2DPreset
  particleCount: number
  running: boolean
  disposed: boolean
  width: number
  height: number
}

export type Canvas2DParticleEngine = {
  start: () => void
  stop: () => void
  step: (dtSec: number) => void
  resize: (width: number, height: number, dpr?: number) => void
  updateConfig: (partial: Partial<Particle2DConfig>) => void
  dispose: () => void
  readonly particles: readonly Particle2DState[]
  readonly stats: Particle2DEngineStats
}

const DEFAULT_COUNTS: Record<Particle2DPreset, { normal: number; reduced: number }> = {
  snow: { normal: 90, reduced: 28 },
  confetti: { normal: 75, reduced: 22 },
  fireworks: { normal: 80, reduced: 24 },
  sparkles: { normal: 55, reduced: 18 },
  petals: { normal: 65, reduced: 20 },
  lanterns: { normal: 36, reduced: 12 },
  rain: { normal: 110, reduced: 36 },
}

const DEFAULT_PALETTES: Record<
  Particle2DPreset,
  { light: readonly string[]; dark: readonly string[] }
> = {
  snow: {
    light: ['#6f9cc4', '#86add0'],
    dark: ['#eaf4ff', '#cce4ff'],
  },
  confetti: {
    light: ['#d9383a', '#f59e0b', '#10b981', '#2563eb', '#8b5cf6'],
    dark: ['#ff5e62', '#ffd166', '#34d399', '#60a5fa', '#c084fc'],
  },
  fireworks: {
    light: ['#e11d48', '#d97706', '#2563eb', '#059669'],
    dark: ['#fff1a8', '#ff6b6b', '#4cc9f0', '#b5179e', '#80ed99'],
  },
  sparkles: {
    light: ['#d97706', '#b45309'],
    dark: ['#ffe8a3', '#ffffff', '#b8e0ff'],
  },
  petals: {
    light: ['#ea580c', '#f59e0b', '#ec4899', '#16a34a'],
    dark: ['#fb923c', '#fde047', '#f472b6', '#86efac'],
  },
  lanterns: {
    light: ['#ea580c', '#d97706', '#f59e0b'],
    dark: ['#fbbf24', '#fb923c', '#fde68a'],
  },
  rain: {
    light: ['#0369a1', '#0284c7'],
    dark: ['#7dd3fc', '#bae6fd'],
  },
}

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Lightweight, zero-dependency HTML5 Canvas 2D particle engine supporting snowfall,
 * confetti, fireworks, and sparkles. Designed to replace heavy 2D particle bundles
 * while guaranteeing deterministic cleanup of rAF loops, observers, and DOM listeners.
 */
export function createCanvas2DParticleEngine(
  canvas: HTMLCanvasElement | undefined,
  initialConfig: Particle2DConfig,
): Canvas2DParticleEngine {
  let config: Particle2DConfig = { ...initialConfig }
  let rand = createMulberry32(config.seed ?? 20261225)
  let width = 800
  let height = 600
  let dpr = 1
  let running = false
  let disposed = false
  let rafId: number | undefined
  let lastFrameMs = 0
  let burstTimer = 0
  let observer: ResizeObserver | undefined
  const ctx = canvas?.getContext('2d') ?? undefined
  const particles: Particle2DState[] = []

  const resolveCount = () => {
    const defaults = DEFAULT_COUNTS[config.preset]
    if (config.reducedMotion) return Math.max(0, config.reducedParticles ?? defaults.reduced)
    return Math.max(0, config.maxParticles ?? defaults.normal)
  }

  const resolveSpeed = () => {
    const raw = config.speed
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 1
    return Math.max(0.1, Math.min(4, raw))
  }

  const resolveIntensity = () => {
    const raw = config.intensity
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 1
    return Math.max(0.2, Math.min(2, raw))
  }

  const resolveDurationSec = (fallback: number) => {
    const raw = config.durationSec
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return fallback
    return Math.max(0.3, Math.min(10, raw))
  }

  const resolvePalette = () => {
    if (config.colors && config.colors.length > 0) return config.colors
    const theme = config.theme ?? 'dark'
    return DEFAULT_PALETTES[config.preset][theme]
  }

  const spawnParticle = (scatterY = true): Particle2DState => {
    const palette = resolvePalette()
    const color = palette[Math.floor(rand() * palette.length)]!
    const motionScale = (config.reducedMotion ? 0.35 : 1) * resolveSpeed()
    const intensityScale = resolveIntensity()

    if (config.preset === 'confetti') {
      return {
        x: rand() * width,
        y: scatterY ? rand() * height : -12,
        vx: (rand() - 0.5) * 40 * motionScale,
        vy: (48 + rand() * 68) * motionScale,
        size: (3.5 + rand() * 4.5) * (0.65 + 0.35 * intensityScale),
        alpha: Math.min(1, (0.75 + rand() * 0.25) * intensityScale),
        phase: rand() * Math.PI * 2,
        color,
        rotation: rand() * Math.PI * 2,
        spin: (rand() - 0.5) * 4 * motionScale,
        life: 0,
        maxLife: Infinity,
      }
    }

    if (config.preset === 'fireworks') {
      const cx = width * (0.2 + rand() * 0.6)
      const cy = height * (0.15 + rand() * 0.45)
      const angle = rand() * Math.PI * 2
      const speed = (28 + rand() * 96) * motionScale
      const baseMaxLife = resolveDurationSec(1.2 + rand() * 1.1)
      return {
        x: cx,
        y: cy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: (1.5 + rand() * 2.5) * (0.65 + 0.35 * intensityScale),
        alpha: Math.min(1, intensityScale),
        phase: rand() * Math.PI * 2,
        color,
        rotation: 0,
        spin: 0,
        life: scatterY ? rand() * Math.min(1.4, baseMaxLife) : 0,
        maxLife: baseMaxLife,
      }
    }

    if (config.preset === 'sparkles') {
      return {
        x: rand() * width,
        y: rand() * height,
        vx: (rand() - 0.5) * 10 * motionScale,
        vy: (-4 - rand() * 12) * motionScale,
        size: (1.4 + rand() * 2.6) * (0.65 + 0.35 * intensityScale),
        alpha: Math.min(1, (0.3 + rand() * 0.65) * intensityScale),
        phase: rand() * Math.PI * 2,
        color,
        rotation: 0,
        spin: 0,
        life: 0,
        maxLife: Infinity,
      }
    }

    if (config.preset === 'petals') {
      return {
        x: rand() * width,
        y: scatterY ? rand() * height : -14,
        vx: (rand() - 0.5) * 28 * motionScale,
        vy: (22 + rand() * 34) * motionScale,
        size: (4.2 + rand() * 4.2) * (0.65 + 0.35 * intensityScale),
        alpha: Math.min(1, (0.55 + rand() * 0.35) * intensityScale),
        phase: rand() * Math.PI * 2,
        color,
        rotation: rand() * Math.PI * 2,
        spin: (rand() - 0.5) * 2.2 * motionScale,
        life: 0,
        maxLife: Infinity,
      }
    }

    if (config.preset === 'lanterns') {
      return {
        x: rand() * width,
        y: scatterY ? rand() * height : height + 18,
        vx: (rand() - 0.5) * 12 * motionScale,
        vy: (-18 - rand() * 22) * motionScale,
        size: (5.2 + rand() * 5.0) * (0.65 + 0.35 * intensityScale),
        alpha: Math.min(1, (0.45 + rand() * 0.4) * intensityScale),
        phase: rand() * Math.PI * 2,
        color,
        rotation: 0,
        spin: 0,
        life: 0,
        maxLife: Infinity,
      }
    }

    if (config.preset === 'rain') {
      return {
        x: rand() * width,
        y: scatterY ? rand() * height : -20,
        vx: -58 * motionScale,
        vy: (260 + rand() * 140) * motionScale,
        size: (8 + rand() * 9) * (0.65 + 0.35 * intensityScale),
        alpha: Math.min(1, (0.28 + rand() * 0.35) * intensityScale),
        phase: 0,
        color,
        rotation: 0,
        spin: 0,
        life: 0,
        maxLife: Infinity,
      }
    }

    // Default: snowfall
    return {
      x: rand() * width,
      y: scatterY ? rand() * height : -6,
      vx: (rand() - 0.5) * 14 * motionScale,
      vy: (32 + rand() * 44) * motionScale,
      size: (1.5 + rand() * 2.5) * (0.65 + 0.35 * intensityScale),
      alpha: Math.min(1, ((config.theme === 'light' ? 0.45 : 0.35) + rand() * 0.45) * intensityScale),
      phase: rand() * Math.PI * 2,
      color,
      rotation: 0,
      spin: 0,
      life: 0,
      maxLife: Infinity,
    }
  }

  const populate = () => {
    const target = resolveCount()
    particles.length = 0
    for (let i = 0; i < target; i++) {
      particles.push(spawnParticle(true))
    }
  }

  const triggerFireworkBurst = () => {
    const cx = width * (0.18 + rand() * 0.64)
    const cy = height * (0.14 + rand() * 0.42)
    const palette = resolvePalette()
    const burstColor = palette[Math.floor(rand() * palette.length)]!
    const motionScale = (config.reducedMotion ? 0.35 : 1) * resolveSpeed()
    const intensityScale = resolveIntensity()
    const count = Math.min(
      32,
      Math.max(6, Math.floor((particles.length / 3) * intensityScale)),
    )
    for (let i = 0; i < count; i++) {
      const idx = Math.floor(rand() * Math.max(1, particles.length))
      const p = particles[idx]
      if (!p) continue
      const angle = (i / count) * Math.PI * 2 + rand() * 0.2
      const speed = (34 + rand() * 88) * motionScale
      p.x = cx
      p.y = cy
      p.vx = Math.cos(angle) * speed
      p.vy = Math.sin(angle) * speed
      p.color = burstColor
      p.life = 0
      p.maxLife = resolveDurationSec(1.0 + rand() * 1.1)
      p.alpha = Math.min(1, intensityScale)
    }
  }

  const step = (dtRaw: number) => {
    if (disposed) return
    const dt = Math.max(0, Math.min(0.1, dtRaw))
    const speedScale = resolveSpeed()
    const intensityScale = resolveIntensity()
    const swayScale = (config.reducedMotion ? 0.25 : 1) * speedScale

    if (config.preset === 'fireworks') {
      burstTimer += dt
      const defaultCadence = config.reducedMotion ? 2.4 : 1.1
      const cadence = resolveDurationSec(defaultCadence)
      if (burstTimer >= cadence) {
        burstTimer = 0
        triggerFireworkBurst()
      }
    }

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i]!
      p.phase += dt * 1.8 * speedScale
      p.life += dt
      if (config.preset === 'fireworks') {
        p.x += p.vx * dt
        p.y += p.vy * dt
        p.vy += 42 * speedScale * dt
        p.vx *= 0.985
        p.alpha = Math.max(0, Math.min(1, (1 - p.life / p.maxLife) * intensityScale))
        if (p.life >= p.maxLife) particles[i] = spawnParticle(false)
        continue
      }
      if (config.preset === 'confetti') {
        p.x += (p.vx + Math.sin(p.phase) * 18 * swayScale) * dt
        p.y += p.vy * dt
        p.rotation += p.spin * dt
        if (p.y > height + 12) particles[i] = spawnParticle(false)
        if (p.x < -12) p.x = width + 12
        if (p.x > width + 12) p.x = -12
        continue
      }
      if (config.preset === 'sparkles') {
        p.x += p.vx * dt
        p.y += p.vy * dt
        p.alpha = Math.min(1, (0.2 + 0.7 * (0.5 + 0.5 * Math.sin(p.phase * 2))) * intensityScale)
        if (p.y < -8) p.y = height + 8
        if (p.x < -8) p.x = width + 8
        if (p.x > width + 8) p.x = -8
        continue
      }
      if (config.preset === 'petals') {
        p.x += (p.vx + Math.sin(p.phase * 1.1) * 26 * swayScale) * dt
        p.y += p.vy * dt
        p.rotation += p.spin * dt
        if (p.y > height + 14) particles[i] = spawnParticle(false)
        if (p.x < -14) p.x = width + 14
        if (p.x > width + 14) p.x = -14
        continue
      }
      if (config.preset === 'lanterns') {
        p.x += (p.vx + Math.sin(p.phase * 0.7) * 10 * swayScale) * dt
        p.y += p.vy * dt
        p.alpha = Math.min(1, (0.42 + 0.35 * (0.5 + 0.5 * Math.sin(p.phase * 1.6))) * intensityScale)
        if (p.y < -20) particles[i] = spawnParticle(false)
        if (p.x < -20) p.x = width + 20
        if (p.x > width + 20) p.x = -20
        continue
      }
      if (config.preset === 'rain') {
        p.x += p.vx * dt
        p.y += p.vy * dt
        if (p.y > height + 20 || p.x < -20) particles[i] = spawnParticle(false)
        continue
      }
      // Snowfall
      p.x += (p.vx + Math.sin(p.phase) * 12 * swayScale) * dt
      p.y += p.vy * dt
      if (p.y > height + 8) particles[i] = spawnParticle(false)
      if (p.x < -8) p.x = width + 8
      if (p.x > width + 8) p.x = -8
    }
  }

  const draw = () => {
    if (!ctx || disposed) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i]!
      if (p.alpha <= 0.01) continue
      ctx.globalAlpha = p.alpha
      ctx.fillStyle = p.color
      if (config.preset === 'confetti') {
        ctx.save()
        ctx.translate(p.x, p.y)
        ctx.rotate(p.rotation)
        ctx.fillRect(-p.size, -p.size * 0.45, p.size * 2, p.size * 0.9)
        ctx.restore()
      } else if (config.preset === 'petals') {
        ctx.save()
        ctx.translate(p.x, p.y)
        ctx.rotate(p.rotation)
        ctx.beginPath()
        ctx.ellipse(0, 0, p.size, p.size * 0.52, 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      } else if (config.preset === 'lanterns') {
        ctx.save()
        ctx.translate(p.x, p.y)
        ctx.globalAlpha = p.alpha * 0.28
        ctx.beginPath()
        ctx.arc(0, 0, p.size * 1.9, 0, Math.PI * 2)
        ctx.fill()
        ctx.globalAlpha = p.alpha
        ctx.fillRect(-p.size * 0.58, -p.size * 0.78, p.size * 1.16, p.size * 1.56)
        ctx.restore()
      } else if (config.preset === 'rain') {
        ctx.strokeStyle = p.color
        ctx.lineWidth = 1.25
        ctx.beginPath()
        ctx.moveTo(p.x, p.y)
        ctx.lineTo(p.x - p.size * 0.28, p.y + p.size)
        ctx.stroke()
      } else {
        ctx.beginPath()
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    ctx.globalAlpha = 1
  }

  const resize = (nextWidth: number, nextHeight: number, nextDpr = 1) => {
    if (disposed) return
    width = Math.max(1, nextWidth)
    height = Math.max(1, nextHeight)
    dpr = Math.max(1, Math.min(2, nextDpr))
    if (canvas) {
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
    }
  }

  const cancelRaf = () => {
    if (rafId !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId)
    }
    rafId = undefined
  }

  const tick = (nowMs: number) => {
    if (!running || disposed) return
    const fpsLimit = config.fpsLimit ?? (config.reducedMotion ? 30 : 60)
    const minIntervalMs = fpsLimit > 0 ? 1000 / fpsLimit : 0
    if (lastFrameMs === 0 || nowMs - lastFrameMs >= minIntervalMs) {
      const dtSec = lastFrameMs === 0 ? 1 / 60 : (nowMs - lastFrameMs) / 1000
      lastFrameMs = nowMs
      if (typeof document === 'undefined' || !document.hidden) {
        step(dtSec)
        draw()
      }
    }
    rafId = requestAnimationFrame(tick)
  }

  const onVisibilityChange = () => {
    if (typeof document === 'undefined') return
    if (document.hidden) lastFrameMs = 0
  }

  if (canvas && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect)
        resize(rect.width, rect.height, typeof window !== 'undefined' ? window.devicePixelRatio : 1)
    })
    observer.observe(canvas)
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }

  if (canvas && canvas.clientWidth > 0 && canvas.clientHeight > 0) {
    resize(
      canvas.clientWidth,
      canvas.clientHeight,
      typeof window !== 'undefined' ? window.devicePixelRatio : 1,
    )
  }
  populate()

  return {
    start() {
      if (disposed || running) return
      running = true
      lastFrameMs = 0
      if (typeof requestAnimationFrame === 'function' && canvas) {
        rafId = requestAnimationFrame(tick)
      }
    },
    stop() {
      running = false
      cancelRaf()
      lastFrameMs = 0
      if (ctx) ctx.clearRect(0, 0, canvas?.width ?? 0, canvas?.height ?? 0)
    },
    step,
    resize,
    updateConfig(partial) {
      if (disposed) return
      const needsRepopulate =
        partial.preset !== undefined ||
        partial.maxParticles !== undefined ||
        partial.reducedParticles !== undefined ||
        partial.reducedMotion !== undefined ||
        partial.theme !== undefined ||
        partial.colors !== undefined ||
        partial.speed !== undefined ||
        partial.intensity !== undefined ||
        partial.durationSec !== undefined
      config = { ...config, ...partial }
      if (partial.seed !== undefined) rand = createMulberry32(partial.seed)
      if (needsRepopulate) populate()
    },
    dispose() {
      if (disposed) return
      disposed = true
      running = false
      cancelRaf()
      observer?.disconnect()
      observer = undefined
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
      if (ctx) ctx.clearRect(0, 0, canvas?.width ?? 0, canvas?.height ?? 0)
      particles.length = 0
    },
    get particles() {
      return particles
    },
    get stats() {
      return {
        preset: config.preset,
        particleCount: particles.length,
        running,
        disposed,
        width,
        height,
      }
    },
  }
}

export type Particles2DPluginOptions = {
  getCanvas?: () => HTMLCanvasElement | undefined
  getTheme?: () => 'light' | 'dark'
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

/**
 * Standardized `EventPluginFactory` for lightweight 2D Canvas particle overlays.
 */
export function createParticles2DPlugin(
  pluginOptions: Particles2DPluginOptions = {},
): EventPluginFactory {
  return {
    pluginType: 'canvas-particles-2d',
    supportedScopes: ['map-2d', 'ui-overlay'],
    create(context: EventPluginContext): EventPluginInstance {
      const opts = context.effect.options ?? {}
      const rawPreset = typeof opts.preset === 'string' ? opts.preset : 'snow'
      const preset: Particle2DPreset = VALID_PRESETS.has(rawPreset as Particle2DPreset)
        ? (rawPreset as Particle2DPreset)
        : 'snow'
      const engine = createCanvas2DParticleEngine(pluginOptions.getCanvas?.(), {
        preset,
        theme: pluginOptions.getTheme?.() ?? (opts.theme === 'light' ? 'light' : 'dark'),
        maxParticles: typeof opts.maxParticles === 'number' ? opts.maxParticles : undefined,
        reducedParticles:
          typeof opts.reducedParticles === 'number' ? opts.reducedParticles : undefined,
        reducedMotion: context.reducedMotion,
        fpsLimit: typeof opts.fpsLimit === 'number' ? opts.fpsLimit : undefined,
        seed: typeof opts.seed === 'number' ? opts.seed : undefined,
        colors: Array.isArray(opts.colors)
          ? opts.colors.filter((c): c is string => typeof c === 'string')
          : undefined,
        speed: typeof opts.speed === 'number' ? opts.speed : undefined,
        intensity: typeof opts.intensity === 'number' ? opts.intensity : undefined,
        durationSec: typeof opts.durationSec === 'number' ? opts.durationSec : undefined,
      })

      return {
        activate() {
          engine.start()
        },
        deactivate() {
          engine.stop()
        },
        dispose() {
          engine.dispose()
        },
      }
    },
  }
}
