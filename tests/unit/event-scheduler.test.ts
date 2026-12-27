import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createDefaultEventStudio,
  evaluateEventSchedule,
  getEventCatalog,
  isEventInScheduleWindow,
  resolveInitialEventOverrides,
  type EventConfiguration,
} from '../../src/events/index.ts'
import type { EventPluginFactory } from '../../src/events/plugins/plugin.types.ts'

function cloneEvent(
  base: EventConfiguration,
  overrides: Partial<EventConfiguration>,
): EventConfiguration {
  return {
    ...base,
    ...overrides,
    schedule: overrides.schedule ? { ...base.schedule, ...overrides.schedule } : base.schedule,
  }
}

describe('Event Scheduling Engine', () => {
  const catalog = getEventCatalog()
  const christmasBase = catalog.events.find((e) => e.id === 'christmas')!
  const newYearBase = catalog.events.find((e) => e.id === 'new-year')!

  it('evaluates Asia/Kolkata timezone boundaries accurately around midnight', () => {
    // 2026-12-19T18:29:59Z == 2026-12-19T23:59:59+05:30 (just before Christmas window)
    assert.equal(isEventInScheduleWindow(christmasBase, Date.parse('2026-12-19T18:29:59Z')), false)
    // 2026-12-19T18:30:00Z == 2026-12-20T00:00:00+05:30 (start of Christmas window)
    assert.equal(isEventInScheduleWindow(christmasBase, Date.parse('2026-12-19T18:30:00Z')), true)
    // 2026-12-30T18:29:59Z == 2026-12-30T23:59:59+05:30 (end of Christmas window)
    assert.equal(isEventInScheduleWindow(christmasBase, Date.parse('2026-12-30T18:29:59Z')), true)
    // 2026-12-30T18:30:00Z == 2026-12-31T00:00:00+05:30 (outside Christmas, inside New Year)
    assert.equal(isEventInScheduleWindow(christmasBase, Date.parse('2026-12-30T18:30:00Z')), false)
    assert.equal(isEventInScheduleWindow(newYearBase, Date.parse('2026-12-30T18:30:00Z')), true)
  })

  it('handles annual recurrence across year boundaries (Dec 31 -> Jan 2)', () => {
    // Future years must still match annual recurrence
    assert.equal(
      isEventInScheduleWindow(newYearBase, Date.parse('2028-12-31T10:00:00+05:30')),
      true,
    )
    assert.equal(
      isEventInScheduleWindow(newYearBase, Date.parse('2029-01-01T12:00:00+05:30')),
      true,
    )
    assert.equal(
      isEventInScheduleWindow(newYearBase, Date.parse('2029-01-02T23:59:59+05:30')),
      true,
    )
    assert.equal(
      isEventInScheduleWindow(newYearBase, Date.parse('2029-01-03T00:00:00+05:30')),
      false,
    )
    assert.equal(
      isEventInScheduleWindow(christmasBase, Date.parse('2030-12-25T12:00:00+05:30')),
      true,
    )
    assert.equal(
      isEventInScheduleWindow(christmasBase, Date.parse('2030-06-15T12:00:00+05:30')),
      false,
    )
  })

  it('respects manual, automatic, hybrid modes and user overrides', () => {
    const autoChristmas = cloneEvent(christmasBase, { activationMode: 'automatic' })
    const hybridNewYear = cloneEvent(newYearBase, { activationMode: 'hybrid' })

    // Dec 25: manual mode stays OFF without override
    const manualRes = evaluateEventSchedule([christmasBase, newYearBase], {
      now: Date.parse('2026-12-25T12:00:00+05:30'),
    })
    assert.deepEqual(manualRes.activeEventIds, [])
    assert.equal(manualRes.byId.get('christmas')?.inWindow, true)

    // Dec 25: automatic mode turns Christmas ON
    const autoRes = evaluateEventSchedule([autoChristmas, hybridNewYear], {
      now: Date.parse('2026-12-25T12:00:00+05:30'),
    })
    assert.deepEqual(autoRes.activeEventIds, ['christmas'])

    // Dec 25: explicit user opt-out overrides automatic window
    const optedOut = evaluateEventSchedule([autoChristmas, hybridNewYear], {
      now: Date.parse('2026-12-25T12:00:00+05:30'),
      overrides: { christmas: 'off' },
    })
    assert.deepEqual(optedOut.activeEventIds, [])

    // Dec 25: disabled status blocks activation even in window
    const disabled = evaluateEventSchedule(
      [cloneEvent(christmasBase, { status: 'disabled', activationMode: 'automatic' })],
      { now: Date.parse('2026-12-25T12:00:00+05:30') },
    )
    assert.deepEqual(disabled.activeEventIds, [])
  })

  it('resolves exclusiveGroup conflicts by manual override then priority then id', () => {
    const autoChristmas = cloneEvent(christmasBase, {
      activationMode: 'automatic',
      schedule: { ...christmasBase.schedule, endDate: '2027-01-01T23:59:59+05:30' },
    })
    const autoNewYear = cloneEvent(newYearBase, { activationMode: 'automatic' })

    // Overlap on Dec 31: New Year (priority 110) suppresses Christmas (priority 100)
    const overlap = evaluateEventSchedule([autoChristmas, autoNewYear], {
      now: Date.parse('2026-12-31T18:00:00+05:30'),
    })
    assert.deepEqual(overlap.activeEventIds, ['new-year'])
    assert.equal(overlap.byId.get('christmas')?.suppressedBy, 'new-year')

    // Explicit manual override for Christmas wins over automatic New Year
    const manualWin = evaluateEventSchedule([autoChristmas, autoNewYear], {
      now: Date.parse('2026-12-31T18:00:00+05:30'),
      overrides: { christmas: 'on' },
    })
    assert.deepEqual(manualWin.activeEventIds, ['christmas'])
    assert.equal(manualWin.byId.get('new-year')?.suppressedBy, 'christmas')
  })

  it('supports exact non-recurring date-only windows', () => {
    const civic = cloneEvent(newYearBase, {
      id: 'civic-day',
      exclusiveGroup: undefined,
      activationMode: 'automatic',
      schedule: {
        startDate: '2027-08-15',
        endDate: '2027-08-15',
        timezone: 'Asia/Kolkata',
        recurrence: 'none',
      },
    })
    assert.equal(isEventInScheduleWindow(civic, Date.parse('2027-08-14T18:29:59Z')), false)
    assert.equal(isEventInScheduleWindow(civic, Date.parse('2027-08-14T18:30:00Z')), true)
    assert.equal(isEventInScheduleWindow(civic, Date.parse('2027-08-15T18:29:59Z')), true)
    assert.equal(isEventInScheduleWindow(civic, Date.parse('2027-08-15T18:30:00Z')), false)
  })
})

describe('Events Studio Integration (Christmas + New Year)', () => {
  it('registers both events without initializing inactive effects and switches via plugins', async () => {
    const log: string[] = []
    const stubPlugin = (pluginType: string): EventPluginFactory => ({
      pluginType,
      supportedScopes: ['global', 'map-2d', 'ui-overlay'],
      create(context) {
        log.push(`create:${context.eventId}:${context.effect.id}`)
        return {
          activate() {
            log.push(`activate:${context.eventId}:${context.effect.id}`)
          },
          deactivate() {
            log.push(`deactivate:${context.eventId}:${context.effect.id}`)
          },
          dispose() {
            log.push(`dispose:${context.eventId}:${context.effect.id}`)
          },
        }
      },
    })

    const studio = createDefaultEventStudio({
      pluginOptions: {
        plugins: [
          stubPlugin('canvas-particles-2d'),
          stubPlugin('ui-greeting-banner'),
          stubPlugin('theme-tokens'),
        ],
      },
    })

    assert.equal(studio.manager.getState('christmas'), 'registered')
    assert.equal(studio.manager.getState('new-year'), 'registered')
    assert.equal(log.length, 0)

    await studio.manager.activate('christmas')
    assert.ok(log.includes('activate:christmas:snow-2d'))
    assert.ok(log.includes('activate:christmas:greeting-banner'))

    await studio.manager.deactivate('christmas')
    await studio.manager.activate('new-year')
    assert.ok(log.includes('deactivate:christmas:snow-2d'))
    assert.ok(log.includes('activate:new-year:fireworks-2d'))
    assert.ok(log.includes('activate:new-year:confetti-2d'))

    await studio.manager.disposeAll()
    assert.equal(studio.manager.getState('christmas'), 'disposed')
    assert.equal(studio.manager.getState('new-year'), 'disposed')
  })

  it('parses legacy ?christmas= and new ?new-year= / ?event= query overrides', () => {
    assert.equal(resolveInitialEventOverrides({ search: '?christmas=1' }).christmas, 'on')
    assert.equal(resolveInitialEventOverrides({ search: '?christmas=0' }).christmas, 'off')
    assert.equal(resolveInitialEventOverrides({ search: '?new-year=1' })['new-year'], 'on')
    const switched = resolveInitialEventOverrides({ search: '?christmas=1&event=new-year' })
    assert.equal(switched['new-year'], 'on')
    assert.equal(switched.christmas, 'off')
  })
})
