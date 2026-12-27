import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildCitySearch, resolveCityFromSearch } from '../../src/cities/url-sync.ts'
import { CityCacheManager } from '../../src/data/cache.ts'
import {
  createEmptyTransientState,
  isCityAndModeResponseCurrent,
  isCityResponseCurrent,
  switchCitySessionState,
  type CitySessionState,
} from '../../src/core/transport-mode.ts'

describe('City URL sync, epoch isolation, and cache partitioning', () => {
  it('synchronizes ?city=<id> while preserving default Bengaluru root URLs and unrelated params', () => {
    assert.equal(resolveCityFromSearch('').cityId, 'bengaluru')
    assert.equal(resolveCityFromSearch('').isFallback, false)

    const mng = resolveCityFromSearch('?city=mangaluru')
    assert.equal(mng.cityId, 'mangaluru')
    assert.equal(mng.isFallback, false)

    const invalid = resolveCityFromSearch('?city=unknown-city')
    assert.equal(invalid.cityId, 'bengaluru')
    assert.equal(invalid.isFallback, true)
    assert.equal(invalid.requestedCityId, 'unknown-city')

    const planned = resolveCityFromSearch('?city=mysuru')
    assert.equal(planned.cityId, 'bengaluru')
    assert.equal(planned.isFallback, true)

    assert.equal(buildCitySearch('', 'bengaluru'), '')
    assert.equal(buildCitySearch('?city=mangaluru', 'bengaluru'), '')
    assert.equal(buildCitySearch('?admin=events&city=mangaluru', 'bengaluru'), '?admin=events')
    assert.equal(buildCitySearch('?admin=events', 'mangaluru'), '?admin=events&city=mangaluru')
  })

  it('increments cityEpoch and clears transient state while preserving global preferences', () => {
    const initial: CitySessionState<{ themeMode: 'dark'; sidebarCollapsed: boolean }> = {
      cityId: 'bengaluru',
      cityEpoch: 0,
      mode: 'metro',
      modeEpoch: 3,
      preferences: { themeMode: 'dark', sidebarCollapsed: true },
      transient: {
        ...createEmptyTransientState(),
        bmtc: {
          ...createEmptyTransientState().bmtc,
          query: '500D',
          selectedVehicleId: 'KA01-9999',
        },
        metro: {
          ...createEmptyTransientState().metro,
          selectedStationId: 'majestic',
        },
      },
    }

    // Same-city switch is a no-op
    assert.equal(switchCitySessionState(initial, 'bengaluru', 'bmtc'), initial)

    const switched = switchCitySessionState(initial, 'mangaluru', 'bmtc')
    assert.equal(switched.cityId, 'mangaluru')
    assert.equal(switched.cityEpoch, 1)
    assert.equal(switched.mode, 'bmtc')
    assert.equal(switched.modeEpoch, 4)
    assert.deepEqual(switched.preferences, initial.preferences)
    assert.deepEqual(switched.transient, createEmptyTransientState())

    assert.equal(isCityResponseCurrent('bengaluru', 0, switched.cityId, switched.cityEpoch), false)
    assert.equal(isCityResponseCurrent('mangaluru', 1, switched.cityId, switched.cityEpoch), true)
    assert.equal(
      isCityAndModeResponseCurrent(
        'bengaluru',
        0,
        'metro',
        3,
        switched.cityId,
        switched.cityEpoch,
        switched.mode,
        switched.modeEpoch,
      ),
      false,
    )
    assert.equal(
      isCityAndModeResponseCurrent(
        'mangaluru',
        1,
        'bmtc',
        4,
        switched.cityId,
        switched.cityEpoch,
        switched.mode,
        switched.modeEpoch,
      ),
      true,
    )
  })

  it('isolates cached entries strictly by cityId and drops stale in-flight writes after clearCity', async () => {
    const cache = new CityCacheManager()
    cache.set('bengaluru', 'routes', ['500D', '335E'])
    cache.set('mangaluru', 'routes', ['1A', '15'])

    assert.deepEqual(cache.get('bengaluru', 'routes'), ['500D', '335E'])
    assert.deepEqual(cache.get('mangaluru', 'routes'), ['1A', '15'])

    cache.clearCity('bengaluru')
    assert.equal(cache.has('bengaluru', 'routes'), false)
    assert.deepEqual(cache.get('mangaluru', 'routes'), ['1A', '15'])

    let calls = 0
    const [first, second] = await Promise.all([
      cache.getOrLoad('mangaluru', 'stops', async () => {
        calls += 1
        await new Promise((resolve) => setTimeout(resolve, 10))
        return ['State Bank', 'Hampankatta']
      }),
      cache.getOrLoad('mangaluru', 'stops', async () => {
        calls += 1
        return ['should-not-run']
      }),
    ])
    assert.equal(calls, 1)
    assert.deepEqual(first, ['State Bank', 'Hampankatta'])
    assert.deepEqual(second, ['State Bank', 'Hampankatta'])

    // Simulate city switch mid-flight: stale promise resolves after clearCity and must not cache.
    let resolveStale!: (value: string[]) => void
    const stalePromise = cache.getOrLoad(
      'bengaluru',
      'shapes',
      () => new Promise<string[]>((resolve) => (resolveStale = resolve)),
    )
    cache.clearCity('bengaluru')
    resolveStale(['stale-bengaluru-shape'])
    await stalePromise
    assert.equal(cache.has('bengaluru', 'shapes'), false)

    const stats = cache.getStats()
    assert.equal(stats.cityCount, 1)
    assert.equal(stats.entriesByCity.mangaluru, 2)

    cache.clearAll()
    assert.equal(cache.getStats().totalEntries, 0)
  })
})
