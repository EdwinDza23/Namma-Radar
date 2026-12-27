import type { CityId, TransitMode } from './models/city.ts'
import type { RideCamera } from './tracking.ts'

export type { CityId, TransitMode }

export type TransportMode = 'bmtc' | 'metro'

export type SharedLocation = { lat: number; lon: number }

export type ModeResetPolicy = {
  clearSearch: true
  clearSelection: true
  clearPlanner: true
  clearTracking: true
  clearPlayback: true
}

export const MODE_RESET_POLICY: ModeResetPolicy = {
  clearSearch: true,
  clearSelection: true,
  clearPlanner: true,
  clearTracking: true,
  clearPlayback: true,
}

export const DEFAULT_TRANSPORT_MODE: TransportMode = 'bmtc'

export function isTransportMode(value: unknown): value is TransportMode {
  return value === 'bmtc' || value === 'metro'
}

export type ModeTransientState = {
  bmtc: {
    query: string
    showResults: boolean
    selectedRouteId: string
    selectedPatternId: string
    selectedStopId: string
    selectedVehicleId: string
    followVehicleId: string
    rideVehicleId: string
    originQuery: string
    destinationQuery: string
    originStopId: string
    destinationStopId: string
    activeJourneyField: 'origin' | 'destination' | ''
    journeyError: string
    journeyLoading: boolean
    mapTime: number | null
    playbackRate: number
    timeDialogOpen: boolean
  }
  metro: {
    query: string
    showResults: boolean
    selectedLineId: string
    selectedDirection: string
    selectedStationId: string
    originStationId: string
    destinationStationId: string
    selectedJourneyId: string
    departureTimeSec: number | null
    fareCategory: string
    passengerCount: number
    followActive: boolean
    rideActive: boolean
    rideCamera: RideCamera
    playbackPaused: boolean
    playbackSpeed: 1 | 2 | 4
  }
}

export type ModeSwitchSessionState<TPreferences = Record<string, unknown>> = {
  mode: TransportMode
  epoch: number
  preferences: TPreferences
  transient: ModeTransientState
}

export function createEmptyTransientState(): ModeTransientState {
  return {
    bmtc: {
      query: '',
      showResults: false,
      selectedRouteId: '',
      selectedPatternId: '',
      selectedStopId: '',
      selectedVehicleId: '',
      followVehicleId: '',
      rideVehicleId: '',
      originQuery: '',
      destinationQuery: '',
      originStopId: '',
      destinationStopId: '',
      activeJourneyField: '',
      journeyError: '',
      journeyLoading: false,
      mapTime: null,
      playbackRate: 0,
      timeDialogOpen: false,
    },
    metro: {
      query: '',
      showResults: false,
      selectedLineId: '',
      selectedDirection: '',
      selectedStationId: '',
      originStationId: '',
      destinationStationId: '',
      selectedJourneyId: '',
      departureTimeSec: null,
      fareCategory: 'SMART_CARD',
      passengerCount: 25,
      followActive: false,
      rideActive: false,
      rideCamera: 'chase',
      playbackPaused: false,
      playbackSpeed: 1,
    },
  }
}

export function switchTransportModeState<TPreferences>(
  current: ModeSwitchSessionState<TPreferences>,
  nextMode: TransportMode,
): ModeSwitchSessionState<TPreferences> {
  if (current.mode === nextMode) return current
  return {
    mode: nextMode,
    epoch: current.epoch + 1,
    preferences: current.preferences,
    transient: createEmptyTransientState(),
  }
}

export function isModeResponseCurrent(
  expectedMode: TransportMode,
  expectedEpoch: number,
  activeMode: TransportMode,
  activeEpoch: number,
): boolean {
  return expectedMode === activeMode && expectedEpoch === activeEpoch
}

export function isCityResponseCurrent(
  expectedCityId: CityId,
  expectedCityEpoch: number,
  activeCityId: CityId,
  activeCityEpoch: number,
): boolean {
  return expectedCityId === activeCityId && expectedCityEpoch === activeCityEpoch
}

export function isCityAndModeResponseCurrent(
  expectedCityId: CityId,
  expectedCityEpoch: number,
  expectedMode: TransportMode,
  expectedModeEpoch: number,
  activeCityId: CityId,
  activeCityEpoch: number,
  activeMode: TransportMode,
  activeModeEpoch: number,
): boolean {
  return (
    isCityResponseCurrent(expectedCityId, expectedCityEpoch, activeCityId, activeCityEpoch) &&
    isModeResponseCurrent(expectedMode, expectedModeEpoch, activeMode, activeModeEpoch)
  )
}

export type CitySessionState<TPreferences = Record<string, unknown>> = {
  cityId: CityId
  cityEpoch: number
  mode: TransportMode
  modeEpoch: number
  preferences: TPreferences
  transient: ModeTransientState
}

export function switchCitySessionState<TPreferences>(
  current: CitySessionState<TPreferences>,
  nextCityId: CityId,
  nextDefaultMode: TransportMode = DEFAULT_TRANSPORT_MODE,
): CitySessionState<TPreferences> {
  if (current.cityId === nextCityId) return current
  return {
    cityId: nextCityId,
    cityEpoch: current.cityEpoch + 1,
    mode: nextDefaultMode,
    modeEpoch: current.modeEpoch + 1,
    preferences: current.preferences,
    transient: createEmptyTransientState(),
  }
}

/** Maps generic normalized `TransitMode` to the legacy shell `TransportMode`. */
export function transitModeToShellMode(mode: TransitMode): TransportMode {
  return mode === 'metro' ? 'metro' : 'bmtc'
}

/** Maps legacy shell `TransportMode` to generic normalized `TransitMode`. */
export function shellModeToTransitMode(mode: TransportMode): TransitMode {
  return mode === 'metro' ? 'metro' : 'bus'
}
