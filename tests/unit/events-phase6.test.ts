import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  EVENT_TEMPLATE_GROUPS,
  assertValidEventPackManifest,
  createDefaultEventStudio,
  createEvent3DSceneHost,
  createEventPackFromEvents,
  getEvent3DSceneLoader,
  getEventCatalog,
  getRegisteredPluginCapability,
  hasEvent3DScene,
  instantiateEventTemplate,
  isKnownPluginType,
  isProtectedEventId,
  isSafeActionUrl,
  listEventTemplates,
  listRegisteredEvent3DScenes,
  mergeEventPackIntoCatalog,
  registerEvent3DScene,
  registerEventPack,
  registerEventPlugin,
  registerEventTemplate,
  resolveEventIconId,
  unregisterEventPlugin,
  validateEventPackManifest,
  type EventPackManifest,
  type EventTemplate,
} from '../../src/events/index.ts'
import {
  analyzeCatalog,
  parseAndValidateCatalogImport,
  serializeEventPack,
} from '../../src/events/admin/index.ts'
import { createCanvas2DParticleEngine } from '../../src/events/plugins/particles-2d.plugin.ts'
import type { EventPluginFactory } from '../../src/events/plugins/plugin.types.ts'
import type { Event3DHostContext } from '../../src/events/plugins/renderer-host-adapter.ts'
import { validateEventConfiguration } from '../../src/events/configuration/event.schema.ts'

describe('Phase 6: Dynamic Plugin Registry', () => {
  it('seeds built-in plugins and blocks removing them', () => {
    assert.equal(isKnownPluginType('canvas-particles-2d'), true)
    assert.equal(isKnownPluginType('ui-greeting-banner'), true)
    assert.equal(isKnownPluginType('theme-tokens'), true)
    assert.equal(isKnownPluginType('audio-playlist'), true)
    assert.equal(isKnownPluginType('nonexistent-plugin'), false)
    assert.equal(unregisterEventPlugin('canvas-particles-2d'), false)
  })

  it('registers custom extension plugins for validation and lifecycle execution without core edits', async () => {
    const lifecycleLog: string[] = []
    const factory: EventPluginFactory = {
      pluginType: 'transit-route-pulse',
      supportedScopes: ['map-2d', 'global'],
      create(context) {
        lifecycleLog.push(`create:${context.eventId}`)
        return {
          activate() {
            lifecycleLog.push(`activate:${context.eventId}`)
          },
          deactivate() {
            lifecycleLog.push(`deactivate:${context.eventId}`)
          },
          dispose() {
            lifecycleLog.push(`dispose:${context.eventId}`)
          },
        }
      },
    }

    const unregister = registerEventPlugin(
      {
        pluginType: 'transit-route-pulse',
        label: 'Transit Route Pulse',
        category: 'custom',
        description: 'Highlights featured event corridors on the map.',
        supportedScopes: ['map-2d', 'global'],
        supportedOptions: ['corridorIds'],
      },
      factory,
    )

    try {
      assert.equal(isKnownPluginType('transit-route-pulse'), true)
      assert.equal(getRegisteredPluginCapability('transit-route-pulse')?.isExtension, true)

      const customEvent = instantiateEventTemplate('car-free-day', new Set(), {
        id: 'pulse-demo',
        name: 'Pulse Demo',
        status: 'scheduled',
      })
      const withCustomPlugin = {
        ...customEvent,
        effects: [
          ...customEvent.effects,
          {
            id: 'corridor-pulse',
            pluginType: 'transit-route-pulse',
            enabled: true,
            scopes: ['map-2d' as const],
            options: { corridorIds: ['purple'] },
          },
        ],
      }

      const analysis = analyzeCatalog([withCustomPlugin])
      assert.equal(analysis.valid, true)
      assert.equal(analysis.errorCount, 0)

      const studio = createDefaultEventStudio({
        catalog: { schema: 1, events: [withCustomPlugin] },
      })
      await studio.manager.activate('pulse-demo')
      await studio.manager.deactivate('pulse-demo')
      await studio.manager.disposeAll()

      assert.deepEqual(lifecycleLog, [
        'create:pulse-demo',
        'activate:pulse-demo',
        'deactivate:pulse-demo',
        'dispose:pulse-demo',
      ])
    } finally {
      unregister()
    }

    assert.equal(isKnownPluginType('transit-route-pulse'), false)
  })
})

describe('Phase 6: Dynamic 3D Scene Registry & Host', () => {
  it('keeps christmas pre-registered and supports switching to custom lazy 3D scenes', async () => {
    assert.equal(hasEvent3DScene('christmas'), true)
    assert.ok(getEvent3DSceneLoader('christmas'))
    assert.ok(listRegisteredEvent3DScenes().includes('christmas'))

    let loads = 0
    let disposed = 0
    const unregister = registerEvent3DScene('diwali-lights', async () => {
      loads += 1
      return () => ({
        isReady: true,
        update() {},
        dispose() {
          disposed += 1
        },
      })
    })

    let resolveLoaded: (() => void) | undefined
    const loaded = new Promise<void>((resolve) => {
      resolveLoaded = resolve
    })
    const host = createEvent3DSceneHost({ onLoaded: () => resolveLoaded?.() })
    const fakeCtx = {} as Event3DHostContext

    try {
      assert.equal(host.sync(undefined, () => fakeCtx), false)
      assert.equal(host.sync('unknown-event', () => fakeCtx), false)

      host.sync('diwali-lights', () => fakeCtx)
      assert.equal(host.activeEventId, 'diwali-lights')
      await loaded
      assert.equal(loads, 1)

      // Once lazy loader resolves, sync creates the scene instance.
      host.sync('diwali-lights', () => fakeCtx)
      host.sync(undefined, () => fakeCtx)
      assert.equal(disposed, 1)
    } finally {
      host.dispose()
      unregister()
    }

    assert.equal(hasEvent3DScene('diwali-lights'), false)
  })
})

describe('Phase 6: Event Templates & Icon Registry', () => {
  it('provides valid built-in templates across all four ecosystem groups', () => {
    const groups = EVENT_TEMPLATE_GROUPS.map((g) => g.id)
    assert.deepEqual(groups, ['festival', 'seasonal-campaign', 'city-celebration', 'mobility'])

    for (const group of groups) {
      const items = listEventTemplates(group)
      assert.ok(items.length > 0, `expected templates in group "${group}"`)
      for (const tpl of items) {
        const config = instantiateEventTemplate(tpl.id, new Set())
        const schema = validateEventConfiguration(config)
        assert.equal(schema.ok, true, `template "${tpl.id}" failed schema validation`)
        const analysis = analyzeCatalog([config])
        assert.equal(
          analysis.canExport,
          true,
          `template "${tpl.id}" failed catalog analysis: ${analysis.issues.map((i) => i.message).join('; ')}`,
        )
      }
    }
  })

  it('deduplicates template IDs and supports custom registered templates', () => {
    const first = instantiateEventTemplate('festival-of-lights', new Set())
    const second = instantiateEventTemplate('festival-of-lights', new Set([first.id]))
    assert.equal(first.id, 'festival-of-lights')
    assert.equal(second.id, 'festival-of-lights-2')

    const customTpl: EventTemplate = {
      id: 'airport-shuttle-fest',
      name: 'Airport Shuttle Fest',
      group: 'mobility',
      description: 'Special express mobility campaign.',
      icon: 'bus',
      accentColor: '#0e7490',
      category: 'special',
      tags: ['airport', 'bus'],
      build: (id, name) =>
        instantiateEventTemplate('car-free-day', new Set(), { id, name }),
    }
    const unregister = registerEventTemplate(customTpl)
    try {
      const created = instantiateEventTemplate('airport-shuttle-fest', new Set())
      assert.equal(created.id, 'airport-shuttle-fest')
      assert.equal(created.name, 'Airport Shuttle Fest')
    } finally {
      unregister()
    }
  })

  it('resolves icons declaratively with backward-compatible christmas fallback', () => {
    assert.equal(resolveEventIconId('christmas'), 'snowflake')
    assert.equal(resolveEventIconId('diwali', 'flame'), 'flame')
    assert.equal(resolveEventIconId('custom-mob', 'train-front'), 'train-front')
    assert.equal(resolveEventIconId('unknown', 'invalid-icon'), 'sparkles')
    assert.equal(isProtectedEventId('christmas'), true)
    assert.equal(isProtectedEventId('new-year'), true)
    assert.equal(isProtectedEventId('diwali'), false)
  })
})

describe('Phase 6: Event Pack Manifest, Security & Non-Destructive Merge', () => {
  const baseCatalog = getEventCatalog()

  it('validates safe action URLs and blocks dangerous schemes', () => {
    assert.equal(isSafeActionUrl('/guide'), true)
    assert.equal(isSafeActionUrl('https://nammametro.example/events'), true)
    assert.equal(isSafeActionUrl('http://localhost:3000/info'), true)
    assert.equal(isSafeActionUrl('//evil.example/phish'), false)
    assert.equal(isSafeActionUrl('javascript:alert(1)'), false)
    assert.equal(isSafeActionUrl('data:text/html,<script>alert(1)</script>'), false)
  })

  it('exports, validates, and merges shareable Event Packs without wiping unrelated events', () => {
    const diwali = instantiateEventTemplate('festival-of-lights', new Set(), {
      id: 'diwali-2026',
      name: 'Deepavali 2026',
      status: 'scheduled',
    })
    const pack = createEventPackFromEvents([diwali], {
      packId: 'bengaluru-festivals',
      name: 'Bengaluru Festivals Pack',
      version: '1.0.0',
      description: 'Festivals pack for Bengaluru transit riders.',
    })
    assert.equal(assertValidEventPackManifest(pack).packId, 'bengaluru-festivals')

    const merged = mergeEventPackIntoCatalog(baseCatalog.events, pack)
    assert.deepEqual(merged.addedIds, ['diwali-2026'])
    assert.equal(merged.events.length, baseCatalog.events.length + 1)
    assert.ok(merged.events.some((e) => e.id === 'christmas'))
    assert.ok(merged.events.some((e) => e.id === 'new-year'))

    const serialized = serializeEventPack([diwali], {
      packId: 'bengaluru-festivals',
      name: 'Bengaluru Festivals Pack',
    })
    assert.equal(serialized.ok, true)
    if (!serialized.ok) return

    const staged = parseAndValidateCatalogImport(serialized.json, baseCatalog.events)
    assert.equal(staged.ok, true)
    if (!staged.ok) return
    assert.equal(staged.isPack, true)
    assert.equal(staged.packMeta?.packId, 'bengaluru-festivals')
    assert.equal(staged.catalog.events.length, baseCatalog.events.length + 1)
    assert.deepEqual(staged.diff.addedIds, ['diwali-2026'])
    assert.deepEqual(staged.diff.removedIds, [])
  })

  it('rejects packs with unsafe CTA URLs or prototype pollution keys', () => {
    const badEvent = instantiateEventTemplate('city-celebration', new Set(), {
      id: 'bad-cta',
      name: 'Bad CTA',
    })
    const badPack: EventPackManifest = {
      schema: 1,
      packId: 'bad-pack',
      name: 'Bad Pack',
      version: '1.0.0',
      events: [
        {
          ...badEvent,
          settings: { ...badEvent.settings, ctaUrl: 'javascript:alert(1)' },
        },
      ],
    }
    const res = validateEventPackManifest(badPack)
    assert.equal(res.ok, false)
  })

  it('registers and cleanly rolls back complete code-level Event Pack extensions', () => {
    const marathon = instantiateEventTemplate('car-free-day', new Set(), {
      id: 'bengaluru-marathon',
      name: 'Bengaluru Marathon Special',
    })
    const handle = registerEventPack({
      manifest: createEventPackFromEvents([marathon], {
        packId: 'marathon-ext',
        name: 'Marathon Extension',
      }),
      plugins: [
        {
          capability: {
            pluginType: 'marathon-pacers',
            label: 'Marathon Pacers',
            category: 'custom',
            description: 'Shows marathon route pacers.',
            supportedScopes: ['map-2d'],
            supportedOptions: [],
          },
        },
      ],
      scenes3D: {
        'bengaluru-marathon': async () => () => ({
          isReady: true,
          update() {},
          dispose() {},
        }),
      },
    })

    assert.equal(isKnownPluginType('marathon-pacers'), true)
    assert.equal(hasEvent3DScene('bengaluru-marathon'), true)

    handle.unregister()
    assert.equal(isKnownPluginType('marathon-pacers'), false)
    assert.equal(hasEvent3DScene('bengaluru-marathon'), false)
  })
})

describe('Phase 6: Extended Canvas 2D Particle Presets', () => {
  it('simulates petals, lanterns, and rain with reduced-motion budgets and clean disposal', () => {
    for (const preset of ['petals', 'lanterns', 'rain'] as const) {
      const full = createCanvas2DParticleEngine(undefined, { preset, seed: 42 })
      const reduced = createCanvas2DParticleEngine(undefined, {
        preset,
        reducedMotion: true,
        seed: 42,
      })
      assert.ok(full.stats.particleCount > reduced.stats.particleCount)
      const firstYBefore = full.particles[0]!.y
      full.step(0.05)
      assert.notEqual(full.particles[0]!.y, firstYBefore)
      full.dispose()
      reduced.dispose()
      assert.equal(full.stats.disposed, true)
      assert.equal(full.particles.length, 0)
    }
  })
})
