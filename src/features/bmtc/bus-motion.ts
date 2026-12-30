import type { EquirectangularProjection } from '../../core/geo.ts'
import { getVehicleKey, type Vehicle } from '../../types.ts'
import {
  headingDifference,
  headingOf,
  projectToRoad,
  sampleRoad,
  toLatLon,
  toMapPoint,
  type MapPoint,
  type RoadPath,
} from './bus-road-path.ts'
import { placeInRun, secondInRun, steadyBusRun, waitInRun, type BusRun } from './bus-run.ts'

export type BusPose = {
  lat: number
  lon: number
  bearing: number
  /** Speed of the drawn bus, estimated from its GPS positions. */
  speedMps: number
  /** True when the bus has stopped receiving updates beyond the active stale threshold. */
  isStale?: boolean
  /** Age in ms since the vehicle's last observed GPS update was applied. */
  sinceUpdateMs?: number
  /** Age in ms of the last position that differed from the one before; feeds repeat old ones. */
  sinceFixMs?: number
  /** What moves the bus between its positions: its trip's timetable, or only a typical pace. */
  movesBy?: 'timetable' | 'pace'
}

/** GPS wanders by a few metres while a bus stands still. */
const GPS_NOISE_METERS = 7
/** A bus further than this from the route's road is not on it (diversion, depot, wrong route). */
const ON_ROAD_METERS = 55
/** Faster than any city bus: a jump in the data, not a drive. */
const MAX_SPEED_MPS = 27
/** Slowest pace worth drawing; a bus with less to cover drives, then waits, as at a stop. */
const SLOW_MPS = 2.5
/** Fastest pace a bus keeps while its next position is late. */
const CRUISE_MPS = 8.5
const MIN_GLIDE_SEC = 4
/**
 * The feed moves a bus about every 66 s (median). A drive takes as long as the bus's own reports
 * are apart, up to this, so one drive joins up with the next.
 */
const FIX_GAP_SEC = 66
const MIN_FIX_GAP_SEC = 15
/** A bus drawn behind its position catches up at this average pace, or a little over its own. */
const CATCH_UP_MPS = 9
/** How quickly a bus eases to rest when its next position is late. */
const COAST_SEC = 3.5
const TURN_SEC = 1.4
/** A bus this far from its position appears there; driving would take too long. */
const MAX_AHEAD_METERS = 2_500
/** A bus drawn off its road slides onto it from at most this far. */
const MAX_SLIDE_METERS = 250
/** Share of the time the work may take when frames are too slow for the budget to suffice. */
const SLOW_FRAME_SHARE = 0.2
const SLOW_FRAME_MS = 50
const MAX_SLOW_BUDGET_MS = 40
const FORGET_AFTER_MS = 240_000
/** Average pace of a city bus, stops included; used when neither timetable nor GPS tell more. */
const TYPICAL_MPS = 4.5
const MIN_PACE_MPS = 2.5
const MAX_PACE_MPS = 9
/**
 * A bus on a known road keeps driving this long without a new position. The feed can repeat the
 * same positions for minutes and then move a thousand buses at once.
 */
const ESTIMATE_FOR_SEC = 900
/** How gently a bus stops once nothing has been heard of it for that long. */
const ESTIMATE_EASE_SEC = 15
/** Shortest time in which a bus is brought back in line with a new position. */
const MIN_CORRECTION_SEC = 8
/** Fastest a bus is drawn while it makes up for being too far back. */
const MAX_CATCH_UP_MPS = 16
/** New positions come in sweeps about 120 s apart; a bus should have caught up before the next. */
const MAX_CATCH_UP_SEC = 90
/** Speed beyond this many times the timetable's fades away within seconds after a new position. */
const LASTING_CLOCK_RATE = 1.4
const SURPLUS_SEC = 3
/** After a gap this long (hidden tab, lost feed) a bus appears where it is instead of racing there. */
const STALE_AFTER_MS = 90_000

/** One drive from where the bus is drawn to its latest GPS position. */
type Drive = {
  startMs: number
  seconds: number
  meters: number
  startSpeed: number
  endSpeed: number
  /** Ends the coast after the drive; 0 stops exactly at the target. */
  coastSec: number
  startHeading: number
  /** Heading of a drive without a road. */
  heading: number
  origin: MapPoint
  road?: { path: RoadPath; from: number; side: MapPoint; settleSec: number }
}

/**
 * A bus following its run along a road. Its clock is the second of the run it has reached. A new
 * position only makes that clock tick faster or slower for a while, so a correction never turns
 * the bus around or freezes it.
 */
type RunDrive = {
  startMs: number
  path: RoadPath
  run: BusRun
  movesBy: 'timetable' | 'pace'
  /** Clock and its rate at the start. */
  clock: number
  rate: number
  /** Seconds the clock still gains while the bus slows down from the speed it came with. */
  surplus: number
  /** Where the clock should have been at the start; it is in line with that after `correctSec`. */
  target: number
  correctSec: number
  /** Seconds from the start until the last position is too old to go on from. */
  estimateSec: number
  side: MapPoint
  settleSec: number
  startHeading: number
}

type BusState = {
  tripId: string
  fix: MapPoint
  fixMs: number
  /** Expected time between two positions; undefined until two changes have been seen. */
  gapSec?: number
  /** Pace between its last two positions. */
  paceMps?: number
  heading?: number
  drive: Drive | RunDrive
  seenMs: number
}

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t))
  return c * c * (3 - 2 * c)
}

/** Distance covered and speed `t` seconds into a drive. Never moves backwards, never jumps. */
function progressOf(drive: Drive, t: number): { meters: number; speed: number } {
  const { seconds, meters, startSpeed, endSpeed, coastSec } = drive
  if (t >= seconds) {
    if (coastSec <= 0) return { meters, speed: 0 }
    const left = Math.exp(-(t - seconds) / coastSec)
    return { meters: meters + endSpeed * coastSec * (1 - left), speed: endSpeed * left }
  }
  const h = Math.max(0, t) / seconds
  const h2 = h * h
  const h3 = h2 * h
  return {
    meters:
      meters * (3 * h2 - 2 * h3) +
      startSpeed * seconds * (h3 - 2 * h2 + h) +
      endSpeed * seconds * (h3 - h2),
    speed: Math.max(
      0,
      (meters * (6 * h - 6 * h2)) / seconds +
        startSpeed * (3 * h2 - 4 * h + 1) +
        endSpeed * (3 * h2 - 2 * h),
    ),
  }
}

function clockOf(drive: RunDrive, seconds: number): { clock: number; rate: number } {
  const { clock, rate } = steadyClockOf(drive, seconds)
  const surplus = drive.surplus * Math.exp(-seconds / SURPLUS_SEC)
  return { clock: clock - surplus, rate: rate + surplus / SURPLUS_SEC }
}

function steadyClockOf(drive: RunDrive, seconds: number): { clock: number; rate: number } {
  const { clock, rate, target, correctSec, estimateSec } = drive
  const over = Math.max(0, seconds - estimateSec)
  const left = Math.exp(-over / ESTIMATE_EASE_SEC)
  const t = Math.min(seconds, estimateSec) + ESTIMATE_EASE_SEC * (1 - left)
  if (t >= correctSec) return { clock: target + t, rate: left }
  const h = t / correctSec
  const h2 = h * h
  const h3 = h2 * h
  const gone = target + correctSec - clock
  return {
    clock: clock + gone * (3 * h2 - 2 * h3) + correctSec * (rate * (h3 - 2 * h2 + h) + (h3 - h2)),
    rate:
      left *
      Math.max(
        0,
        (gone * (6 * h - 6 * h2)) / correctSec + rate * (3 * h2 - 4 * h + 1) + (3 * h2 - 2 * h),
      ),
  }
}

/** Highest speed while the clock of this drive is being corrected. */
function topSpeed(drive: RunDrive): number {
  let top = 0
  for (let i = 1; i < 12; i++) {
    const { clock, rate } = clockOf(drive, (drive.correctSec * i) / 12)
    top = Math.max(top, placeInRun(drive.run, clock).speed * rate)
  }
  return top
}

/** Turns gently from the heading at the start of a drive to the one it has now. */
function turnedHeading(from: number, to: number, t: number): number {
  const turn = ((((to - from) % 360) + 540) % 360) - 180
  return (from + turn * smoothstep(t / TURN_SEC) + 360) % 360
}

function poseOf(
  drive: Drive | RunDrive,
  nowMs: number,
): MapPoint & { heading: number; speed: number } {
  const t = Math.max(0, (nowMs - drive.startMs) / 1000)
  if ('run' in drive) {
    const { clock, rate } = clockOf(drive, t)
    const { along, speed } = placeInRun(drive.run, clock)
    const place = sampleRoad(drive.path, along)
    const off = 1 - smoothstep(t / drive.settleSec)
    return {
      x: place.x + drive.side.x * off,
      y: place.y + drive.side.y * off,
      heading: turnedHeading(drive.startHeading, place.heading, t),
      speed: speed * rate,
    }
  }
  const { meters, speed } = progressOf(drive, t)
  let { x, y } = drive.origin
  let heading = drive.heading
  if (drive.road) {
    const { path, from, side, settleSec } = drive.road
    const place = sampleRoad(path, from + meters)
    const off = 1 - smoothstep(t / settleSec)
    x = place.x + side.x * off
    y = place.y + side.y * off
    heading = place.heading
  } else {
    x += Math.sin((heading * Math.PI) / 180) * meters
    y += Math.cos((heading * Math.PI) / 180) * meters
  }
  return { x, y, heading: turnedHeading(drive.startHeading, heading, t), speed }
}

function standing(point: MapPoint, heading: number, nowMs: number): Drive {
  return {
    startMs: nowMs,
    seconds: 1,
    meters: 0,
    startSpeed: 0,
    endSpeed: 0,
    coastSec: 0,
    startHeading: heading,
    heading,
    origin: point,
  }
}

/** Fits a drive of `meters` to a start speed, so that the bus never has to overshoot or reverse. */
function planPace(
  meters: number,
  startSpeed: number,
  seconds: number,
): Pick<Drive, 'meters' | 'seconds' | 'startSpeed' | 'endSpeed'> {
  if (meters < Math.max(1.5, startSpeed)) {
    // Already there, or too close to stop in time: brake over a short, natural distance
    return startSpeed < 0.3
      ? { meters: Math.max(0, meters), seconds: 2, startSpeed: 0, endSpeed: 0 }
      : { meters: startSpeed, seconds: 3, startSpeed, endSpeed: 0 }
  }
  // Above three times the average speed the curve would run past its end and come back
  const allowed = startSpeed > 0 ? Math.min(seconds, (3 * meters) / startSpeed) : seconds
  const average = meters / allowed
  return {
    meters,
    seconds: allowed,
    startSpeed,
    endSpeed: allowed < seconds ? 0 : Math.min(average, CRUISE_MPS),
  }
}

export type BusMotionEngine = {
  /**
   * Takes the latest positions. `stepSec` is set during history playback, where every position is
   * already interpolated and arrives at that interval.
   */
  update: (vehicles: readonly Vehicle[], nowMs: number, stepSec?: number) => void
  /** Moves known buses onto their roads, `first` ones first; used when road shapes finish loading. */
  replan: (nowMs: number, first?: Iterable<string>) => void
  /** Continues work that did not fit in the budget; call it every frame. */
  settle: (nowMs: number) => void
  poseAt: (vehicleId: string, nowMs: number) => BusPose | undefined
}

/**
 * Turns sparse GPS positions into continuous driving. The feed gives a bus a new position only now
 * and then. In between, a bus on a known road drives on by the timetable of its trip, counted from
 * where it was last seen, so its delay is included; a new position corrects it without a jump. A
 * bus whose road is not known is drawn driving to its latest position and waits there.
 */
export function createBusMotionEngine(options: {
  roadOf?: (
    vehicle: Pick<Vehicle, 'id' | 'routeId' | 'vehicleKey' | 'tripId'>,
    at: MapPoint,
    heading?: number,
  ) => RoadPath | undefined
  /** The timetable of the bus's trip along that road; without one it keeps a typical pace. */
  runOf?: (
    vehicle: Pick<Vehicle, 'id' | 'routeId' | 'vehicleKey' | 'tripId'>,
    path: RoadPath,
    along: number,
  ) => { run: BusRun; waitSec: number } | undefined
  /** City-specific local projection so non-Bengaluru fleets interpolate accurately in metres. */
  projection?: EquirectangularProjection
  /** Finding roads for a whole city takes a while; stop after this long and let `settle` go on. */
  budgetMs?: number
  /** Threshold (ms) beyond which a vehicle without fresh updates is flagged stale and held still. */
  staleAfterMs?: number
}): BusMotionEngine {
  const buses = new Map<string, BusState>()
  const vehiclesById = new Map<string, Vehicle>()
  const reports = new Map<string, { vehicle: Vehicle; stepSec?: number }>()
  const roadless = new Set<string>()
  let lastSettleMs = Infinity
  const staleThresholdMs = options.staleAfterMs ?? STALE_AFTER_MS

  /** Follows the run from the last position on; undefined when the bus is not on a known road. */
  const planRun = (
    vehicle: Vehicle,
    bus: Pick<BusState, 'fix' | 'fixMs' | 'heading' | 'paceMps'>,
    current: ReturnType<typeof poseOf> | undefined,
    nowMs: number,
  ): RunDrive | undefined => {
    const { fix, heading } = bus
    const path = options.roadOf?.(vehicle, fix, heading)
    const end = path && projectToRoad(path, fix, { heading })
    if (!path || !end || end.distance > ON_ROAD_METERS) return undefined
    const timetable = options.runOf?.(vehicle, path, end.along)
    let run =
      timetable?.run ??
      steadyBusRun(
        path.length,
        Math.max(MIN_PACE_MPS, Math.min(MAX_PACE_MPS, bus.paceMps ?? TYPICAL_MPS)),
      )
    const sinceFixSec = Math.max(0, (nowMs - bus.fixMs) / 1000)
    const fixSecond = secondInRun(run, end.along)
    if (timetable && timetable.waitSec > 0)
      run = waitInRun(run, fixSecond, timetable.waitSec + sinceFixSec)
    const target = fixSecond + Math.min(sinceFixSec, ESTIMATE_FOR_SEC)
    const shared = {
      startMs: nowMs,
      path,
      run,
      movesBy: timetable ? ('timetable' as const) : ('pace' as const),
      target,
      estimateSec: Math.max(0, ESTIMATE_FOR_SEC - sinceFixSec),
    }
    const aim = placeInRun(run, target)
    const direct = () => ({
      ...shared,
      clock: target,
      rate: 1,
      surplus: 0,
      correctSec: 0,
      side: { x: 0, y: 0 },
      settleSec: 1,
      startHeading: sampleRoad(path, aim.along).heading,
    })
    if (!current) return direct()

    const aimAt = sampleRoad(path, aim.along)
    const straight = Math.hypot(aimAt.x - current.x, aimAt.y - current.y)
    if (straight > MAX_AHEAD_METERS) return direct()
    // The drawn bus can be on either side of its new position: it was only an estimate
    const reach = straight * 2.5 + 120
    const start = projectToRoad(path, current, {
      heading: current.heading,
      from: aim.along - reach,
      to: aim.along + reach,
    })
    if (!start || start.distance > Math.max(ON_ROAD_METERS, straight * 0.5)) {
      // Drawn off this road, so there is no way to drive there: slide over if near, else appear
      if (straight > MAX_SLIDE_METERS) return direct()
      return {
        ...direct(),
        side: { x: current.x - aimAt.x, y: current.y - aimAt.y },
        settleSec: Math.max(2.5, straight / 8),
        startHeading: current.heading,
      }
    }
    const place = sampleRoad(path, start.along)
    const side = { x: current.x - place.x, y: current.y - place.y }
    const clock = secondInRun(run, start.along)
    const usual = placeInRun(run, clock).speed
    const startRate = usual > 0.3 ? current.speed / usual : 1
    const rate = Math.min(LASTING_CLOCK_RATE, startRate)
    const surplus = Math.min(5, startRate - rate) * SURPLUS_SEC
    const early = clock + surplus - target
    let correctSec = MIN_CORRECTION_SEC
    if (early > 0) {
      // Drawn too far ahead: drive slowly until the real bus has caught up
      correctSec = Math.max(correctSec, early * 2)
    } else if (early < 0) {
      correctSec = Math.max(correctSec, -early / 1.5)
    }
    const planned = (): RunDrive => ({
      ...shared,
      clock: clock + surplus,
      surplus,
      // Starting above three times its average rate, a clock would run past its target and return
      rate: Math.max(0, Math.min(rate, 3 * (1 - early / correctSec))),
      correctSec,
      side,
      settleSec: Math.max(2.5, Math.hypot(side.x, side.y) / 5),
      startHeading: current.heading,
    })
    let plan = planned()
    // Take longer to catch up where that would mean speeding
    while (early < 0 && correctSec < MAX_CATCH_UP_SEC && topSpeed(plan) > MAX_CATCH_UP_MPS) {
      correctSec = Math.min(MAX_CATCH_UP_SEC, correctSec * 1.4)
      plan = planned()
    }
    // The estimate was so far off that only an impossible drive would make up for it
    if (early < 0 && topSpeed(plan) > MAX_SPEED_MPS) return direct()
    return plan
  }

  const planDrive = (
    vehicle: Vehicle,
    fix: MapPoint,
    fixHeading: number | undefined,
    current: ReturnType<typeof poseOf> | undefined,
    seconds: number | undefined,
    nowMs: number,
    { gapSec = FIX_GAP_SEC, paceMps = 0 }: Pick<BusState, 'gapSec' | 'paceMps'> = {},
  ): Drive => {
    const path = options.roadOf?.(vehicle, fix, fixHeading)
    const end = path && projectToRoad(path, fix, { heading: fixHeading })
    const onRoad = path && end && end.distance <= ON_ROAD_METERS ? { path, end } : undefined

    if (!current) {
      if (!onRoad) return standing(fix, fixHeading ?? 0, nowMs)
      const place = sampleRoad(onRoad.path, onRoad.end.along)
      return {
        ...standing(place, place.heading, nowMs),
        road: {
          path: onRoad.path,
          from: onRoad.end.along,
          side: { x: 0, y: 0 },
          settleSec: 1,
        },
      }
    }

    const straight = Math.hypot(fix.x - current.x, fix.y - current.y)
    const catchUpMps = Math.max(CATCH_UP_MPS, paceMps * 1.2)
    const paceFor = (meters: number) =>
      seconds ??
      Math.max(
        MIN_GLIDE_SEC,
        Math.min(gapSec, meters / SLOW_MPS),
        Math.min(FIX_GAP_SEC, meters / catchUpMps),
      )
    const shared = {
      startMs: nowMs,
      startHeading: current.heading,
      coastSec: seconds === undefined ? COAST_SEC : 0.4,
      origin: { x: current.x, y: current.y },
    }

    if (onRoad) {
      // Look for the bus on the stretch leading up to its new position
      const start = projectToRoad(onRoad.path, current, {
        heading: current.heading,
        from: onRoad.end.along - straight * 2.5 - 120,
        to: onRoad.end.along + 120,
      })
      if (start && start.distance <= Math.max(ON_ROAD_METERS, straight * 0.5)) {
        const place = sampleRoad(onRoad.path, start.along)
        const side = { x: current.x - place.x, y: current.y - place.y }
        // A position behind the drawn bus means it is moving slowly, so it waits instead
        const meters = Math.max(0, onRoad.end.along - start.along)
        return {
          ...shared,
          ...planPace(meters, current.speed, paceFor(meters)),
          heading: place.heading,
          road: {
            path: onRoad.path,
            from: start.along,
            side,
            settleSec: Math.max(2.5, Math.hypot(side.x, side.y) / 5),
          },
        }
      }
    }

    const heading =
      straight > GPS_NOISE_METERS
        ? headingOf(fix.x - current.x, fix.y - current.y)
        : (fixHeading ?? current.heading)
    // Without a road there is no "behind" to wait for except turning on the spot; stay put instead
    const reverses = straight < 60 && headingDifference(heading, current.heading) > 120
    const meters = reverses || straight <= GPS_NOISE_METERS ? 0 : straight
    return {
      ...shared,
      ...planPace(meters, current.speed, paceFor(meters)),
      heading: meters === 0 ? current.heading : heading,
    }
  }

  const applyReport = (vehicle: Vehicle, nowMs: number, stepSec?: number) => {
    const key = getVehicleKey(vehicle)
    const fix = toMapPoint(vehicle.lat, vehicle.lon, options.projection)
    const known = buses.get(key)
    const silent = known !== undefined && nowMs - known.seenMs > staleThresholdMs
    if (!known || (silent && !('run' in known.drive))) {
      const state = { tripId: vehicle.tripId, fix, fixMs: nowMs, heading: vehicle.bearing }
      buses.set(key, {
        ...state,
        drive:
          (stepSec === undefined ? planRun(vehicle, state, undefined, nowMs) : undefined) ??
          planDrive(vehicle, fix, vehicle.bearing, undefined, stepSec, nowMs),
        seenMs: nowMs,
      })
      return
    }
    known.seenMs = nowMs
    const moved = Math.hypot(fix.x - known.fix.x, fix.y - known.fix.y)
    // Most reports repeat the previous position; only a new one, or a new trip, starts a drive
    if (moved < 0.5 && known.tripId === vehicle.tripId) return
    known.tripId = vehicle.tripId
    const current = poseOf(known.drive, nowMs)
    const ahead = Math.hypot(fix.x - current.x, fix.y - current.y)
    const sinceFixSec = (nowMs - known.fixMs) / 1000
    if (known.paceMps !== undefined) {
      const gap = Math.max(MIN_FIX_GAP_SEC, Math.min(FIX_GAP_SEC, sinceFixSec))
      known.gapSec = known.gapSec === undefined ? gap : (known.gapSec + gap) / 2
    }
    // The first position may have been old when first seen, so assume the usual time for it
    known.paceMps =
      moved / (known.paceMps === undefined ? Math.max(FIX_GAP_SEC, sinceFixSec) : sinceFixSec)
    const elapsedSec = stepSec ?? Math.max(FIX_GAP_SEC, sinceFixSec)
    const jumped =
      stepSec === undefined
        ? moved / elapsedSec > MAX_SPEED_MPS || ahead > MAX_AHEAD_METERS
        : ahead > 500
    known.fix = fix
    known.fixMs = nowMs
    known.heading = vehicle.bearing
    // Played back positions are complete; only live ones leave gaps to fill
    const run =
      stepSec === undefined
        ? planRun(vehicle, known, jumped ? undefined : current, nowMs)
        : undefined
    if (run) {
      known.drive = run
      return
    }
    known.drive = planDrive(
      vehicle,
      fix,
      vehicle.bearing,
      jumped ? undefined : current,
      stepSec,
      nowMs,
      known,
    )
  }

  const findRoad = (id: string, nowMs: number) => {
    const bus = buses.get(id)
    const vehicle = vehiclesById.get(id)
    if (!bus || !vehicle) return
    if ('run' in bus.drive) {
      // Only a timetable that has just arrived is worth a new plan
      if (bus.drive.movesBy === 'timetable' || !options.runOf?.(vehicle, bus.drive.path, 0)) return
    } else if (!options.roadOf?.(vehicle, bus.fix, bus.heading)) return
    const current = poseOf(bus.drive, nowMs)
    const run = planRun(vehicle, bus, current, nowMs)
    if (run) {
      bus.drive = run
      return
    }
    if ('run' in bus.drive || bus.drive.road) return
    bus.drive = planDrive(vehicle, bus.fix, bus.heading, current, undefined, nowMs, bus)
  }

  const settle = (nowMs: number) => {
    // At a few frames a second (slow phone, busy page) the usual budget would leave buses waiting
    const sinceMs = nowMs - lastSettleMs
    lastSettleMs = nowMs
    const extraMs =
      sinceMs > SLOW_FRAME_MS ? Math.min(MAX_SLOW_BUDGET_MS, sinceMs * SLOW_FRAME_SHARE) : 0
    const until = performance.now() + Math.max(options.budgetMs ?? Infinity, extraMs)
    for (const [id, { vehicle, stepSec }] of reports) {
      reports.delete(id)
      applyReport(vehicle, nowMs, stepSec)
      if (performance.now() >= until) return
    }
    for (const id of roadless) {
      roadless.delete(id)
      findRoad(id, nowMs)
      if (performance.now() >= until) return
    }
  }

  return {
    update(vehicles, nowMs, stepSec) {
      for (const vehicle of vehicles) {
        const key = getVehicleKey(vehicle)
        vehiclesById.set(key, vehicle)
        reports.set(key, { vehicle, stepSec })
      }
      settle(nowMs)
      for (const [id, bus] of buses) {
        if (reports.has(id) || nowMs - bus.seenMs <= FORGET_AFTER_MS) continue
        buses.delete(id)
        vehiclesById.delete(id)
      }
    },
    replan(nowMs, first = []) {
      const waiting = [...roadless]
      roadless.clear()
      for (const id of [...first, ...waiting, ...buses.keys()]) roadless.add(id)
      settle(nowMs)
    },
    settle,
    poseAt(vehicleId, nowMs) {
      const bus = buses.get(vehicleId)
      if (!bus) return undefined
      const { drive } = bus
      // Never extrapolate indefinitely: a run ends by itself, other drives after a bounded coast.
      const evalMs =
        'run' in drive
          ? nowMs
          : Math.min(
              nowMs,
              drive.startMs + (drive.seconds + Math.max(0, drive.coastSec) * 6) * 1000,
            )
      const sinceUpdateMs = Math.max(0, nowMs - bus.seenMs)
      const isStale = sinceUpdateMs > staleThresholdMs
      const { x, y, heading, speed } = poseOf(drive, evalMs)
      return {
        ...toLatLon(x, y, options.projection),
        bearing: heading,
        speedMps: isStale && !('run' in drive) ? 0 : speed,
        isStale,
        sinceUpdateMs,
        sinceFixMs: Math.max(0, nowMs - bus.fixMs),
        ...('run' in drive ? { movesBy: drive.movesBy } : {}),
      }
    },
  }
}
