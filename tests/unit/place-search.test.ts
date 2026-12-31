import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DEFAULT_BENGALURU_BIAS,
  clearRecentSearches,
  loadRecentSearches,
  mapNominatimItemToSuggestion,
  mapPhotonFeatureToSuggestion,
  mergeAndRankSuggestions,
  normalizePlaceSearchKey,
  removeRecentSearch,
  saveRecentSearch,
  splitHighlightParts,
  type PlaceSuggestion,
} from '../../src/core/search/place-search.ts'

describe('place-search', () => {
  it('normalizes Bangalore / Bengaluru aliases consistently', () => {
    assert.equal(normalizePlaceSearchKey('JP Nagar, Bangalore'), 'jp nagar bengaluru')
    assert.equal(normalizePlaceSearchKey('JP Nagar, Bengaluru Urban'), 'jp nagar bengaluru')
  })

  it('maps Photon features for JP Nagar phases with appropriate zoom levels', () => {
    const locality = mapPhotonFeatureToSuggestion(
      {
        geometry: { coordinates: [77.5855, 12.9063] },
        properties: {
          osm_id: 1,
          osm_type: 'R',
          osm_key: 'place',
          osm_value: 'suburb',
          name: 'JP Nagar',
          city: 'Bengaluru',
          state: 'Karnataka',
          countrycode: 'IN',
        },
      },
      'JP Nagar',
      DEFAULT_BENGALURU_BIAS,
    )
    assert.ok(locality)
    assert.equal(locality.kind, 'locality')
    assert.equal(locality.zoom, 14)
    assert.equal(locality.inActiveCity, true)
    assert.equal(locality.secondaryText, 'Bengaluru, Karnataka')

    const metro = mapPhotonFeatureToSuggestion(
      {
        geometry: { coordinates: [77.5731, 12.9073] },
        properties: {
          osm_id: 2,
          osm_type: 'N',
          osm_key: 'railway',
          osm_value: 'station',
          name: 'JP Nagar Metro Station',
          suburb: 'JP Nagar',
          city: 'Bengaluru',
          state: 'Karnataka',
          countrycode: 'IN',
        },
      },
      'JP Nagar',
      DEFAULT_BENGALURU_BIAS,
    )
    assert.ok(metro)
    assert.equal(metro.kind, 'metro_station')
    assert.equal(metro.zoom, 16)
  })

  it('filters out non-India results while allowing other Indian cities', () => {
    const foreign = mapPhotonFeatureToSuggestion(
      {
        geometry: { coordinates: [-74.006, 40.7128] },
        properties: { osm_id: 10, name: 'New York', countrycode: 'US' },
      },
      'New York',
      DEFAULT_BENGALURU_BIAS,
    )
    assert.equal(foreign, null)

    const mumbai = mapPhotonFeatureToSuggestion(
      {
        geometry: { coordinates: [72.8777, 19.076] },
        properties: {
          osm_id: 11,
          osm_key: 'place',
          osm_value: 'city',
          name: 'Mumbai',
          state: 'Maharashtra',
          countrycode: 'IN',
        },
      },
      'Mumbai',
      DEFAULT_BENGALURU_BIAS,
    )
    assert.ok(mumbai)
    assert.equal(mumbai.inActiveCity, false)
    assert.equal(mumbai.secondaryText, 'Maharashtra')
  })

  it('prioritizes Bengaluru matches over identically named places outside Bengaluru', () => {
    const outside: PlaceSuggestion = {
      id: 'photon:outside',
      kind: 'locality',
      source: 'photon',
      primaryText: 'Indiranagar',
      secondaryText: 'Nashik, Maharashtra',
      lat: 19.98,
      lon: 73.78,
      inActiveCity: false,
      rankScore: 0,
    }
    const local = mapPhotonFeatureToSuggestion(
      {
        geometry: { coordinates: [77.6408, 12.9784] },
        properties: {
          osm_id: 20,
          osm_key: 'place',
          osm_value: 'suburb',
          name: 'Indiranagar',
          city: 'Bengaluru',
          state: 'Karnataka',
          countrycode: 'IN',
        },
      },
      'Indiranagar',
      DEFAULT_BENGALURU_BIAS,
    )!
    const ranked = mergeAndRankSuggestions([[outside, local]], 5)
    assert.equal(ranked[0]?.id, local.id)
    assert.equal(ranked[1]?.id, outside.id)
  })

  it('deduplicates local metro station against nearby remote copy and keeps local', () => {
    const localStation: PlaceSuggestion = {
      id: 'local:metro_station:jpn',
      kind: 'metro_station',
      source: 'local',
      primaryText: 'JP Nagar',
      secondaryText: 'Green Line · Bengaluru',
      lat: 12.9073,
      lon: 77.5731,
      metroStationId: 'jpn',
      rankScore: -10,
    }
    const remoteCopy: PlaceSuggestion = {
      id: 'photon:n:999',
      kind: 'metro_station',
      source: 'photon',
      primaryText: 'JP Nagar Metro Station',
      secondaryText: 'Bengaluru, Karnataka',
      lat: 12.9075,
      lon: 77.5733,
      rankScore: 2,
    }
    const merged = mergeAndRankSuggestions([[localStation, remoteCopy]], 10)
    assert.equal(merged.length, 1)
    assert.equal(merged[0]?.source, 'local')
  })

  it('maps Nominatim fallback items cleanly', () => {
    const item = mapNominatimItemToSuggestion(
      {
        place_id: 42,
        osm_type: 'way',
        osm_id: 12345,
        lat: '12.9756',
        lon: '77.6066',
        name: 'MG Road',
        category: 'highway',
        type: 'primary',
        display_name: 'MG Road, Shanthala Nagar, Bengaluru, Karnataka, India',
        address: {
          road: 'MG Road',
          suburb: 'Shanthala Nagar',
          city: 'Bengaluru',
          state: 'Karnataka',
          country_code: 'in',
        },
      },
      'MG Road',
      DEFAULT_BENGALURU_BIAS,
    )
    assert.ok(item)
    assert.equal(item.kind, 'road')
    assert.equal(item.inActiveCity, true)
    assert.equal(item.source, 'nominatim')
  })

  it('splits highlight parts for query matching', () => {
    assert.deepEqual(splitHighlightParts('JP Nagar 6th Phase', 'jp nagar'), [
      { text: 'JP Nagar', match: true },
      { text: ' 6th Phase', match: false },
    ])
    assert.deepEqual(splitHighlightParts('Indiranagar', 'Koramangala'), [
      { text: 'Indiranagar', match: false },
    ])
  })

  it('keeps recent searches of one city out of another', () => {
    const items = new Map<string, string>()
    const localStorage = {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
      removeItem: (key: string) => items.delete(key),
    }
    const route = (id: string): PlaceSuggestion => ({
      id,
      kind: 'bus_route',
      source: 'local',
      primaryText: id,
      secondaryText: '',
      routeId: id,
    })
    const ids = (city: string) => loadRecentSearches(city).map((entry) => entry.id)
    Object.assign(globalThis, { window: { localStorage } })
    try {
      saveRecentSearch(route('500D'), 'Bengaluru')
      saveRecentSearch(route('1A'), 'Mangaluru')
      assert.deepEqual(ids('Bengaluru'), ['500D'])
      assert.deepEqual(ids('Mangaluru'), ['1A'])
      // Saved before the app had other cities
      assert.ok(items.has('namma-radar-recent-searches-v1'))

      removeRecentSearch('500D', 'Mangaluru')
      clearRecentSearches('Mangaluru')
      assert.deepEqual(ids('Bengaluru'), ['500D'])
      assert.deepEqual(ids('Mangaluru'), [])
    } finally {
      Reflect.deleteProperty(globalThis, 'window')
    }
  })
})
