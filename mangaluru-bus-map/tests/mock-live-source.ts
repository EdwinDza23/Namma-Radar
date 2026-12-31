import { positionFromGps, type GpsFix } from '../src/engine/gps.ts'
import type { BusPosition, PreparedTrip } from '../src/engine/positions.ts'
import type { PositionSource } from '../src/engine/source.ts'

/** Pretends to be a GPS feed. It lives in tests/ so that the app can never use it. */
export class MockLiveSource implements PositionSource {
  fixes: GpsFix[] = []

  constructor(...fixes: GpsFix[]) {
    this.fixes = fixes
  }

  positions(trips: readonly PreparedTrip[]): BusPosition[] {
    return this.fixes.flatMap((fix) => {
      const trip = trips.find((candidate) => candidate.id === fix.tripId)
      return trip ? [positionFromGps(trip, fix)] : []
    })
  }
}
