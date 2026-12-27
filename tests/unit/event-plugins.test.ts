import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { MercatorCoordinate } from 'maplibre-gl'
import * as THREE from 'three'
import {
  createAudioPlaylistController,
  createAudioPlaylistPlugin,
  createCanvas2DParticleEngine,
  createCityDecor3DPlugin,
  createEvent3DHostAdapter,
  createGreetingBannerController,
  createGreetingBannerPlugin,
  createParticles2DPlugin,
  createSleigh3DPlugin,
  createSnow3DPlugin,
  createThemeTokensController,
  createThemeTokensPlugin,
  createTrackSnow3DPlugin,
  createTrainDecor3DPlugin,
  type AudioElementLike,
  type Event3DSceneInstance,
  type EventPluginContext,
  type GreetingBannerStorage,
  type ThemeTargetLike,
} from '../../src/events/plugins/index.ts'
import {
  createChristmasRideScene,
  type ChristmasRideFrame,
  type ChristmasRideLeg,
} from '../../src/features/christmas/index.ts'
import { createBusFactory } from '../../src/features/bmtc/bus-model3d.ts'
import { createThreeResourceTracker } from '../../src/core/ride3d-utils.ts'
import { buildTrackFrameSampler } from '../../src/features/metro/metro-environment3d.ts'

function createPluginContext(
  pluginType: string,
  options: Record<string, unknown> = {},
  reducedMotion = false,
): { context: EventPluginContext; runCleanups: () => Promise<void>; abort: () => void } {
  const controller = new AbortController()
  const cleanups: (() => void | Promise<void>)[] = []
  return {
    context: {
      eventId: 'test-event',
      effect: {
        id: 'test-effect',
        pluginType,
        enabled: true,
        scopes: ['global'],
        options,
      },
      signal: controller.signal,
      reducedMotion,
      registerCleanup: (fn) => cleanups.push(fn),
    },
    runCleanups: async () => {
      while (cleanups.length > 0) await cleanups.pop()!()
    },
    abort: () => controller.abort(),
  }
}

function createFakeAudio(playBehavior: () => Promise<void> = async () => {}) {
  const listeners = new Map<string, Set<() => void>>()
  let removedAttributes: string[] = []
  let pauseCalls = 0
  let loadCalls = 0
  const audio: AudioElementLike & {
    readonly listenerCount: (name: string) => number
    readonly trigger: (name: string) => void
    readonly pauseCalls: number
    readonly loadCalls: number
    readonly removedAttributes: readonly string[]
  } = {
    src: '',
    volume: 1,
    muted: false,
    play: playBehavior,
    pause: () => {
      pauseCalls += 1
    },
    removeAttribute: (name) => {
      removedAttributes.push(name)
      if (name === 'src') audio.src = ''
    },
    load: () => {
      loadCalls += 1
    },
    addEventListener: (event, listener) => {
      const set = listeners.get(event) ?? new Set()
      set.add(listener)
      listeners.set(event, set)
    },
    removeEventListener: (event, listener) => {
      listeners.get(event)?.delete(listener)
    },
    listenerCount: (name) => listeners.get(name)?.size ?? 0,
    trigger: (name) => {
      for (const listener of [...(listeners.get(name) ?? [])]) listener()
    },
    get pauseCalls() {
      return pauseCalls
    },
    get loadCalls() {
      return loadCalls
    },
    get removedAttributes() {
      return removedAttributes
    },
  }
  return audio
}

function createFakeThemeTarget(
  initialClasses: string[] = [],
  initialProps: Record<string, string> = {},
) {
  const classes = new Set(initialClasses)
  const props = new Map(Object.entries(initialProps))
  const target: ThemeTargetLike = {
    classList: {
      contains: (token) => classes.has(token),
      add: (token) => void classes.add(token),
      remove: (token) => void classes.delete(token),
    },
    style: {
      getPropertyValue: (name) => props.get(name) ?? '',
      setProperty: (name, value) => void props.set(name, value),
      removeProperty: (name) => void props.delete(name),
    },
  }
  return { target, classes, props }
}

function createMemoryStorage(): GreetingBannerStorage {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  }
}

function buildSyntheticLeg(): ChristmasRideLeg {
  return {
    lineId: 'purple',
    group: new THREE.Group(),
    anchor: { x: 0.5, y: 0.5, z: 0 } as MercatorCoordinate,
    metres: 1e-8,
    frameSampler: buildTrackFrameSampler([
      { x: 0, y: 0 },
      { x: 0, y: 1000 },
    ]),
    elevSampler: {
      knots: [],
      sampleAt: () => ({ metroZ: 10, pitchRad: 0, structure: 'elevated' }),
    } as unknown as ChristmasRideLeg['elevSampler'],
    stationCenters: [500],
  }
}

describe('Audio Playlist Plugin', () => {
  it('manages playback, advancing, mute/volume clamping, and explicit listener cleanup', async () => {
    const fakeAudio = createFakeAudio()
    const controller = createAudioPlaylistController({
      tracks: [
        { id: 't1', title: 'Track 1', src: '/t1.mp3' },
        { id: 't2', title: 'Track 2', src: '/t2.mp3' },
      ],
      volume: 1.5, // clamped to 1
      fadeInMs: 0,
      loop: true,
      createAudio: () => fakeAudio,
    })

    assert.equal(controller.getState().volume, 1)
    assert.equal(controller.getState().playing, false)

    controller.play()
    assert.equal(controller.getState().playing, true)
    assert.equal(fakeAudio.src, '/t1.mp3')
    assert.equal(fakeAudio.listenerCount('ended'), 1)
    assert.equal(fakeAudio.listenerCount('error'), 1)

    fakeAudio.trigger('ended')
    assert.equal(controller.getState().trackIndex, 1)
    assert.equal(fakeAudio.src, '/t2.mp3')

    fakeAudio.trigger('ended')
    assert.equal(controller.getState().trackIndex, 0)

    controller.setMuted(true)
    assert.equal(fakeAudio.muted, true)
    controller.setVolume(-0.2)
    assert.equal(controller.getState().volume, 0)

    controller.stop()
    assert.equal(controller.getState().playing, false)
    assert.equal(fakeAudio.listenerCount('ended'), 0)
    assert.equal(fakeAudio.listenerCount('error'), 0)
    assert.ok(fakeAudio.removedAttributes.includes('src'))
    assert.equal(fakeAudio.loadCalls, 1)

    controller.dispose()
  })

  it('marks blocked on non-abort playback failure and cleans up on AbortSignal', async () => {
    const failing = createFakeAudio(() => Promise.reject(new Error('Autoplay blocked')))
    const controller = createAudioPlaylistController({
      tracks: [{ id: 't1', title: 'Track 1', src: '/t1.mp3' }],
      fadeInMs: 0,
      createAudio: () => failing,
    })
    controller.play()
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(controller.getState().blocked, true)
    assert.equal(controller.getState().playing, false)
    assert.equal(failing.listenerCount('ended'), 0)

    const okAudio = createFakeAudio()
    const plugin = createAudioPlaylistPlugin({ createAudio: () => okAudio })
    const { context, abort } = createPluginContext('audio-playlist', {
      autoPlay: true,
      fadeInMs: 0,
      tracks: [{ id: 'a', title: 'A', src: '/a.mp3' }],
    })
    const instance = plugin.create(context)
    await instance.activate?.(context)
    assert.equal(okAudio.listenerCount('ended'), 1)
    abort()
    assert.equal(okAudio.listenerCount('ended'), 0)
    await instance.dispose()
  })
})

describe('Theme Tokens Plugin', () => {
  it('applies and exactly reverts CSS classes and inline custom properties', async () => {
    const { target, classes, props } = createFakeThemeTarget(['existing-class'], {
      '--accent': '#111111',
    })
    const controller = createThemeTokensController(
      {
        className: 'is-festival',
        tokens: { '--accent': '#ff0066', '--glow': '1' },
      },
      () => target,
    )

    controller.apply()
    assert.equal(controller.isApplied, true)
    assert.equal(classes.has('existing-class'), true)
    assert.equal(classes.has('is-festival'), true)
    assert.equal(props.get('--accent'), '#ff0066')
    assert.equal(props.get('--glow'), '1')

    controller.revert()
    assert.equal(controller.isApplied, false)
    assert.equal(classes.has('existing-class'), true)
    assert.equal(classes.has('is-festival'), false)
    assert.equal(props.get('--accent'), '#111111')
    assert.equal(props.has('--glow'), false)

    const plugin = createThemeTokensPlugin({ getTarget: () => target })
    const { context } = createPluginContext('theme-tokens', {
      className: 'existing-class',
      tokens: { '--extra': '42px' },
    })
    const instance = plugin.create(context)
    await instance.activate?.(context)
    assert.equal(props.get('--extra'), '42px')
    await instance.dispose()
    // Pre-existing class must remain after plugin disposal
    assert.equal(classes.has('existing-class'), true)
    assert.equal(props.has('--extra'), false)
  })
})

describe('Greeting Banner Plugin', () => {
  it('persists dismissal, resets on deactivate, and exposes configurable metadata', async () => {
    const storage = createMemoryStorage()
    const controller = createGreetingBannerController(
      {
        title: 'Happy New Year',
        description: 'Fireworks across Bengaluru.',
        icon: 'sparkles',
        storageKey: 'test-greeting',
      },
      storage,
    )

    controller.show()
    assert.equal(controller.getState().visible, true)
    assert.equal(controller.getState().title, 'Happy New Year')

    controller.dismiss()
    assert.equal(controller.getState().visible, false)
    assert.equal(storage.getItem('test-greeting'), 'dismissed')

    // New controller reads persisted dismissal
    const second = createGreetingBannerController(
      { title: 'Happy New Year', storageKey: 'test-greeting' },
      storage,
    )
    second.show()
    assert.equal(second.getState().visible, false)
    second.hide()
    assert.equal(storage.getItem('test-greeting'), null)
    second.show()
    assert.equal(second.getState().visible, true)

    const plugin = createGreetingBannerPlugin({ storage })
    const { context } = createPluginContext('ui-greeting-banner', {
      title: 'Festive',
      subtitle: 'Details',
    })
    const instance = plugin.create(context)
    await instance.activate?.(context)
    await instance.deactivate?.()
    await instance.dispose()
  })
})

describe('2D Canvas Particle Engine & Plugin', () => {
  it('supports snow, confetti, fireworks, and sparkles presets with reduced motion budgets', async () => {
    const snow = createCanvas2DParticleEngine(undefined, {
      preset: 'snow',
      seed: 42,
      maxParticles: 50,
      reducedParticles: 12,
      reducedMotion: false,
    })
    assert.equal(snow.stats.particleCount, 50)
    const beforeY = snow.particles[0]!.y
    snow.step(0.05)
    assert.notEqual(snow.particles[0]!.y, beforeY)

    snow.updateConfig({ reducedMotion: true })
    assert.equal(snow.stats.particleCount, 12)

    snow.updateConfig({ preset: 'confetti' })
    assert.equal(snow.stats.preset, 'confetti')
    snow.step(0.05)

    snow.updateConfig({ preset: 'fireworks' })
    snow.step(0.05)
    snow.step(2.5) // triggers firework burst

    snow.updateConfig({ preset: 'sparkles' })
    snow.step(0.05)

    snow.dispose()
    assert.equal(snow.stats.disposed, true)
    assert.equal(snow.stats.particleCount, 0)

    const plugin = createParticles2DPlugin()
    const { context } = createPluginContext('canvas-particles-2d', {
      preset: 'confetti',
      maxParticles: 20,
    })
    const instance = plugin.create(context)
    await instance.activate?.(context)
    await instance.deactivate?.()
    await instance.dispose()
  })
})

describe('Event 3D Renderer Host Adapter', () => {
  it('never loads while inactive, retries failed imports after cooldown, and resets cleanly', async () => {
    let clock = 1_000
    let attempts = 0
    let disposedCount = 0
    let updatedCount = 0
    let loadedCallbacks = 0
    const errors: unknown[] = []

    const adapter = createEvent3DHostAdapter({
      retryCooldownMs: 2_000,
      now: () => clock,
      onLoaded: () => {
        loadedCallbacks += 1
      },
      onError: (err) => errors.push(err),
      loadScene: async () => {
        attempts += 1
        if (attempts === 1) throw new Error('chunk fetch failed')
        return (): Event3DSceneInstance => ({
          isReady: true,
          update: () => {
            updatedCount += 1
          },
          dispose: () => {
            disposedCount += 1
          },
        })
      },
    })

    const fakeContext = () => ({
      renderer: {
        compileAsync: async (o: THREE.Object3D) => o,
        getContext: () => ({}) as WebGLRenderingContext,
        properties: { get: () => ({}) } as unknown as THREE.WebGLRenderer['properties'],
      },
      scene: new THREE.Scene(),
      camera: new THREE.Camera(),
      worldGroup: new THREE.Group(),
      cityGroup: new THREE.Group(),
      legs: [],
      lighting: 'day' as const,
      reducedMotion: false,
      compact: false,
    })

    // Inactive must never load
    assert.equal(adapter.sync(false, fakeContext), false)
    assert.equal(adapter.loadAttempts, 0)

    // First active attempt fails
    assert.equal(adapter.sync(true, fakeContext), false)
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(adapter.status, 'failed')
    assert.equal(errors.length, 1)
    assert.equal(adapter.loadAttempts, 1)

    // Within cooldown: does not hammer dynamic import
    assert.equal(adapter.sync(true, fakeContext), false)
    assert.equal(adapter.loadAttempts, 1)

    // After cooldown: retries and succeeds
    clock += 2_500
    assert.equal(adapter.sync(true, fakeContext), false)
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(adapter.status, 'ready')
    assert.equal(loadedCallbacks, 1)
    assert.equal(adapter.loadAttempts, 2)

    // Creates and updates scene instance
    assert.equal(adapter.sync(true, fakeContext), true)
    adapter.update({} as ChristmasRideFrame)
    assert.equal(updatedCount, 1)

    // Reset disposes scene but preserves loaded factory
    adapter.resetScene()
    assert.equal(disposedCount, 1)
    assert.equal(adapter.sync(true, fakeContext), true)
    assert.equal(adapter.loadAttempts, 2)

    adapter.dispose()
    assert.equal(disposedCount, 2)
    assert.equal(adapter.status, 'disposed')
  })
})

describe('3D Plugins & Reliability Fixes', () => {
  it('lazily activates and cleanly disposes all five 3D plugins', async () => {
    const worldGroup = new THREE.Group()
    const cityGroup = new THREE.Group()
    const leg = buildSyntheticLeg()

    const snow = createSnow3DPlugin({ worldGroup, lighting: 'night' })
    const sleigh = createSleigh3DPlugin({ worldGroup, legs: [leg], compact: true })
    const trains = createTrainDecor3DPlugin({ worldGroup, compact: true })
    const city = createCityDecor3DPlugin({ cityGroup, legs: [leg], compact: true })
    const trackSnow = createTrackSnow3DPlugin({
      worldGroup,
      legs: [
        {
          id: 'purple-0',
          group: leg.group,
          anchor: leg.anchor,
          metres: leg.metres,
          sampler: leg.frameSampler!,
          elevSampler: leg.elevSampler!,
          stationCenters: leg.stationCenters,
        },
      ],
      compact: true,
      trackGeometry: {
        deckHalfWidthMeters: 4.5,
        trackHalfSpacingMeters: 2.2,
        railHalfGaugeMeters: 0.72,
      },
    })

    for (const [factory, type] of [
      [snow, 'three-gpu-snow'],
      [sleigh, 'three-sleigh-flypast'],
      [trains, 'three-train-decor'],
      [city, 'three-city-decor'],
      [trackSnow, 'metro-track-snow'],
    ] as const) {
      const { context, runCleanups } = createPluginContext(type)
      const instance = factory.create(context)
      assert.equal(instance.system, undefined)
      await instance.activate?.(context)
      assert.ok(instance.system)
      await instance.deactivate?.()
      assert.equal(instance.system, undefined)
      await runCleanups()
    }
    assert.equal(worldGroup.children.length, 0)
  })

  it('handles compileAsync rejection safely in createChristmasRideScene', async () => {
    let reportedError: unknown
    const leg = buildSyntheticLeg()
    const scene = createChristmasRideScene({
      renderer: {
        compileAsync: async () => {
          throw new Error('WebGL context lost')
        },
        getContext: () => ({ deleteShader: () => {} }) as unknown as WebGLRenderingContext,
        properties: { get: () => ({}) } as unknown as THREE.WebGLRenderer['properties'],
      },
      scene: new THREE.Scene(),
      camera: new THREE.Camera(),
      worldGroup: new THREE.Group(),
      legs: [leg],
      cityGroup: new THREE.Group(),
      lighting: 'day',
      reducedMotion: false,
      compact: true,
      onError: (err) => {
        reportedError = err
      },
    })

    const frame: ChristmasRideFrame = {
      timeSec: 0,
      dtSec: 0.016,
      lighting: 'day',
      reducedMotion: false,
      frameOrigin: leg.anchor,
      frameMetres: leg.metres,
      baseZMeters: 10,
      surfaceVisible: true,
      trainsVisible: true,
      cars: [],
      consists: [],
      projectLonLat: () => ({ x: 0, y: 0 }),
      projection: new THREE.Matrix4(),
      viewportWidth: 800,
      viewportHeight: 600,
    }
    for (let i = 0; i < 6; i++) scene.update(frame)
    await new Promise((r) => setTimeout(r, 15))

    assert.equal(scene.isReady, false)
    assert.equal(scene.isFailed, true)
    assert.match(String(reportedError), /WebGL context lost/)
    scene.dispose()
  })

  it('disposes festive InstancedMesh buffers on bus models when toggled off', () => {
    const tracker = createThreeResourceTracker()
    const factory = createBusFactory(tracker, 'day')
    const bus = factory.spawn()
    const hull = bus.root.children[0]!
    const baseChildren = hull.children.length

    bus.setFestive(true)
    assert.equal(hull.children.length, baseChildren + 1)

    const festiveGroup = hull.children.at(-1)!
    let disposedMeshes = 0
    festiveGroup.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) {
        const originalDispose = obj.dispose.bind(obj)
        obj.dispose = () => {
          disposedMeshes += 1
          originalDispose()
        }
      }
    })

    bus.setFestive(false)
    assert.equal(hull.children.length, baseChildren)
    assert.ok(disposedMeshes > 0)

    bus.dispose()
    tracker.disposeAll()
  })
})
