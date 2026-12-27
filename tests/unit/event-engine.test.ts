import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import {
  DuplicateEventError,
  EventSchemaValidationError,
  InvalidEventDefinitionError,
  InvalidLifecycleTransitionError,
  assertLifecycleTransition,
  assertValidEventCatalog,
  assertValidEventConfiguration,
  canTransitionLifecycle,
  createCleanupScope,
  createEventManager,
  createEventRegistry,
  eventMatchesScope,
  isValidEventId,
  sortEventsByPriority,
  validateEventCatalog,
  validateEventConfiguration,
  type EventConfiguration,
  type EventDefinition,
  type EventManagerError,
  type EventRuntimeSnapshot,
} from '../../src/events/index.ts'

function createSampleConfig(overrides: Partial<EventConfiguration> = {}): EventConfiguration {
  return {
    schema: 1,
    id: 'sample-festival',
    name: 'Sample Festival',
    description: 'Unit test event configuration',
    version: '1.0.0',
    category: 'festival',
    status: 'scheduled',
    activationMode: 'manual',
    priority: 50,
    scopes: ['map-2d', 'ui-overlay'],
    schedule: {
      startDate: '2026-11-01T00:00:00+05:30',
      endDate: '2026-11-05T23:59:59+05:30',
      timezone: 'Asia/Kolkata',
      recurrence: 'annual',
    },
    effects: [
      {
        id: 'lights-2d',
        pluginType: 'sample-overlay',
        enabled: true,
        scopes: ['map-2d'],
        options: { density: 0.5 },
      },
    ],
    animation: {
      enabled: true,
      respectReducedMotion: true,
      fpsLimit: 60,
    },
    sound: {
      enabled: false,
      defaultMuted: true,
      volume: 0.5,
      fadeInMs: 800,
      loop: false,
      tracks: [],
    },
    theme: {
      enabled: true,
      className: 'is-sample',
      tokens: { '--accent': '#ff9900' },
    },
    settings: { featureFlag: true },
    tags: ['test'],
    ...overrides,
  }
}

function createSampleDefinition(
  id: string,
  hooks: EventDefinition['lifecycle'] = {},
  overrides: Partial<Omit<EventDefinition, 'id' | 'lifecycle'>> = {},
): EventDefinition {
  return {
    id,
    metadata: {
      name: `Event ${id}`,
      version: '1.0.0',
      category: 'festival',
      supportedScopes: ['map-2d', 'ui-overlay'],
      ...overrides.metadata,
    },
    defaultConfig: overrides.defaultConfig,
    lifecycle: hooks,
  }
}

const delay = (ms: number) => new Promise<void>((resolveDelay) => setTimeout(resolveDelay, ms))

describe('Event Registry', () => {
  it('registers, retrieves, filters, and unregisters events', () => {
    const registry = createEventRegistry()
    const registered: string[] = []
    const defA = createSampleDefinition(
      'diwali-lights',
      { register: ({ eventId }) => void registered.push(eventId) },
      {
        metadata: {
          name: 'Diwali',
          version: '1.0.0',
          category: 'festival',
          supportedScopes: ['map-2d', 'metro-3d'],
        },
      },
    )
    const defB = createSampleDefinition(
      'winter-snow',
      {},
      {
        metadata: {
          name: 'Winter',
          version: '1.0.0',
          category: 'seasonal',
          supportedScopes: ['bus-3d'],
        },
      },
    )

    registry.register(defA)
    registry.register(defB)

    assert.equal(registry.size, 2)
    assert.equal(registry.has('diwali-lights'), true)
    assert.equal(registry.has('missing'), false)
    assert.equal(registry.get('diwali-lights'), defA)
    assert.deepEqual(registry.listIds(), ['diwali-lights', 'winter-snow'])
    assert.deepEqual(
      registry.listByCategory('festival').map((e) => e.id),
      ['diwali-lights'],
    )
    assert.deepEqual(
      registry.listByScope('bus-3d').map((e) => e.id),
      ['winter-snow'],
    )
    assert.deepEqual(registered, ['diwali-lights'])

    assert.equal(registry.unregister('winter-snow'), true)
    assert.equal(registry.unregister('winter-snow'), false)
    assert.equal(registry.size, 1)

    registry.clear()
    assert.equal(registry.size, 0)
  })

  it('prevents duplicate registrations and rolls back failed register hooks', () => {
    const registry = createEventRegistry()
    const def = createSampleDefinition('ugadi')
    registry.register(def)

    assert.throws(() => registry.register(def), DuplicateEventError)
    assert.equal(registry.size, 1)

    const failingDef = createSampleDefinition('broken-register', {
      register: () => {
        throw new Error('register hook boom')
      },
    })
    assert.throws(() => registry.register(failingDef), /register hook boom/)
    assert.equal(registry.has('broken-register'), false)
    assert.equal(registry.size, 1)
  })

  it('rejects malformed event definitions and invalid ids', () => {
    const registry = createEventRegistry()
    assert.equal(isValidEventId('christmas'), true)
    assert.equal(isValidEventId('new-year-2027'), true)
    assert.equal(isValidEventId('Christmas'), false)
    assert.equal(isValidEventId('bad id'), false)
    assert.equal(isValidEventId('-leading'), false)

    assert.throws(
      () => registry.register(createSampleDefinition('BadId')),
      InvalidEventDefinitionError,
    )
    assert.throws(
      () =>
        registry.register(
          createSampleDefinition(
            'empty-scopes',
            {},
            {
              metadata: {
                name: 'Empty',
                version: '1.0.0',
                category: 'custom',
                supportedScopes: [],
              },
            },
          ),
        ),
      InvalidEventDefinitionError,
    )
    assert.throws(
      () =>
        registry.register(
          createSampleDefinition(
            'mismatch-id',
            {},
            {
              defaultConfig: createSampleConfig({ id: 'other-id' }),
            },
          ),
        ),
      InvalidEventDefinitionError,
    )
  })
})

describe('Event Configuration Schema', () => {
  it('validates the repository events.json catalog strictly', () => {
    const raw = JSON.parse(readFileSync(resolve('src/events/configuration/events.json'), 'utf8'))
    const result = validateEventCatalog(raw)
    assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.errors))
    const catalog = assertValidEventCatalog(raw)
    assert.equal(catalog.schema, 1)
    assert.equal(catalog.events.length, 2)
    const christmas = catalog.events.find((e) => e.id === 'christmas')!
    assert.equal(christmas.status, 'scheduled')
    assert.equal(christmas.activationMode, 'manual')
    assert.equal(christmas.schedule.timezone, 'Asia/Kolkata')
    assert.equal(christmas.sound.tracks.length, 3)
    const newYear = catalog.events.find((e) => e.id === 'new-year')!
    assert.equal(newYear.status, 'scheduled')
    assert.equal(newYear.priority, 110)
    assert.equal(newYear.exclusiveGroup, 'seasonal-theme')
  })

  it('rejects invalid dates, timezones, volume, duplicate ids, and unknown scopes', () => {
    const bad = createSampleConfig({
      id: 'INVALID ID',
      version: 'v1',
      scopes: ['map-2d', 'map-2d', 'unknown-scope' as never],
      priority: 1.5,
      schedule: {
        startDate: '2026-12-30T00:00:00Z',
        endDate: '2026-12-01T00:00:00Z',
        timezone: 'Mars/Olympus_Mons',
        recurrence: 'annual',
      },
      sound: {
        enabled: true,
        defaultMuted: true,
        volume: 1.5,
        tracks: [
          { id: 't1', title: 'A', src: '/a.mp3' },
          { id: 't1', title: '', src: '' },
        ],
      },
    })
    const result = validateEventConfiguration(bad)
    assert.equal(result.ok, false)
    if (!result.ok) {
      const paths = result.errors.map((e) => e.path)
      assert.ok(paths.includes('$.id'))
      assert.ok(paths.includes('$.version'))
      assert.ok(paths.includes('$.priority'))
      assert.ok(paths.includes('$.schedule.endDate'))
      assert.ok(paths.includes('$.schedule.timezone'))
      assert.ok(paths.includes('$.sound.volume'))
      assert.ok(paths.includes('$.sound.tracks[1].id'))
      assert.ok(paths.includes('$.sound.tracks[1].title'))
      assert.ok(paths.includes('$.sound.tracks[1].src'))
      assert.ok(paths.some((p) => p.startsWith('$.scopes[')))
    }
    assert.throws(() => assertValidEventConfiguration(bad), EventSchemaValidationError)

    const dupCatalog = validateEventCatalog({
      schema: 1,
      events: [createSampleConfig({ id: 'dup-ev' }), createSampleConfig({ id: 'dup-ev' })],
    })
    assert.equal(dupCatalog.ok, false)
    if (!dupCatalog.ok) {
      assert.equal(dupCatalog.errors[0]?.path, '$.events[1].id')
    }
  })

  it('provides scope matching and priority sorting helpers', () => {
    const high = createSampleConfig({ id: 'high', priority: 100, scopes: ['global'] })
    const mid = createSampleConfig({ id: 'mid', priority: 50, scopes: ['metro-3d'] })
    const low = createSampleConfig({ id: 'low', priority: 50, scopes: ['map-2d'] })

    assert.equal(eventMatchesScope(high, 'audio'), true)
    assert.equal(eventMatchesScope(mid, 'metro-3d'), true)
    assert.equal(eventMatchesScope(mid, 'bus-3d'), false)
    assert.deepEqual(
      sortEventsByPriority([mid, low, high]).map((e) => e.id),
      ['high', 'low', 'mid'],
    )
  })
})

describe('Event Lifecycle & Cleanup Helpers', () => {
  it('enforces valid lifecycle state transitions', () => {
    assert.equal(canTransitionLifecycle('registered', 'initializing'), true)
    assert.equal(canTransitionLifecycle('registered', 'active'), false)
    assert.equal(canTransitionLifecycle('disposed', 'initializing'), false)
    assert.throws(
      () => assertLifecycleTransition('ev', 'disposed', 'active'),
      InvalidLifecycleTransitionError,
    )
  })

  it('runs cleanup callbacks in LIFO order even when one throws', async () => {
    const order: string[] = []
    const scope = createCleanupScope()
    scope.add(() => void order.push('first'))
    scope.add(() => {
      order.push('second-throws')
      throw new Error('cleanup failure')
    })
    scope.add(async () => {
      await delay(5)
      order.push('third-async')
    })

    const errors = await scope.runAll()
    assert.deepEqual(order, ['third-async', 'second-throws', 'first'])
    assert.equal(errors.length, 1)
    assert.equal(scope.size, 0)
  })
})

describe('Event Manager', () => {
  it('runs full async lifecycle cleanly without initializing on register', async () => {
    const calls: string[] = []
    const transitions: string[] = []
    const manager = createEventManager({
      reducedMotion: () => true,
      onStateChange: (snapshot: EventRuntimeSnapshot) =>
        void transitions.push(`${snapshot.id}:${snapshot.state}`),
    })

    manager.register(
      createSampleDefinition('lantern-night', {
        register: () => void calls.push('register'),
        initialize: async ({ reducedMotion, registerCleanup }) => {
          assert.equal(reducedMotion, true)
          await delay(5)
          calls.push('init')
          registerCleanup(() => void calls.push('init-cleanup'))
        },
        activate: async ({ signal, registerCleanup }) => {
          await delay(5)
          calls.push('activate')
          signal.addEventListener('abort', () => calls.push('activation-aborted'))
          registerCleanup(async () => {
            await delay(2)
            calls.push('activation-cleanup')
          })
        },
        deactivate: async () => {
          calls.push('deactivate')
        },
        dispose: async () => {
          calls.push('dispose')
        },
      }),
      createSampleConfig({ id: 'lantern-night', status: 'scheduled' }),
    )

    assert.equal(manager.getState('lantern-night'), 'registered')
    assert.deepEqual(calls, ['register'])

    const initRes = await manager.initialize('lantern-night')
    assert.equal(initRes.ok, true)
    assert.equal(initRes.state, 'initialized')

    const actRes = await manager.activate('lantern-night')
    assert.equal(actRes.ok, true)
    assert.equal(actRes.state, 'active')
    assert.equal(manager.getActiveEvents().length, 1)

    const deactRes = await manager.deactivate('lantern-night')
    assert.equal(deactRes.ok, true)
    assert.equal(deactRes.state, 'deactivated')
    assert.equal(manager.getActiveEvents().length, 0)

    const dispRes = await manager.dispose('lantern-night')
    assert.equal(dispRes.ok, true)
    assert.equal(dispRes.state, 'disposed')

    assert.deepEqual(calls, [
      'register',
      'init',
      'activate',
      'activation-aborted',
      'deactivate',
      'activation-cleanup',
      'dispose',
      'init-cleanup',
    ])
    assert.ok(transitions.includes('lantern-night:active'))
    assert.equal(transitions.at(-1), 'lantern-night:disposed')
  })

  it('prevents duplicate initialization and activation under repeated and concurrent calls', async () => {
    let initRuns = 0
    let activateRuns = 0
    let activeTimers = 0
    const manager = createEventManager()

    manager.register(
      createSampleDefinition('snow-demo', {
        initialize: async () => {
          await delay(10)
          initRuns += 1
        },
        activate: async ({ registerCleanup }) => {
          await delay(10)
          activateRuns += 1
          activeTimers += 1
          registerCleanup(() => {
            activeTimers -= 1
          })
        },
      }),
      createSampleConfig({ id: 'snow-demo' }),
    )

    const [a, b, c] = await Promise.all([
      manager.activate('snow-demo'),
      manager.activate('snow-demo'),
      manager.initialize('snow-demo'),
    ])
    assert.equal(a.ok, true)
    assert.equal(b.ok, true)
    assert.equal(c.ok, true)
    assert.equal(initRuns, 1)
    assert.equal(activateRuns, 1)
    assert.equal(activeTimers, 1)

    const secondInit = await manager.initialize('snow-demo')
    assert.equal(secondInit.skipped, true)
    const secondAct = await manager.activate('snow-demo')
    assert.equal(secondAct.skipped, true)
    assert.equal(initRuns, 1)
    assert.equal(activateRuns, 1)

    await manager.deactivate('snow-demo')
    assert.equal(activeTimers, 0)

    // Re-activating after deactivation reuses the existing initialization.
    await manager.activate('snow-demo')
    assert.equal(initRuns, 1)
    assert.equal(activateRuns, 2)
    assert.equal(activeTimers, 1)

    await manager.dispose('snow-demo')
    assert.equal(activeTimers, 0)
  })

  it('isolates initialization and activation failures and cleans up partial resources', async () => {
    const errors: EventManagerError[] = []
    let cleaned = false
    const manager = createEventManager({ onError: (error) => void errors.push(error) })

    manager.register(
      createSampleDefinition('broken-init', {
        initialize: async ({ registerCleanup }) => {
          registerCleanup(() => {
            cleaned = true
          })
          throw new Error('shader compile failed')
        },
      }),
      createSampleConfig({ id: 'broken-init' }),
    )
    manager.register(
      createSampleDefinition('healthy-event', {
        activate: async () => {},
      }),
      createSampleConfig({ id: 'healthy-event' }),
    )

    const failedInit = await manager.initialize('broken-init')
    assert.equal(failedInit.ok, false)
    assert.equal(failedInit.state, 'failed')
    assert.equal(cleaned, true)
    assert.equal(errors.length, 1)
    assert.equal(errors[0]?.eventId, 'broken-init')
    assert.equal(errors[0]?.phase, 'initialize')
    assert.match(errors[0]?.message ?? '', /shader compile failed/)

    // Unrelated event still activates cleanly.
    const healthyRes = await manager.activate('healthy-event')
    assert.equal(healthyRes.ok, true)
    assert.equal(healthyRes.state, 'active')
    assert.deepEqual(
      manager.getActiveEvents().map((e) => e.id),
      ['healthy-event'],
    )

    // Missing event returns safe non-throwing result.
    const missing = await manager.activate('does-not-exist')
    assert.equal(missing.ok, false)
    assert.equal(missing.state, undefined)

    await manager.disposeAll()
    assert.equal(manager.getState('broken-init'), 'disposed')
    assert.equal(manager.getState('healthy-event'), 'disposed')
  })

  it('refuses to initialize disabled or archived events unless forced', async () => {
    let initRuns = 0
    const manager = createEventManager()
    manager.register(
      createSampleDefinition('disabled-ev', {
        initialize: () => {
          initRuns += 1
        },
      }),
      createSampleConfig({ id: 'disabled-ev', status: 'disabled' }),
    )

    const blocked = await manager.activate('disabled-ev')
    assert.equal(blocked.ok, false)
    assert.equal(blocked.skipped, true)
    assert.equal(initRuns, 0)
    assert.equal(manager.getState('disabled-ev'), 'registered')

    const forced = await manager.activate('disabled-ev', { force: true })
    assert.equal(forced.ok, true)
    assert.equal(initRuns, 1)
    assert.equal(manager.getState('disabled-ev'), 'active')
  })

  it('deactivates automatically before disposing an active event and blocks reactivation after dispose', async () => {
    const order: string[] = []
    const manager = createEventManager()
    manager.register(
      createSampleDefinition('auto-deact', {
        activate: ({ registerCleanup }) => {
          order.push('activate')
          registerCleanup(() => void order.push('act-cleanup'))
        },
        deactivate: () => void order.push('deactivate'),
        dispose: () => void order.push('dispose'),
      }),
      createSampleConfig({ id: 'auto-deact' }),
    )

    await manager.activate('auto-deact')
    await manager.dispose('auto-deact')
    assert.deepEqual(order, ['activate', 'deactivate', 'act-cleanup', 'dispose'])

    const retry = await manager.activate('auto-deact')
    assert.equal(retry.ok, false)
    assert.equal(retry.state, 'disposed')

    const secondDispose = await manager.dispose('auto-deact')
    assert.equal(secondDispose.ok, true)
    assert.equal(secondDispose.skipped, true)
  })
})
