import type { DataProvider } from '../types.ts'
import { DEFAULT_REST_JSON_MAPPING } from '../../data/providers/adapter-factory.ts'
import type { RestJsonFieldMapping } from '../../data/providers/rest-json-provider.ts'
import { MANGALURU_PROXY_ENV_VARS, MANGALURU_PROXY_ROUTES } from './proxy-contract.ts'

/**
 * Mangaluru active data providers.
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
    transport: 'static',
    auth: { type: 'none' },
    enabled: true,
    lastVerifiedAt: '2026-12-27',
    notes:
      'Clean static snapshot (177 routes, 148 OSM-verified stops). Unlicensed Chalo/India_GTFS Mangaluru feed is intentionally excluded. No timetables, road-snapped shapes, or live GPS.',
  },
]

/**
 * Disabled adapter contract templates prepared for future authorized Mangaluru live feeds.
 * Kept strictly `enabled: false` with empty endpoints until formal authorization and backend
 * proxy credentials are provisioned. Never issues network requests or fabricates GPS data.
 */
export const MANGALURU_FUTURE_PROVIDER_CONTRACTS: readonly DataProvider[] = [
  {
    id: 'mangaluru-mscl-iccc-rt-pending',
    cityId: 'mangaluru',
    operatorIds: ['dk-private'],
    modes: ['bus'],
    kind: 'authorized_custom_api',
    access: 'partner_restricted',
    name: 'MSCL ICCC / ITMS Live Bus Feed (Pending Authorization)',
    endpoint: '',
    format: 'json',
    attribution: 'Mangaluru Smart City Limited (authorization pending)',
    isOfficial: true,
    isLiveSource: true,
    transport: 'polling',
    auth: {
      type: 'backend_proxy',
      envKeyHint: MANGALURU_PROXY_ENV_VARS.mscl.apiKey,
      proxyPath: '',
    },
    pollIntervalMs: 30_000,
    staleAfterMs: 240_000,
    freshThresholdMs: 90_000,
    delayedThresholdMs: 180_000,
    timeoutMs: 12_000,
    maxRetries: 2,
    rateLimitMinIntervalMs: 10_000,
    enabled: false,
    notes: `Requires official MSCL ICCC API agreement and backend proxy at ${MANGALURU_PROXY_ROUTES.mscl} (sanitized via sanitizeUpstreamVehicleForProxy) before enabling.`,
  },
  {
    id: 'mangaluru-ksrtc-rt-pending',
    cityId: 'mangaluru',
    operatorIds: ['ksrtc-mangaluru'],
    modes: ['bus'],
    kind: 'gtfs_rt_vehicle_positions',
    access: 'partner_restricted',
    name: 'KSRTC Mangaluru Division GTFS-RT (Pending Authorization)',
    endpoint: '',
    format: 'protobuf',
    attribution: 'KSRTC Karnataka (authorization pending)',
    isOfficial: true,
    isLiveSource: true,
    transport: 'polling',
    auth: {
      type: 'backend_proxy',
      envKeyHint: MANGALURU_PROXY_ENV_VARS.ksrtc.token,
      proxyPath: '',
    },
    pollIntervalMs: 30_000,
    staleAfterMs: 240_000,
    freshThresholdMs: 90_000,
    delayedThresholdMs: 180_000,
    timeoutMs: 12_000,
    maxRetries: 2,
    rateLimitMinIntervalMs: 10_000,
    enabled: false,
    notes: `Requires authorized KSRTC feed access, backend proxy at ${MANGALURU_PROXY_ROUTES.ksrtc}, and verified urban Mangaluru route mapping.`,
  },
  {
    id: 'mangaluru-chalo-partner-pending',
    cityId: 'mangaluru',
    operatorIds: ['dk-private'],
    modes: ['bus'],
    kind: 'authorized_custom_api',
    access: 'api_key_required',
    name: 'Chalo Partner Feed (Pending Authorization)',
    endpoint: '',
    format: 'json',
    attribution: 'Chalo (partner license pending)',
    isOfficial: false,
    isLiveSource: true,
    transport: 'polling',
    auth: {
      type: 'backend_proxy',
      envKeyHint: MANGALURU_PROXY_ENV_VARS.chalo.apiKey,
      proxyPath: '',
    },
    pollIntervalMs: 30_000,
    staleAfterMs: 240_000,
    freshThresholdMs: 90_000,
    delayedThresholdMs: 180_000,
    timeoutMs: 12_000,
    maxRetries: 2,
    rateLimitMinIntervalMs: 10_000,
    enabled: false,
    notes: `No public API available; public consumer tracking was suspended in Mangaluru. Future authorized partner proxy route: ${MANGALURU_PROXY_ROUTES.chalo}. Do not reverse-engineer.`,
  },
]

/**
 * Declarative REST/JSON field mappings ready for `useCityTracking({ providerMappings })`
 * once any authorized Mangaluru proxy returns `MangaluruNormalizedProxyPayload`.
 */
export const MANGALURU_PROVIDER_REST_MAPPINGS: Readonly<Record<string, RestJsonFieldMapping>> = {
  'mangaluru-mscl-iccc-rt-pending': DEFAULT_REST_JSON_MAPPING,
  'mangaluru-chalo-partner-pending': DEFAULT_REST_JSON_MAPPING,
}
