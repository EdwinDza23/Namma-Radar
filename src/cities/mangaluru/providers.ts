import type { DataProvider } from '../types.ts'

/**
 * Mangaluru data providers.
 * IMPORTANT: No authorized public live GPS / GTFS-RT feed is available for Mangaluru today.
 * Live tracking MUST remain disabled until a verified, authorized feed is integrated.
 */
export const MANGALURU_PROVIDERS: readonly DataProvider[] = [
  {
    id: 'india-gtfs-mangaluru-bus',
    cityId: 'mangaluru',
    operatorIds: ['dk-private'],
    modes: ['bus'],
    kind: 'gtfs_static',
    access: 'public_bundled',
    name: 'Mangaluru Bus Static GTFS (Pending Verification)',
    endpoint: '/data/cities/mangaluru/bus/routes.json',
    format: 'packed_json',
    license: 'ODbL 1.0',
    attribution: 'reclaimchennai/India_GTFS (ODbL 1.0) — pending validation',
    isOfficial: false,
    isLiveSource: false,
    enabled: false,
    notes:
      'Dataset not yet downloaded, validated, or bundled in this repository. Will be enabled after Phase 5 GTFS integrity verification.',
  },
]
