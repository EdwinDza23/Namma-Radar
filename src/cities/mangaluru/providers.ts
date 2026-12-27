import type { DataProvider } from '../types.ts'

/**
 * Mangaluru data providers.
 * IMPORTANT: No authorized public live GPS / GTFS-RT feed is available for Mangaluru today.
 * Live tracking MUST remain disabled until a verified, authorized feed is integrated.
 */
export const MANGALURU_PROVIDERS: readonly DataProvider[] = [
  {
    id: 'mangaluru-open-static-bus',
    cityId: 'mangaluru',
    operatorIds: ['dk-private'],
    modes: ['bus'],
    kind: 'gtfs_static',
    access: 'public_bundled',
    name: 'Mangaluru Bus Static Snapshot (MIT + ODbL)',
    endpoint: '/data/cities/mangaluru/bus/routes.json',
    format: 'packed_json',
    license: 'MIT + ODbL 1.0',
    attribution:
      'Routes: mrkushalsm/Mangalore-Bus-Routes (MIT) · Stops: © OpenStreetMap contributors (ODbL 1.0)',
    isOfficial: false,
    isLiveSource: false,
    enabled: true,
    lastVerifiedAt: '2026-12-27',
    notes:
      'Clean static snapshot (177 routes, 148 OSM-verified stops). Unlicensed Chalo/India_GTFS Mangaluru feed is intentionally excluded. No timetables, road-snapped shapes, or live GPS.',
  },
]
