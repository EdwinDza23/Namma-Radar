import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  MAX_IMPORT_BYTES,
  analyzeCatalog,
  cloneEventCatalog,
  cloneEventConfig,
  createCustomEventTemplate,
  createIsolatedPreviewRuntime,
  parseAndValidateCatalogImport,
  serializeEventCatalog,
} from '../../src/events/admin/index.ts'
import {
  createDefaultEventStudio,
  getEventCatalog,
  resolveInitialEventOverrides,
  type EventCatalogConfig,
  type EventConfiguration,
} from '../../src/events/index.ts'
import type { EventPluginFactory } from '../../src/events/plugins/plugin.types.ts'

describe('Phase 5: Custom Event End-to-End Integration', () => {
  const baseCatalog = getEventCatalog()

  it('registers exported custom events automatically in createDefaultEventStudio()', async () => {
    const activated: string[] = []
    const stubPlugin = (pluginType: string): EventPluginFactory => ({
      pluginType,
      supportedScopes: ['global', 'map-2d', 'ui-overlay'],
      create(context) {
        return {
          activate() {
            activated.push(`${context.eventId}:${context.effect.id}`)
          },
          dispose() {},
        }
      },
    })

    const custom = createCustomEventTemplate(new Set(baseCatalog.events.map((e) => e.id)))
    custom.id = 'diwali-special'
    custom.name = 'Diwali Special'
    custom.status = 'scheduled'

    const catalog: EventCatalogConfig = {
      schema: 1,
      events: [...cloneEventCatalog(baseCatalog.events), custom],
    }

    const studio = createDefaultEventStudio({
      catalog,
      pluginOptions: {
        plugins: [
          stubPlugin('canvas-particles-2d'),
          stubPlugin('ui-greeting-banner'),
          stubPlugin('theme-tokens'),
        ],
      },
    })

    assert.equal(studio.manager.getState('diwali-special'), 'registered')
    assert.equal(activated.length, 0)

    const res = await studio.manager.activate('diwali-special')
    assert.equal(res.ok, true)
    assert.equal(studio.manager.getState('diwali-special'), 'active')
    assert.ok(activated.some((entry) => entry.startsWith('diwali-special:')))

    await studio.manager.disposeAll()
    assert.equal(studio.manager.getState('diwali-special'), 'disposed')
  })

  it('resolves generic ?event=<custom-id> and ?event=none overrides while blocking unsafe keys', () => {
    const customOverride = resolveInitialEventOverrides({
      search: '?christmas=1&event=diwali-special',
    })
    assert.equal(customOverride['diwali-special'], 'on')
    assert.equal(customOverride.christmas, 'off')

    const noneOverride = resolveInitialEventOverrides({
      search: '?christmas=1&new-year=1&event=none',
    })
    assert.equal(noneOverride.christmas, 'off')
    assert.equal(noneOverride['new-year'], 'off')

    const unsafeOverride = resolveInitialEventOverrides({
      search: '?event=__proto__',
    })
    assert.equal(Object.hasOwn(unsafeOverride, '__proto__'), false)
  })
})

describe('Phase 5: Preview Runtime Cleanup & Stress Reliability', () => {
  const baseCatalog = getEventCatalog()

  it('unregisters stale event IDs when drafts are renamed or removed', async () => {
    const events = cloneEventCatalog(baseCatalog.events)
    const runtime = createIsolatedPreviewRuntime(events)
    assert.equal(runtime.registry.has('christmas'), true)
    assert.equal(runtime.registry.has('new-year'), true)

    const renamed = cloneEventConfig(events[1]!)
    renamed.id = 'new-year-2027'
    runtime.syncCatalog([events[0]!, renamed])

    assert.equal(runtime.registry.has('new-year'), false)
    assert.equal(runtime.registry.has('new-year-2027'), true)

    runtime.syncCatalog([events[0]!])
    assert.equal(runtime.registry.has('new-year-2027'), false)
    assert.equal(runtime.registry.size, 1)

    await runtime.dispose()
  })

  it('handles rapid sequential activation/deactivation cycles without throwing or leaking state', async () => {
    const studio = createDefaultEventStudio()
    for (let i = 0; i < 8; i++) {
      await Promise.all([
        studio.manager.activate('christmas'),
        studio.manager.activate('new-year'),
      ])
      await Promise.all([
        studio.manager.deactivate('christmas'),
        studio.manager.deactivate('new-year'),
      ])
    }
    assert.equal(studio.manager.getActiveEvents().length, 0)
    await studio.manager.disposeAll()
    assert.equal(studio.manager.getState('christmas'), 'disposed')
    assert.equal(studio.manager.getState('new-year'), 'disposed')
  })
})

describe('Phase 5: Security, Validation & Export Hardening', () => {
  const baseCatalog = getEventCatalog()

  it('rejects empty, oversized, and prototype-polluted JSON imports', () => {
    const empty = parseAndValidateCatalogImport('   ', baseCatalog.events)
    assert.equal(empty.ok, false)

    const huge = '{"schema":1,"events":[' + ' '.repeat(MAX_IMPORT_BYTES) + ']}'
    const oversized = parseAndValidateCatalogImport(huge, baseCatalog.events)
    assert.equal(oversized.ok, false)

    const polluted =
      '{"schema":1,"events":[{"schema":1,"id":"x","name":"X","version":"1.0.0","category":"custom","status":"draft","activationMode":"manual","priority":1,"scopes":["map-2d"],"schedule":{"startDate":null,"endDate":null,"timezone":"UTC","recurrence":"none"},"effects":[],"animation":{"enabled":true,"respectReducedMotion":true},"sound":{"enabled":false,"defaultMuted":true,"volume":0,"tracks":[]},"theme":{"enabled":false},"settings":{"__proto__":{"polluted":true}}}]}'
    const protoRes = parseAndValidateCatalogImport(polluted, baseCatalog.events)
    assert.equal(protoRes.ok, false)
    if (!protoRes.ok) {
      assert.match(protoRes.errors.join(' '), /prototype/i)
    }
  })

  it('flags empty catalogs, particle budget warnings, FPS limits, and unsafe audio URLs', () => {
    const emptyAnalysis = analyzeCatalog([])
    assert.equal(emptyAnalysis.warningCount > 0, true)

    const bad: EventConfiguration = cloneEventConfig(baseCatalog.events[0]!)
    bad.animation.fpsLimit = 120
    bad.effects = [
      {
        id: 'weird-snow',
        pluginType: 'canvas-particles-2d',
        enabled: true,
        scopes: ['map-2d'],
        options: {
          preset: 'snow',
          maxParticles: 10,
          reducedParticles: 50,
          speed: -2,
          intensity: 0,
        },
      },
    ]
    bad.sound = {
      enabled: true,
      defaultMuted: true,
      volume: 0.4,
      tracks: [{ id: 'bad', title: 'Bad', src: 'javascript:alert(1)' }],
    }

    const analysis = analyzeCatalog([bad])
    assert.equal(analysis.valid, false)
    assert.equal(analysis.canExport, false)
    assert.ok(analysis.issues.some((i) => i.path.includes('reducedParticles')))
    assert.ok(analysis.issues.some((i) => i.path.includes('speed')))
    assert.ok(analysis.issues.some((i) => i.path.includes('intensity')))
    assert.ok(analysis.issues.some((i) => i.path.includes('fpsLimit')))
    assert.ok(analysis.issues.some((i) => i.severity === 'error' && i.path.includes('tracks[0].src')))
  })

  it('reuses precomputed CatalogAnalysis cleanly during export serialization', () => {
    const precomputed = analyzeCatalog(baseCatalog.events)
    const exported = serializeEventCatalog(baseCatalog.events, precomputed)
    assert.equal(exported.ok, true)
    if (!exported.ok) return
    assert.equal(exported.analysis, precomputed)
    const reparsed = JSON.parse(exported.json) as EventCatalogConfig
    assert.equal(reparsed.schema, 1)
    assert.equal(reparsed.events.length, baseCatalog.events.length)
  })
})
