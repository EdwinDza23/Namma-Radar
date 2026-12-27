import { getCityOperators } from './cities/config-service.ts'
import { getDefaultCity } from './cities/index.ts'
import type { TransitOperator } from './core/models/index.ts'
import {
  getOperatorServiceClasses,
  resolveOperatorServiceClass,
} from './core/transit/transit-operator-service.ts'
import type { Route, Vehicle } from './types.ts'

export type VehicleMarker = 'bus-blue' | 'bus-vajra' | 'bus-purple' | 'bus-ksrtc'
export type ServiceType = 'ordinary' | 'vajra' | 'airport' | 'electric' | 'ksrtc' | (string & {})

export interface ServiceTypeOption {
  id: ServiceType
  label: string
  color?: string
  markerIcon?: string
}

const SPRITE_ICON_ALIASES: Record<string, VehicleMarker> = {
  'bus-blue': 'bus-blue',
  'bus-electric': 'bus-blue',
  'bus-vajra': 'bus-vajra',
  'bus-purple': 'bus-purple',
  'bus-airport': 'bus-purple',
  'bus-ksrtc': 'bus-ksrtc',
}

function getDefaultOperators(): readonly TransitOperator[] {
  return getCityOperators(getDefaultCity().id, { mode: 'bus' })
}

/**
 * Resolves the UI service-class legend entries from the active city's operator configurations.
 * For Bengaluru's default catch-all ordinary class, preserves the operator short name (`BMTC`).
 */
export function getServiceTypesForOperators(
  operators: readonly TransitOperator[],
): ServiceTypeOption[] {
  const classes = getOperatorServiceClasses(operators, { mode: 'bus' })
  const primaryShortName =
    operators.find((operator) => operator.modes.includes('bus'))?.shortName ?? 'Bus'
  const options = classes.map((rule) => ({
    id: rule.id as ServiceType,
    label: rule.id === 'ordinary' ? primaryShortName : rule.label,
    color: rule.color,
    markerIcon: rule.markerIcon,
  }))
  // Keep default ordinary class first to match existing legend order.
  const ordinaryIdx = options.findIndex((item) => item.id === 'ordinary')
  if (ordinaryIdx > 0) {
    const [ordinary] = options.splice(ordinaryIdx, 1)
    options.unshift(ordinary!)
  }
  return options
}

/** Default service-class entries derived from the default city's bus operator config. */
export const serviceTypes: { id: ServiceType; label: string }[] = getServiceTypesForOperators(
  getDefaultOperators(),
).map(({ id, label }) => ({ id, label }))

/** Maps an operator-configured `markerIcon` onto a registered MapLibre bus sprite name. */
export function resolveVehicleMarkerIcon(markerIcon?: string): VehicleMarker {
  if (!markerIcon) return 'bus-blue'
  return SPRITE_ICON_ALIASES[markerIcon] ?? 'bus-blue'
}

/**
 * The map asks for every bus several times a second; cache results per vehicle report and
 * operator list reference.
 */
const knownServiceTypes = new WeakMap<
  Vehicle,
  {
    route?: Route
    operators: readonly TransitOperator[]
    service: ServiceType
    marker: VehicleMarker
  }
>()

function resolveCached(
  vehicle: Vehicle,
  route?: Route,
  operators?: readonly TransitOperator[],
): { service: ServiceType; marker: VehicleMarker } {
  const activeOperators = operators ?? getDefaultOperators()
  const known = knownServiceTypes.get(vehicle)
  if (known && known.route === route && known.operators === activeOperators) {
    return known
  }
  const match = resolveOperatorServiceClass(activeOperators, vehicle, route, { mode: 'bus' })
  const service = (match?.serviceClass.id ?? 'ordinary') as ServiceType
  const marker = resolveVehicleMarkerIcon(match?.serviceClass.markerIcon)
  const entry = { route, operators: activeOperators, service, marker }
  knownServiceTypes.set(vehicle, entry)
  return entry
}

export function serviceTypeFor(
  vehicle: Vehicle,
  route?: Route,
  operators?: readonly TransitOperator[],
): ServiceType {
  return resolveCached(vehicle, route, operators).service
}

export function vehicleMarker(
  vehicle: Vehicle,
  route?: Route,
  operators?: readonly TransitOperator[],
): VehicleMarker {
  return resolveCached(vehicle, route, operators).marker
}
