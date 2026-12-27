import type {
  CityId,
  ServiceClassRule,
  StopNameNormalizationRule,
  TransitOperator,
} from '../models/index.ts'

export interface OperatorVehicleLike {
  routeId: string
  tripId?: string
}

export interface OperatorRouteLike {
  number?: string
  name?: string
}

export interface ServiceClassResolution {
  operator: TransitOperator
  serviceClass: ServiceClassRule
}

export interface CompiledStopNameRule {
  regex: RegExp
  replacement: string
}

const COMPILED_RULE_CACHE = new WeakMap<
  readonly StopNameNormalizationRule[],
  readonly CompiledStopNameRule[]
>()

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matchesPrefix(routeNumber: string, prefix: string): boolean {
  const normalizedNumber = routeNumber.trim().toUpperCase()
  const normalizedPrefix = prefix.trim().toUpperCase()
  if (!normalizedNumber || !normalizedPrefix) return false
  if (normalizedNumber.startsWith(normalizedPrefix)) return true
  // Support flexible separator between single-letter prefix and route number (e.g. "V-" matching "V 500" or "V500").
  if (normalizedPrefix.endsWith('-') && normalizedPrefix.length === 2) {
    const letter = normalizedPrefix[0]!
    return new RegExp(`^${escapeRegex(letter)}[-\\s]?\\d`, 'i').test(normalizedNumber)
  }
  return false
}

function matchesKeyword(serviceText: string, keyword: string): boolean {
  const trimmed = keyword.trim()
  if (!trimmed) return false
  return new RegExp(`\\b${escapeRegex(trimmed)}\\b`, 'i').test(serviceText)
}

function matchesRule(rule: ServiceClassRule, routeNumber: string, serviceText: string): boolean {
  if (rule.routeNumberPrefixes?.some((prefix) => matchesPrefix(routeNumber, prefix))) {
    return true
  }
  if (rule.keywords?.some((keyword) => matchesKeyword(serviceText, keyword))) {
    return true
  }
  return false
}

function isFallbackRule(rule: ServiceClassRule): boolean {
  return !rule.routeNumberPrefixes?.length && !rule.keywords?.length
}

/** Compiles declarative stop-name normalization rules once per array reference. */
export function compileStopNameRules(
  rules: readonly StopNameNormalizationRule[] | undefined,
): readonly CompiledStopNameRule[] {
  if (!rules || rules.length === 0) return []
  const cached = COMPILED_RULE_CACHE.get(rules)
  if (cached) return cached
  const compiled: CompiledStopNameRule[] = []
  for (const rule of rules) {
    try {
      compiled.push({
        regex: new RegExp(rule.pattern, rule.flags ?? ''),
        replacement: rule.replacement,
      })
    } catch {
      // Skip invalid regex rules rather than crashing stop indexing.
    }
  }
  COMPILED_RULE_CACHE.set(rules, compiled)
  return compiled
}

/** Normalizes a stop display name using operator-specific declarative rules. */
export function normalizeStopName(
  name: string,
  rules: readonly StopNameNormalizationRule[] | undefined,
): string {
  const compiled = compileStopNameRules(rules)
  if (compiled.length === 0) return name.trim()
  let result = name
  for (const rule of compiled) {
    result = result.replace(rule.regex, rule.replacement)
  }
  return result.trim()
}

/** Returns the default (catch-all) service class for an operator. */
export function getDefaultServiceClass(operator: TransitOperator): ServiceClassRule {
  const explicitFallback = operator.serviceClasses.find(isFallbackRule)
  if (explicitFallback) return explicitFallback
  const last = operator.serviceClasses.at(-1)
  if (last) return last
  return {
    id: 'ordinary',
    label: operator.shortName,
    markerIcon: 'bus-blue',
    color: operator.brandColor,
  }
}

/** Collects flattened service-class rules across a set of city operators. */
export function getOperatorServiceClasses(
  operators: readonly TransitOperator[],
  options?: { mode?: 'bus' | 'metro' | 'suburban_rail' | 'brts' | 'tram' | 'ferry' },
): ServiceClassRule[] {
  const seen = new Set<string>()
  const result: ServiceClassRule[] = []
  for (const operator of operators) {
    if (options?.mode && !operator.modes.includes(options.mode)) continue
    for (const rule of operator.serviceClasses) {
      if (seen.has(rule.id)) continue
      seen.add(rule.id)
      result.push(rule)
    }
  }
  return result
}

export function findOperatorById(
  operators: readonly TransitOperator[],
  operatorId: string,
): TransitOperator | undefined {
  return operators.find((operator) => operator.id === operatorId)
}

/**
 * Resolves the owning operator for a static route using:
 * 1. An explicit `route.operatorId` match when present
 * 2. The primary static provider's `operatorIds`
 * 3. The first configured operator for the requested mode
 */
export function resolveRouteOperator(
  operators: readonly TransitOperator[],
  route: OperatorRouteLike & { operatorId?: string },
  options?: {
    mode?: TransitOperator['modes'][number]
    providerOperatorIds?: readonly string[]
  },
): TransitOperator | undefined {
  const mode = options?.mode ?? 'bus'
  const candidates = operators.filter((operator) => operator.modes.includes(mode))
  if (candidates.length === 0) return undefined

  if (route.operatorId) {
    const exact = findOperatorById(candidates, route.operatorId)
    if (exact) return exact
  }

  if (options?.providerOperatorIds?.length) {
    for (const providerOpId of options.providerOperatorIds) {
      const matched = findOperatorById(candidates, providerOpId)
      if (matched) return matched
    }
  }

  return candidates[0]
}

/**
 * Resolves a vehicle's operator and service class purely from city operator metadata.
 * Non-default rules with explicit prefixes/keywords are evaluated before fallback classes,
 * preserving deterministic priority regardless of operator ordering.
 */
export function resolveOperatorServiceClass(
  operators: readonly TransitOperator[],
  vehicle: OperatorVehicleLike,
  route?: OperatorRouteLike,
  options?: { mode?: 'bus' | 'metro' | 'suburban_rail' | 'brts' | 'tram' | 'ferry' },
): ServiceClassResolution | undefined {
  const candidates = options?.mode
    ? operators.filter((operator) => operator.modes.includes(options.mode!))
    : operators
  if (candidates.length === 0) return undefined

  const routeNumber = route?.number?.trim() ?? ''
  const serviceText = `${vehicle.routeId} ${vehicle.tripId ?? ''} ${routeNumber} ${route?.name ?? ''}`

  // Evaluate priority classes across all operators before falling back to any default rule.
  // Allow explicit operator keywords (e.g. KSRTC intercity services) to override generic rules
  // using an optional operator-level check after high-priority specific rules? Actually, respect
  // rule order strictly: airport/ksrtc/vajra/electric are ordered in operator configs.
  for (const operator of candidates) {
    for (const rule of operator.serviceClasses) {
      if (isFallbackRule(rule)) continue
      if (matchesRule(rule, routeNumber, serviceText)) {
        return { operator, serviceClass: rule }
      }
    }
  }

  const fallbackOperator = candidates[0]!
  return {
    operator: fallbackOperator,
    serviceClass: getDefaultServiceClass(fallbackOperator),
  }
}

/** Convenience wrapper returning just the matched `ServiceClassRule`. */
export function classifyVehicleServiceClass(
  operators: readonly TransitOperator[],
  vehicle: OperatorVehicleLike,
  route?: OperatorRouteLike,
  options?: { mode?: 'bus' | 'metro' | 'suburban_rail' | 'brts' | 'tram' | 'ferry' },
): ServiceClassRule | undefined {
  return resolveOperatorServiceClass(operators, vehicle, route, options)?.serviceClass
}

/** Aggregates stop-name normalization rules for all operators of a given mode in a city. */
export function collectStopNameRules(
  operators: readonly TransitOperator[],
  mode: 'bus' | 'metro' | 'suburban_rail' | 'brts' | 'tram' | 'ferry' = 'bus',
): StopNameNormalizationRule[] {
  const rules: StopNameNormalizationRule[] = []
  for (const operator of operators) {
    if (!operator.modes.includes(mode)) continue
    if (operator.stopNameRules?.length) rules.push(...operator.stopNameRules)
  }
  return rules
}

export interface TransitOperatorService {
  readonly cityId: CityId
  readonly operators: readonly TransitOperator[]
  getOperator: (operatorId: string) => TransitOperator | undefined
  getServiceClasses: (mode?: TransitOperator['modes'][number]) => ServiceClassRule[]
  getStopNameRules: (mode?: TransitOperator['modes'][number]) => StopNameNormalizationRule[]
  normalizeStopName: (name: string, mode?: TransitOperator['modes'][number]) => string
  classifyVehicle: (
    vehicle: OperatorVehicleLike,
    route?: OperatorRouteLike,
    mode?: TransitOperator['modes'][number],
  ) => ServiceClassResolution | undefined
}

export function createTransitOperatorService(
  cityId: CityId,
  operators: readonly TransitOperator[],
): TransitOperatorService {
  return {
    cityId,
    operators,
    getOperator: (operatorId) => findOperatorById(operators, operatorId),
    getServiceClasses: (mode) => getOperatorServiceClasses(operators, mode ? { mode } : undefined),
    getStopNameRules: (mode = 'bus') => collectStopNameRules(operators, mode),
    normalizeStopName: (name, mode = 'bus') =>
      normalizeStopName(name, collectStopNameRules(operators, mode)),
    classifyVehicle: (vehicle, route, mode = 'bus') =>
      resolveOperatorServiceClass(operators, vehicle, route, { mode }),
  }
}
