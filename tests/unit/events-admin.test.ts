import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  analyzeCatalog,
  cloneEventCatalog,
  cloneEventConfig,
  computeUpcomingSchedule,
  createCustomEventTemplate,
  createDefaultParticleEffect,
  createIsolatedPreviewRuntime,
  getTimezoneOffsetString,
  joinIsoDateTime,
  localDateTimeToUtcMs,
  parseAndValidateCatalogImport,
  removeEventEffect,
  sampleSeasonalTimeline,
  serializeEventCatalog,
  splitIsoDateTime,
  updateEventStatus,
  upsertEventEffect,
  utcMsToLocalDateTime,
} from '../../src/events/admin/index.ts'
import {
  createDefaultEventStudio,
  getEventCatalog,
  resolveInitialEventOverrides,
  type EventConfiguration,
} from '../../src/events/index.ts'
import { createCanvas2DParticleEngine } from '../../src/events/plugins/index.ts'

describe('Events Studio Admin: Configuration & Timezone Helpers', () => {
  const catalog = getEventCatalog()
  const christmas = catalog.events.find((e) => e.id === 'christmas')!
  const newYear = catalog.events.find((e) => e.id === 'new-year')!

  it('deep-clones catalogs without mutating the repository singleton', () => {
    const draft = cloneEventCatalog(catalog.events)
    draft[0]!.name = 'Modified Christmas'
    assert.equal(getEventCatalog().events[0]!.name, 'Christmas Mode')
    assert.equal(draft[0]!.name, 'Modified Christmas')
  })

  it('converts Asia/Kolkata and UTC date/time fields accurately', () => {
    assert.equal(getTimezoneOffsetString('2026-12-25', '12:00:00', 'Asia/Kolkata'), '+05:30')
    assert.equal(getTimezoneOffsetString('2026-12-25', '12:00:00', 'UTC'), 'Z')

    const iso = joinIsoDateTime('2026-12-25', '18:30', 'Asia/Kolkata', '00:00:00')
    assert.equal(iso, '2026-12-25T18:30:00+05:30')
    assert.deepEqual(splitIsoDateTime(iso, '00:00:00'), {
      date: '2026-12-25',
      time: '18:30:00',
    })

    const utcMs = localDateTimeToUtcMs('2026-12-20', '00:00', 'Asia/Kolkata')
    assert.equal(utcMs, Date.parse('2026-12-19T18:30:00Z'))
    assert.deepEqual(utcMsToLocalDateTime(utcMs!, 'Asia/Kolkata'), {
      date: '2026-12-20',
      time: '00:00',
    })
  })

  it('creates valid unique draft templates and supports effect CRUD', () => {
    const ids = new Set(catalog.events.map((e) => e.id))
    const draft = createCustomEventTemplate(ids)
    assert.equal(ids.has(draft.id), false)
    assert.equal(draft.status, 'draft')

    const disabled = updateEventStatus(draft, 'disabled')
    assert.equal(disabled.status, 'disabled')

    const snow = createDefaultParticleEffect('snow', 2)
    const withSnow = upsertEventEffect(draft, snow)
    assert.ok(withSnow.effects.some((e) => e.id === 'snow-2d'))
    const withoutSnow = removeEventEffect(withSnow, 'snow-2d')
    assert.equal(withoutSnow.effects.some((e) => e.id === 'snow-2d'), false)

    const analysis = analyzeCatalog([...catalog.events, draft])
    assert.equal(analysis.valid, true)
    assert.equal(analysis.canExport, true)
  })
})

describe('Events Studio Admin: Schedule Validation & Conflict Detection', () => {
  const catalog = getEventCatalog()
  const christmas = catalog.events.find((e) => e.id === 'christmas')!
  const newYear = catalog.events.find((e) => e.id === 'new-year')!

  it('validates the default repository catalog cleanly with zero errors', () => {
    const analysis = analyzeCatalog(catalog.events)
    assert.equal(analysis.valid, true)
    assert.equal(analysis.canExport, true)
    assert.equal(analysis.errorCount, 0)
  })

  it('detects invalid timezone, invalid date range, missing recurrence dates, duplicate IDs, and unknown plugin references', () => {
    const badEvent: EventConfiguration = cloneEventConfig(christmas)
    badEvent.schedule.timezone = 'Not/A_Zone'
    badEvent.schedule.startDate = '2026-12-30T00:00:00Z'
    badEvent.schedule.endDate = '2026-12-01T00:00:00Z'
    badEvent.effects = [
      {
        id: 'ghost-fx',
        pluginType: 'does-not-exist',
        enabled: true,
        scopes: ['map-2d'],
      },
    ]

    const duplicate = cloneEventConfig(newYear)
    duplicate.id = christmas.id

    const missingRecurrence = cloneEventConfig(newYear)
    missingRecurrence.id = 'bad-recurrence'
    missingRecurrence.schedule.startDate = null
    missingRecurrence.schedule.recurrence = 'annual'

    const analysis = analyzeCatalog([badEvent, duplicate, missingRecurrence])
    assert.equal(analysis.valid, false)
    assert.equal(analysis.canExport, false)

    const categories = new Set(analysis.issues.map((i) => i.category))
    assert.ok(categories.has('timezone'))
    assert.ok(categories.has('schedule'))
    assert.ok(categories.has('duplicate-id'))
    assert.ok(categories.has('plugin'))
    assert.ok(categories.has('recurrence'))
  })

  it('detects exclusive-group overlaps and priority ties across cross-year windows', () => {
    const overlappingXmas = cloneEventConfig(christmas)
    overlappingXmas.schedule.endDate = '2027-01-01T23:59:59+05:30'
    overlappingXmas.priority = 110 // same as new-year

    const analysis = analyzeCatalog([overlappingXmas, newYear])
    assert.equal(analysis.valid, true)
    assert.equal(analysis.conflicts.length, 1)
    assert.equal(analysis.conflicts[0]!.exclusiveGroup, 'seasonal-theme')
    assert.equal(analysis.conflicts[0]!.isPriorityTie, true)
    assert.ok(analysis.issues.some((i) => i.category === 'priority'))
  })
})

describe('Events Studio Admin: Isolated Preview Runtime & Simulated Clock', () => {
  const catalog = getEventCatalog()

  it('evaluates simulated dates, timezones, and transitions without mutating system time', async () => {
    const realBefore = Date.now()
    const runtime = createIsolatedPreviewRuntime(catalog.events)

    // Dec 25 IST with simulateAuto=true activates Christmas
    const dec25 = runtime.evaluate({
      nowMs: Date.parse('2026-12-25T12:00:00+05:30'),
      simulateAuto: true,
    })
    assert.deepEqual(dec25.activeEventIds, ['christmas'])
    const snapsXmas = await runtime.syncManagerToSchedule(dec25)
    assert.equal(snapsXmas.find((s) => s.id === 'christmas')?.state, 'active')
    assert.notEqual(snapsXmas.find((s) => s.id === 'new-year')?.state, 'active')

    // Jan 1 2027 (cross-year New Year window) transitions to New Year
    const jan1 = runtime.evaluate({
      nowMs: Date.parse('2027-01-01T12:00:00+05:30'),
      simulateAuto: true,
    })
    assert.deepEqual(jan1.activeEventIds, ['new-year'])
    const snapsNy = await runtime.syncManagerToSchedule(jan1)
    assert.equal(snapsNy.find((s) => s.id === 'christmas')?.state, 'deactivated')
    assert.equal(snapsNy.find((s) => s.id === 'new-year')?.state, 'active')

    // Annual recurrence in future year 2031
    const ny2031 = runtime.evaluate({
      nowMs: Date.parse('2031-01-02T10:00:00+05:30'),
      simulateAuto: true,
    })
    assert.deepEqual(ny2031.activeEventIds, ['new-year'])

    await runtime.dispose()
    assert.ok(Date.now() >= realBefore)
  })

  it('computes upcoming schedule and seasonal timeline bands cleanly', () => {
    const fromMs = Date.parse('2026-12-15T12:00:00+05:30')
    const upcoming = computeUpcomingSchedule(catalog.events, fromMs)
    assert.equal(upcoming.length, 2)
    assert.equal(upcoming[0]!.eventId, 'christmas')
    assert.equal(upcoming[1]!.eventId, 'new-year')

    const samples = sampleSeasonalTimeline(
      catalog.events,
      Date.parse('2026-12-10T06:30:00Z'),
      40,
      { simulateAuto: true },
    )
    assert.equal(samples.length, 40)
    assert.ok(samples.some((s) => s.activeEventIds.includes('christmas')))
    assert.ok(samples.some((s) => s.activeEventIds.includes('new-year')))
  })
})

describe('Canvas 2D Particle Engine: Speed, Intensity & Duration Options', () => {
  it('applies speed, intensity, and durationSec options deterministically', () => {
    const slow = createCanvas2DParticleEngine(undefined, {
      preset: 'snow',
      seed: 99,
      maxParticles: 20,
      speed: 0.5,
      intensity: 0.6,
    })
    const fast = createCanvas2DParticleEngine(undefined, {
      preset: 'snow',
      seed: 99,
      maxParticles: 20,
      speed: 2.0,
      intensity: 1.5,
    })
    assert.ok(fast.particles[0]!.vy > slow.particles[0]!.vy)
    assert.ok(fast.particles[0]!.size > slow.particles[0]!.size)

    const fw = createCanvas2DParticleEngine(undefined, {
      preset: 'fireworks',
      seed: 7,
      maxParticles: 25,
      durationSec: 2.5,
    })
    assert.equal(fw.particles[0]!.maxLife, 2.5)

    slow.dispose()
    fast.dispose()
    fw.dispose()
  })
})

describe('Events Studio Admin: Configuration Export & Import', () => {
  const catalog = getEventCatalog()

  it('exports valid events.json consumable directly by createDefaultEventStudio()', () => {
    const exported = serializeEventCatalog(catalog.events)
    assert.equal(exported.ok, true)
    if (!exported.ok) return

    const reimported = parseAndValidateCatalogImport(exported.json, catalog.events)
    assert.equal(reimported.ok, true)
    if (!reimported.ok) return
    assert.equal(reimported.diff.addedIds.length, 0)
    assert.equal(reimported.diff.updatedIds.length, 0)
    assert.equal(reimported.diff.removedIds.length, 0)

    const studio = createDefaultEventStudio({ catalog: reimported.catalog })
    assert.equal(studio.manager.getState('christmas'), 'registered')
    assert.equal(studio.manager.getState('new-year'), 'registered')
  })

  it('rejects export and import of invalid catalogs', () => {
    const bad = cloneEventConfig(catalog.events[0]!)
    bad.schedule.timezone = 'Invalid/Zone'
    const badExport = serializeEventCatalog([bad])
    assert.equal(badExport.ok, false)

    const badJson = parseAndValidateCatalogImport('{not valid json', catalog.events)
    assert.equal(badJson.ok, false)

    const badPlugin = parseAndValidateCatalogImport(
      JSON.stringify({
        schema: 1,
        events: [
          {
            ...cloneEventConfig(catalog.events[0]!),
            effects: [
              { id: 'x', pluginType: 'unknown-plugin', enabled: true, scopes: ['map-2d'] },
            ],
          },
        ],
      }),
      catalog.events,
    )
    assert.equal(badPlugin.ok, false)
  })

  it('computes preview diff when importing valid updated catalog and preserves legacy overrides', () => {
    const modified = cloneEventCatalog(catalog.events)
    modified[0]!.name = 'Christmas Mode Updated'
    const extra = createCustomEventTemplate(new Set(modified.map((e) => e.id)))
    const incoming = JSON.stringify({ schema: 1, events: [...modified, extra] })

    const parsed = parseAndValidateCatalogImport(incoming, catalog.events)
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.deepEqual(parsed.diff.addedIds, [extra.id])
    assert.deepEqual(parsed.diff.updatedIds, ['christmas'])

    // Legacy ?christmas= URL parameter parsing remains intact.
    assert.equal(resolveInitialEventOverrides({ search: '?christmas=1' }).christmas, 'on')
  })
})
