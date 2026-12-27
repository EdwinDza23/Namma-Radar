import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  getCity,
  getCityBundle,
  getCityRegistryValidationIssues,
  getDefaultCity,
  isCityId,
  isSelectableCityId,
  listCities,
  listSelectableCities,
} from '../../src/cities/index.ts'
import {
  canTrackLiveBuses,
  getCityOperators,
  getCityProviders,
  getCityStorageKey,
  getDatasetAvailabilityStatus,
  getDatasetPath,
  getEnabledModes,
  getLiveBusProviders,
  isModeEnabledForCity,
  resolveCityConfig,
} from '../../src/cities/config-service.ts'
import { validateCityBundle, validateCityRegistry } from '../../src/cities/validation.ts'
import {
  classifyFreshness,
  makeCompositeKey,
  parseCompositeKey,
  resolveIsLiveSource,
} from '../../src/core/models/index.ts'

describe('City registry and configuration service', () => {
  it('passes strict validation for all registered cities with zero errors', () => {
    const issues = getCityRegistryValidationIssues()
    const errors = issues.filter((issue) => issue.severity === 'error')
    assert.deepEqual(errors, [])
  })

  it('registers Bengaluru, Mangaluru, and Mysuru with Bengaluru as default', () => {
    const allIds = listCities().map((city) => city.id)
    assert.deepEqual(allIds, ['bengaluru', 'mangaluru', 'mysuru'])
    assert.equal(getDefaultCity().id, 'bengaluru')
    assert.equal(isCityId('bengaluru'), true)
    assert.equal(isCityId('mangaluru'), true)
    assert.equal(isCityId('mysuru'), true)
    assert.equal(isCityId('chennai'), false)

    const selectableIds = listSelectableCities().map((city) => city.id)
    assert.deepEqual(selectableIds, ['bengaluru', 'mangaluru'])
    assert.equal(isSelectableCityId('bengaluru'), true)
    assert.equal(isSelectableCityId('mangaluru'), true)
    assert.equal(isSelectableCityId('mysuru'), false)
  })

  it('resolves default Bengaluru for missing, invalid, or planned city IDs', () => {
    const empty = resolveCityConfig(undefined)
    assert.equal(empty.city.id, 'bengaluru')
    assert.equal(empty.isFallback, false)

    const blank = resolveCityConfig('   ')
    assert.equal(blank.city.id, 'bengaluru')
    assert.equal(blank.isFallback, false)

    const unknown = resolveCityConfig('atlantis')
    assert.equal(unknown.city.id, 'bengaluru')
    assert.equal(unknown.isFallback, true)
    assert.equal(unknown.requestedCityId, 'atlantis')

    const planned = resolveCityConfig('mysuru')
    assert.equal(planned.city.id, 'bengaluru')
    assert.equal(planned.isFallback, true)
    assert.equal(planned.requestedCityId, 'mysuru')

    const mangaluru = resolveCityConfig('MANGALURU')
    assert.equal(mangaluru.city.id, 'mangaluru')
    assert.equal(mangaluru.isFallback, false)
  })

  it('configures Bengaluru with live BMTC bus, Namma Metro, and 3D city tiles', () => {
    const bengaluru = getCity('bengaluru')!
    assert.deepEqual(getEnabledModes('bengaluru'), ['bus', 'metro'])
    assert.equal(isModeEnabledForCity(bengaluru, 'bus'), true)
    assert.equal(isModeEnabledForCity(bengaluru, 'metro'), true)
    assert.equal(isModeEnabledForCity(bengaluru, 'ferry'), false)
    assert.equal(canTrackLiveBuses(bengaluru), true)
    assert.equal(getLiveBusProviders('bengaluru').length, 1)
    assert.equal(getDatasetPath(bengaluru, 'busRoutes'), '/data/bus/routes.json')
    assert.equal(getDatasetPath(bengaluru, 'metroNetwork'), '/data/metro/network.json')
    assert.equal(getDatasetPath(bengaluru, 'city3DTilesBase'), '/data/city')

    const busStatus = getDatasetAvailabilityStatus(bengaluru, 'bus')
    assert.deepEqual(busStatus, { staticAvailable: true, liveAvailable: true })
  })

  it('keeps Mangaluru bus-only and strictly static-only with no fabricated live tracking', () => {
    const mangaluru = getCity('mangaluru')!
    assert.deepEqual(getEnabledModes('mangaluru'), ['bus'])
    assert.equal(isModeEnabledForCity(mangaluru, 'bus'), true)
    assert.equal(isModeEnabledForCity(mangaluru, 'metro'), false)
    assert.equal(mangaluru.features.hasMetro, false)
    assert.equal(mangaluru.features.hasLiveBusTracking, false)
    assert.equal(mangaluru.features.has3DCityTiles, false)
    assert.equal(mangaluru.availability.busStatic, 'ready')
    assert.equal(mangaluru.availability.busRealtime, 'unavailable')
    assert.equal(canTrackLiveBuses(mangaluru), false)
    assert.deepEqual(getLiveBusProviders('mangaluru'), [])

    // Verified static bus paths are enabled; metro and 3D tiles remain unavailable.
    assert.equal(getDatasetPath(mangaluru, 'busRoutes'), '/data/cities/mangaluru/bus/routes.json')
    assert.equal(getDatasetPath(mangaluru, 'busStops'), '/data/cities/mangaluru/bus/stops.json')
    assert.equal(getDatasetPath(mangaluru, 'metroNetwork'), undefined)
    assert.equal(getDatasetPath(mangaluru, 'city3DTilesBase'), undefined)

    const busStatus = getDatasetAvailabilityStatus(mangaluru, 'bus')
    assert.equal(busStatus.staticAvailable, true)
    assert.equal(busStatus.liveAvailable, false)
    assert.equal(getDatasetAvailabilityStatus(mangaluru, 'metro').staticAvailable, false)

    const operators = getCityOperators('mangaluru')
    assert.deepEqual(
      operators.map((op) => op.id),
      ['dk-private', 'ksrtc-mangaluru'],
    )
    assert.equal(getCityOperators('mangaluru', { verifiedOnly: true }).length, 0)
    assert.equal(getCityProviders('mangaluru', { liveOnly: true }).length, 0)
    const staticProvider = getCityProviders('mangaluru', { enabledOnly: true })[0]
    assert.equal(staticProvider?.license, 'MIT + ODbL 1.0')
  })

  it('rejects invalid registry configurations such as live tracking without a provider', () => {
    const bengaluru = getCityBundle('bengaluru')!
    const fakeLiveBundle = {
      ...bengaluru,
      city: {
        ...bengaluru.city,
        id: 'test-city',
        isDefault: false,
      },
      providers: [],
      operators: bengaluru.operators.map((op) => ({ ...op, cityId: 'test-city' })),
    }
    const issues = validateCityBundle(fakeLiveBundle)
    assert.equal(
      issues.some((issue) => issue.severity === 'error' && issue.field === 'providers'),
      true,
    )

    const dupIssues = validateCityRegistry([bengaluru, bengaluru])
    assert.equal(
      dupIssues.some((issue) => issue.message.includes('Duplicate city ID')),
      true,
    )
  })

  it('creates collision-free composite keys and enforces honest live provenance', () => {
    const k1 = makeCompositeKey('bengaluru', 'bmtc', '101')
    const k2 = makeCompositeKey('mangaluru', 'dk-private', '101')
    const k3 = makeCompositeKey('mangaluru', 'ksrtc-mangaluru', '101')
    assert.notEqual(k1, k2)
    assert.notEqual(k2, k3)
    assert.deepEqual(parseCompositeKey(k1), {
      cityId: 'bengaluru',
      operatorId: 'bmtc',
      entityId: '101',
    })
    assert.equal(parseCompositeKey('invalid'), undefined)

    assert.equal(resolveIsLiveSource(true, 'LIVE'), true)
    assert.equal(resolveIsLiveSource(false, 'LIVE'), false)
    assert.equal(resolveIsLiveSource(true, 'SCHEDULED'), false)
    assert.equal(resolveIsLiveSource(false, 'UNAVAILABLE'), false)

    assert.equal(classifyFreshness(30), 'live')
    assert.equal(classifyFreshness(120), 'delayed')
    assert.equal(classifyFreshness(250), 'stale')
    assert.equal(classifyFreshness(-120), 'unknown')

    assert.equal(
      getCityStorageKey('mangaluru', 'last-mode'),
      'namma-radar:v1:mangaluru:last-mode',
    )
  })
})
