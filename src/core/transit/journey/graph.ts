import { distanceMeters, isValidGeoPoint } from '../../geo.ts'
import {
  makeCompositeKey,
  type City,
  type CityId,
  type OperatorId,
  type ProviderMetadata,
  type TransitMode,
  type TransitOperator,
} from '../../models/index.ts'
import { decodePolyline } from '../../polyline.ts'
import {
  DEFAULT_MAX_WALK_METERS,
  DEFAULT_TRANSFER_WALK_METERS,
  WALK_SPEED_MPS,
  type JourneyFareLegInput,
  type JourneyFareLegResult,
  type JourneyGraphPattern,
  type JourneyGraphRoute,
  type JourneyGraphStats,
  type JourneyHistoricalSpeed,
  type JourneyLiveRouteInfo,
  type JourneyStopNode,
  type JourneyTransferRule,
  type JourneyWalkEdge,
} from './types.ts'

export interface JourneyNetworkInput {
  city: City
  /** Version/checksum string used to key and invalidate cached routing graphs. */
  datasetVersion: string
  operators: readonly TransitOperator[]
  nodes: readonly JourneyStopNode[]
  routes: readonly JourneyGraphRoute[]
  patterns: readonly JourneyGraphPattern[]
  /** Optional encoded polylines or decoded `[lon, lat][]` coordinates keyed by `shapeId`. */
  shapes?: Readonly<Record<string, string | readonly [number, number][]>>
  /** Optional official transfer rules (e.g. GTFS `transfers.txt`). */
  transferRules?: readonly JourneyTransferRule[]
  /** Optional live route telemetry keyed by `routeId` (only when authorized live tracking exists). */
  liveRoutes?: ReadonlyMap<string, JourneyLiveRouteInfo>
  /** Optional documented historical speeds keyed by mode (never fabricate!). */
  historicalSpeeds?: Partial<Record<TransitMode, JourneyHistoricalSpeed>>
  /** Optional callback to resolve verified fare for a transit leg. */
  resolveLegFare?: (input: JourneyFareLegInput) => JourneyFareLegResult
  /** Unmapped stop names known to be missing coordinates (disclosed honestly to users). */
  unmappedStopNames?: readonly string[]
  /** City/dataset-level data quality disclosures. */
  limitations?: readonly string[]
  /** Maximum walking transfer radius in metres when building the graph. */
  maxTransferWalkMeters?: number
  /** Whether the city has verified timetables/schedules for its modes. */
  scheduleModes?: readonly TransitMode[]
  /** Optional pre-computed shape decoder override. */
  hasRoadShapes?: boolean
  /** Skip building spatial walking transfer edges (used for lightweight stop-search graphs). */
  skipWalkEdges?: boolean
}

export interface NodePatternOccurrence {
  patternId: string
  stopIndex: number
}

export interface JourneyGraph {
  readonly cityId: CityId
  readonly timezone: string
  readonly datasetVersion: string
  readonly enabledModes: readonly TransitMode[]
  readonly scheduleModes: ReadonlySet<TransitMode>
  readonly operatorsById: ReadonlyMap<OperatorId, TransitOperator>
  readonly nodesByKey: ReadonlyMap<string, JourneyStopNode>
  /** Maps raw stop/station ID to matching composite keys (may have >1 if operators overlap). */
  readonly nodeKeysById: ReadonlyMap<string, readonly string[]>
  readonly searchableNodes: readonly JourneyStopNode[]
  readonly routesById: ReadonlyMap<string, JourneyGraphRoute>
  readonly patternsById: ReadonlyMap<string, JourneyGraphPattern>
  readonly patternOccurrencesByNodeKey: ReadonlyMap<string, readonly NodePatternOccurrence[]>
  readonly walkEdgesByFromKey: ReadonlyMap<string, readonly JourneyWalkEdge[]>
  readonly officialTransfersByPair: ReadonlyMap<string, JourneyTransferRule>
  readonly shapes: Readonly<Record<string, string | readonly [number, number][]>>
  readonly liveRoutes: ReadonlyMap<string, JourneyLiveRouteInfo>
  readonly historicalSpeeds: Partial<Record<TransitMode, JourneyHistoricalSpeed>>
  readonly resolveLegFare?: (input: JourneyFareLegInput) => JourneyFareLegResult
  readonly unmappedStopNames: readonly string[]
  readonly limitations: readonly string[]
  readonly maxTransferWalkMeters: number
  readonly hasRoadShapes: boolean
  readonly stats: JourneyGraphStats
}

function searchKey(text: string): string {
  return text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/** Builds a spatial grid cell key (~550m cells at equator/low latitudes). */
function gridKey(lat: number, lon: number, cellDeg: number): string {
  return `${Math.floor(lat / cellDeg)},${Math.floor(lon / cellDeg)}`
}

/**
 * Decodes and caches shape polylines lazily so graph construction stays lightweight
 * even on networks with thousands of route shapes.
 */
export function resolvePatternShapeCoordinates(
  graph: JourneyGraph,
  shapeId: string | undefined,
): [number, number][] | undefined {
  if (!shapeId) return undefined
  const raw = graph.shapes[shapeId]
  if (!raw) return undefined
  if (typeof raw === 'string') {
    if (!raw) return undefined
    const decoded = decodePolyline(raw)
    return decoded.length >= 2 ? decoded : undefined
  }
  return raw.length >= 2 ? raw.map(([lon, lat]) => [lon, lat]) : undefined
}

/**
 * Builds a composite-keyed, spatial-indexed, city-scoped journey routing graph.
 *
 * Guarantees:
 * - Every pattern occurrence references a real stop present in `nodesByKey`.
 * - Every walking transfer edge is bounded by `maxTransferWalkMeters` or an explicit
 *   official transfer rule (e.g. GTFS `transfers.txt` with `transferType !== 3`).
 * - Spatial grid indexing avoids quadratic `O(N²)` scans across large bus networks.
 */
export function buildJourneyGraph(input: JourneyNetworkInput): JourneyGraph {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const maxTransferWalkMeters = input.maxTransferWalkMeters ?? DEFAULT_TRANSFER_WALK_METERS
  const operatorsById = new Map<OperatorId, TransitOperator>(
    input.operators.map((op) => [op.id, op]),
  )

  const nodesByKey = new Map<string, JourneyStopNode>()
  const nodeKeysByIdMutable = new Map<string, string[]>()
  const searchableNodes: JourneyStopNode[] = []

  for (const node of input.nodes) {
    if (node.cityId !== input.city.id) continue
    if (!node.isConnected || !isValidGeoPoint({ lat: node.lat, lon: node.lon })) continue
    nodesByKey.set(node.key, node)
    const keys = nodeKeysByIdMutable.get(node.id) ?? []
    if (!keys.includes(node.key)) keys.push(node.key)
    nodeKeysByIdMutable.set(node.id, keys)
    searchableNodes.push(node)
  }

  const routesById = new Map<string, JourneyGraphRoute>()
  const modesPresent = new Set<TransitMode>()
  for (const route of input.routes) {
    if (route.cityId !== input.city.id || !route.isJourneyEnabled) continue
    routesById.set(route.id, route)
    modesPresent.add(route.mode)
  }

  const patternsById = new Map<string, JourneyGraphPattern>()
  const occMutable = new Map<string, NodePatternOccurrence[]>()

  for (const pattern of input.patterns) {
    if (pattern.cityId !== input.city.id) continue
    if (!routesById.has(pattern.routeId)) continue
    if (pattern.stopKeys.length < 2 || pattern.stopKeys.length !== pattern.stopIds.length) continue

    // Validate that every stop key in the pattern exists in the verified node map.
    let valid = true
    for (const stopKey of pattern.stopKeys) {
      if (!nodesByKey.has(stopKey)) {
        valid = false
        break
      }
    }
    if (!valid) continue

    patternsById.set(pattern.id, pattern)
    for (let i = 0; i < pattern.stopKeys.length; i++) {
      const stopKey = pattern.stopKeys[i]!
      const list = occMutable.get(stopKey) ?? []
      list.push({ patternId: pattern.id, stopIndex: i })
      occMutable.set(stopKey, list)
    }
  }

  // Official transfer rules lookup.
  const officialTransfersByPair = new Map<string, JourneyTransferRule>()
  const forbiddenPairs = new Set<string>()
  for (const rule of input.transferRules ?? []) {
    const pairKey = `${rule.fromNodeKey}->${rule.toNodeKey}`
    if (rule.transferType === 3) {
      forbiddenPairs.add(pairKey)
      continue
    }
    if (nodesByKey.has(rule.fromNodeKey) && nodesByKey.has(rule.toNodeKey)) {
      officialTransfersByPair.set(pairKey, rule)
    }
  }

  const walkEdgesMutable = new Map<string, JourneyWalkEdge[]>()
  let walkEdgeCount = 0

  const addWalkEdge = (edge: JourneyWalkEdge) => {
    const list = walkEdgesMutable.get(edge.fromNodeKey) ?? []
    const existingIdx = list.findIndex((item) => item.toNodeKey === edge.toNodeKey)
    if (existingIdx >= 0) {
      if (edge.isOfficialTransfer && !list[existingIdx]!.isOfficialTransfer) {
        list[existingIdx] = edge
      }
      return
    }
    list.push(edge)
    walkEdgesMutable.set(edge.fromNodeKey, list)
    walkEdgeCount++
  }

  // Add spatial proximity walking edges (skipped when building lightweight autocomplete-only graphs).
  if (!input.skipWalkEdges) {
    // Build spatial grid for fast nearby walking transfer edge discovery.
    // 1 deg lat ~= 111,195 m, so cell size covers maxTransferWalkMeters with safe neighbor scan.
    const cellDeg = Math.max(0.0025, maxTransferWalkMeters / 90_000)
    const grid = new Map<string, JourneyStopNode[]>()
    for (const node of searchableNodes) {
      const key = gridKey(node.lat, node.lon, cellDeg)
      const bucket = grid.get(key) ?? []
      bucket.push(node)
      grid.set(key, bucket)
    }

    // Add official transfers first (even if slightly above default radius or same station).
    for (const rule of officialTransfersByPair.values()) {
      const from = nodesByKey.get(rule.fromNodeKey)!
      const to = nodesByKey.get(rule.toNodeKey)!
      const dist = from.key === to.key ? 0 : distanceMeters(from.lat, from.lon, to.lat, to.lon)
      const durationSec =
        rule.minTransferTimeSec && rule.minTransferTimeSec > 0
          ? rule.minTransferTimeSec
          : Math.max(60, Math.round(dist / WALK_SPEED_MPS))
      addWalkEdge({
        fromNodeKey: from.key,
        toNodeKey: to.key,
        distanceMeters: dist,
        durationSec,
        isOfficialTransfer: true,
        minTransferTimeSec: rule.minTransferTimeSec,
        sourceLabel: rule.sourceLabel,
      })
    }

    // Add spatial proximity walking edges (supports bus-to-bus, bus-to-metro, metro-to-bus, cross-operator).
    for (const from of searchableNodes) {
      const cLat = Math.floor(from.lat / cellDeg)
      const cLon = Math.floor(from.lon / cellDeg)
      const candidates: JourneyWalkEdge[] = []

      for (let dLat = -1; dLat <= 1; dLat++) {
        for (let dLon = -1; dLon <= 1; dLon++) {
          const neighbors = grid.get(`${cLat + dLat},${cLon + dLon}`)
          if (!neighbors) continue
          for (const to of neighbors) {
            if (to.key === from.key) continue
            const pairKey = `${from.key}->${to.key}`
            if (forbiddenPairs.has(pairKey)) continue
            const dist = distanceMeters(from.lat, from.lon, to.lat, to.lon)
            if (dist > maxTransferWalkMeters) continue
            const isCrossMode = from.modes.some((m) => !to.modes.includes(m))
            // Avoid ultra-dense same-mode edges far away; keep nearby bus stops and all cross-mode links.
            const limit = isCrossMode ? maxTransferWalkMeters : Math.min(maxTransferWalkMeters, 400)
            if (dist > limit) continue
            candidates.push({
              fromNodeKey: from.key,
              toNodeKey: to.key,
              distanceMeters: dist,
              durationSec: Math.max(30, Math.round(dist / WALK_SPEED_MPS)),
              isOfficialTransfer: false,
            })
          }
        }
      }

      // Cap edges per node (prioritizing cross-mode interchanges and closest stops) to bound search branching.
      candidates.sort((a, b) => {
        const aNode = nodesByKey.get(a.toNodeKey)!
        const bNode = nodesByKey.get(b.toNodeKey)!
        const aCross = from.modes.some((m) => !aNode.modes.includes(m)) ? 0 : 1
        const bCross = from.modes.some((m) => !bNode.modes.includes(m)) ? 0 : 1
        return aCross - bCross || a.distanceMeters - b.distanceMeters
      })
      const crossMode = candidates.filter((c) => {
        const toNode = nodesByKey.get(c.toNodeKey)!
        return from.modes.some((m) => !toNode.modes.includes(m))
      })
      const sameMode = candidates.filter((c) => {
        const toNode = nodesByKey.get(c.toNodeKey)!
        return !from.modes.some((m) => !toNode.modes.includes(m))
      })
      for (const edge of [...crossMode.slice(0, 6), ...sameMode.slice(0, 8)]) {
        addWalkEdge(edge)
      }
    }
  }

  const finishedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const stats: JourneyGraphStats = {
    cityId: input.city.id,
    datasetVersion: input.datasetVersion,
    nodeCount: searchableNodes.length,
    routeCount: routesById.size,
    patternCount: patternsById.size,
    walkEdgeCount,
    modes: [...modesPresent],
    builtAtMs: Date.now(),
    buildMs: Math.max(0, finishedAt - startedAt),
  }

  return {
    cityId: input.city.id,
    timezone: input.city.timezone,
    datasetVersion: input.datasetVersion,
    enabledModes: input.city.enabledModes,
    scheduleModes: new Set(input.scheduleModes ?? []),
    operatorsById,
    nodesByKey,
    nodeKeysById: nodeKeysByIdMutable,
    searchableNodes,
    routesById,
    patternsById,
    patternOccurrencesByNodeKey: occMutable,
    walkEdgesByFromKey: walkEdgesMutable,
    officialTransfersByPair,
    shapes: input.shapes ?? {},
    liveRoutes: input.liveRoutes ?? new Map(),
    historicalSpeeds: input.historicalSpeeds ?? {},
    resolveLegFare: input.resolveLegFare,
    unmappedStopNames: input.unmappedStopNames ?? [],
    limitations: input.limitations ?? [],
    maxTransferWalkMeters,
    hasRoadShapes: input.hasRoadShapes ?? Object.keys(input.shapes ?? {}).length > 0,
    stats,
  }
}

/**
 * Searches verified stops, stations, and places in the active city graph.
 * Prefix matches lead, followed by interchange stations and highest-connectivity nodes.
 */
export function searchJourneyNodes(
  graph: JourneyGraph,
  query: string,
  options?: {
    allowedModes?: readonly TransitMode[]
    excludeNodeKeys?: ReadonlySet<string>
    limit?: number
    includeUnmapped?: boolean
  },
): JourneyStopNode[] {
  const limit = options?.limit ?? 12
  const allowedSet = options?.allowedModes?.length ? new Set(options.allowedModes) : undefined
  const exclude = options?.excludeNodeKeys
  const words = query.split(/\s+/).map(searchKey).filter(Boolean)
  const fullKey = words.join('')

  const starting: JourneyStopNode[] = []
  const containing: JourneyStopNode[] = []

  for (const node of graph.searchableNodes) {
    if (exclude?.has(node.key)) continue
    if (allowedSet && !node.modes.some((m) => allowedSet.has(m))) continue
    const key = searchKey(node.name)
    if (fullKey && !key.includes(fullKey) && !words.every((w) => key.includes(w))) continue
    if (!fullKey || key.startsWith(fullKey)) starting.push(node)
    else containing.push(node)
  }

  const rank = (a: JourneyStopNode, b: JourneyStopNode) => {
    const aInter = a.isInterchange ? 0 : 1
    const bInter = b.isInterchange ? 0 : 1
    const aStation = a.kind === 'station' ? 0 : 1
    const bStation = b.kind === 'station' ? 0 : 1
    return (
      aInter - bInter ||
      aStation - bStation ||
      b.routeIds.length - a.routeIds.length ||
      a.name.localeCompare(b.name)
    )
  }

  const matches = [...starting.sort(rank), ...containing.sort(rank)].slice(0, limit)

  if (options?.includeUnmapped && fullKey && matches.length < limit) {
    for (const name of graph.unmappedStopNames) {
      if (matches.length >= limit) break
      const key = searchKey(name)
      if (!key.includes(fullKey) && !words.every((w) => key.includes(w))) continue
      matches.push({
        key: makeCompositeKey(graph.cityId, 'unmapped', key || name),
        id: `unmapped:${name}`,
        cityId: graph.cityId,
        operatorIds: [],
        modes: [],
        name,
        lat: 0,
        lon: 0,
        routeIds: [],
        isInterchange: false,
        kind: 'place',
        isConnected: false,
        unmappedReason: 'No verified stop coordinates are available in the static dataset.',
      })
    }
  }

  return matches
}

/** Finds connected graph nodes within `maxWalkMeters` of a coordinate point. */
export function findNearbyJourneyNodes(
  graph: JourneyGraph,
  lat: number,
  lon: number,
  maxWalkMeters = DEFAULT_MAX_WALK_METERS,
  allowedModes?: readonly TransitMode[],
  limit = 6,
): Array<{ node: JourneyStopNode; distanceMeters: number }> {
  if (!isValidGeoPoint({ lat, lon })) return []
  const allowedSet = allowedModes?.length ? new Set(allowedModes) : undefined
  const found: Array<{ node: JourneyStopNode; distanceMeters: number }> = []
  for (const node of graph.searchableNodes) {
    if (allowedSet && !node.modes.some((m) => allowedSet.has(m))) continue
    const d = distanceMeters(lat, lon, node.lat, node.lon)
    if (d <= maxWalkMeters) {
      found.push({ node, distanceMeters: d })
    }
  }
  found.sort((a, b) => a.distanceMeters - b.distanceMeters)
  return found.slice(0, limit)
}

/**
 * Caches compiled `JourneyGraph` instances strictly partitioned by `(cityId, datasetVersion)`.
 * Automatically invalidates older versions when a city's network data changes.
 */
export class JourneyGraphCache {
  private readonly entries = new Map<CityId, { version: string; graph: JourneyGraph }>()

  get(cityId: CityId, datasetVersion: string): JourneyGraph | undefined {
    const entry = this.entries.get(cityId)
    if (!entry || entry.version !== datasetVersion) return undefined
    return entry.graph
  }

  set(graph: JourneyGraph): void {
    this.entries.set(graph.cityId, { version: graph.datasetVersion, graph })
  }

  getOrBuild(input: JourneyNetworkInput): JourneyGraph {
    const cached = this.get(input.city.id, input.datasetVersion)
    if (cached) return cached
    const built = buildJourneyGraph(input)
    this.set(built)
    return built
  }

  clearCity(cityId: CityId): void {
    this.entries.delete(cityId)
  }

  clearAll(): void {
    this.entries.clear()
  }

  size(): number {
    return this.entries.size
  }
}

export const journeyGraphCache = new JourneyGraphCache()

export function defaultProvenance(
  providerId: string,
  sourceName: string,
  isOfficial = false,
): ProviderMetadata {
  return { providerId, sourceName, isOfficial }
}
