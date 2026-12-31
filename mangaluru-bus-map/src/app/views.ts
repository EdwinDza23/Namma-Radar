import { SOURCE_TEXT, type BusPosition, type PositionSourceName, type PreparedTrip } from '../engine/positions.ts'
import { departuresToday, nextArrivals } from '../engine/schedule.ts'
import { FLAG_TEXT, FLAGS, type Confidence, type RouteSummary } from '../shared/format.ts'
import { h } from './dom.ts'
import type { Place } from './places.ts'
import { clockText, count, distanceText, untilText } from './text.ts'
import type { LoadedRoute, Timetable } from './timetable.ts'

const MAX_RESULTS = 15

export const routeLink = (routeId: string, tripId?: string) =>
  `#/route/${encodeURIComponent(routeId)}${tripId ? `/${encodeURIComponent(tripId)}` : ''}`
export const stopLink = (placeId: string) => `#/stop/${encodeURIComponent(placeId)}`

const sourceTag = (source: PositionSourceName) => h('span', { class: `tag ${source}` }, SOURCE_TEXT[source])
const sectionTitle = (text: string, source?: PositionSourceName) => h('h3', {}, text, source && sourceTag(source))
const confidenceNote = (confidence: Confidence) =>
  confidence === 'low' && h('span', { class: 'low-note' }, 'Low confidence')
const faded = (confidence: Confidence) => (confidence === 'low' ? ' faded' : '')

export function panelHeader(title: string, subtitle: string): HTMLElement {
  return h(
    'div',
    { class: 'panel-head' },
    h('div', {}, h('h2', { tabindex: '-1' }, title), subtitle && h('p', { class: 'muted' }, subtitle)),
    h('a', { class: 'close', href: '#/', 'aria-label': 'Close' }, '×'),
  )
}

export function message(text: string, retry?: () => void, label = 'Try again'): HTMLElement {
  return h('div', { class: 'message' }, h('p', {}, text), retry && h('button', { type: 'button', click: retry }, label))
}

export function loadingMessage(text: string): HTMLElement {
  return h('div', { class: 'message' }, h('p', { class: 'loading' }, text))
}

const routeRow = (route: RouteSummary) =>
  h(
    'li',
    {},
    h(
      'a',
      { class: 'row', href: routeLink(route.id) },
      h('span', { class: 'row-main' }, h('strong', {}, route.shortName), h('span', { class: 'muted' }, route.longName)),
    ),
  )

const placeRow = (place: Place, timetable: Timetable, metres?: number) => {
  // The two directions of a route often share a name.
  const all = [...new Set(place.routes.map((i) => timetable.index.routes[i]!.shortName))]
  const names = all.slice(0, 3)
  const more = all.length - names.length
  return h(
    'li',
    {},
    h(
      'a',
      { class: 'row', href: stopLink(place.id) },
      h(
        'span',
        { class: 'row-main' },
        h('strong', {}, place.name),
        // Tells apart stops that share a name.
        h('span', { class: 'muted' }, names.join(', ') + (more > 0 ? ` and ${more} more` : '')),
      ),
      metres !== undefined && h('span', { class: 'row-side' }, distanceText(metres)),
    ),
  )
}

const limited = <T>(items: T[], row: (item: T) => HTMLElement) => [
  h('ul', { class: 'list' }, ...items.slice(0, MAX_RESULTS).map(row)),
  items.length > MAX_RESULTS && h('p', { class: 'muted pad' }, `${items.length - MAX_RESULTS} more. Type more letters to narrow this down.`),
]

export function searchView(query: string, routes: RouteSummary[], places: Place[], timetable: Timetable): HTMLElement {
  if (routes.length + places.length === 0)
    return message(`No route or stop matches “${query}”. Check the spelling, or type fewer letters.`)
  return h(
    'div',
    {},
    ...(routes.length > 0 ? [sectionTitle('Routes'), ...limited(routes, routeRow)] : []),
    ...(places.length > 0 ? [sectionTitle('Stops'), ...limited(places, (place) => placeRow(place, timetable))] : []),
  )
}

export function nearView(places: { place: Place; metres: number }[], accuracyM: number, timetable: Timetable): HTMLElement {
  return h(
    'div',
    {},
    accuracyM > 200 && h('p', { class: 'muted pad' }, `Your location is only accurate to about ${distanceText(accuracyM)}.`),
    h('ul', { class: 'list' }, ...places.map(({ place, metres }) => placeRow(place, timetable, metres))),
  )
}

export function routeView(
  { file, trips }: LoadedRoute,
  buses: BusPosition[],
  selectedTrip: string | undefined,
  timetable: Timetable,
  nowMs: number,
): HTMLElement {
  const departures = departuresToday(trips, nowMs)
  const next = departures.find((departure) => departure.time >= nowMs)
  const headsigns = new Map(trips.map((trip) => [trip.id, trip.headsign]))
  const allEstimates = buses.every((bus) => bus.source === 'timetable')

  const busRow = (bus: BusPosition) =>
    h(
      'li',
      {},
      h(
        'a',
        {
          class: `row${faded(bus.confidence)}`,
          href: routeLink(bus.routeId, bus.tripId),
          'aria-current': bus.tripId === selectedTrip && 'true',
        },
        h(
          'span',
          { class: 'row-main' },
          h('strong', {}, `To ${headsigns.get(bus.tripId)}`),
          h('span', { class: 'muted' }, bus.nextStop ? `Next: ${bus.nextStop.name}` : 'Next stop unknown'),
          !allEstimates && sourceTag(bus.source),
          confidenceNote(bus.confidence),
        ),
        bus.nextStopTime !== null &&
          h('span', { class: 'row-side' }, clockText(bus.nextStopTime), h('small', {}, untilText(bus.nextStopTime, nowMs))),
      ),
    )

  const none = next
    ? `No bus on this route right now. The next one leaves at ${clockText(next.time)}.`
    : departures.length > 0
      ? 'No bus on this route right now, and no more departures today.'
      : 'This route has no departures today.'

  return h(
    'div',
    {},
    sectionTitle('Buses now', allEstimates ? 'timetable' : undefined),
    buses.length > 0 ? h('ul', { class: 'list' }, ...buses.map(busRow)) : h('p', { class: 'pad' }, none),
    sectionTitle("Today's departures"),
    ...departureLists(departures, next, nowMs),
    h('p', { class: 'pad' }, h('a', { href: `check#${encodeURIComponent(file.id)}` }, 'Check these times at a stop')),
    ...stopLists(trips, timetable),
    ...reasons(file.trips),
  )
}

function departureLists(departures: ReturnType<typeof departuresToday>, next: (typeof departures)[number] | undefined, nowMs: number) {
  if (departures.length === 0) return [h('p', { class: 'pad' }, 'None.')]
  const groups = Map.groupBy(departures, ({ trip }) => `From ${trip.path.stops[0]!.name} to ${trip.headsign}`)
  return [...groups].flatMap(([title, list]) => [
    h('p', { class: 'muted pad' }, title),
    h(
      'ol',
      { class: 'times' },
      ...list.map((departure) => {
        const gone = departure.time < nowMs
        const state = departure === next ? ' next' : gone ? ' gone' : ''
        return h(
          'li',
          { class: `time${state}${faded(departure.confidence)}` },
          clockText(departure.time),
          h('span', { class: 'sr-only' }, `${gone ? ' left' : ''}${departure === next ? ' next' : ''}${departure.confidence === 'low' ? ' low confidence' : ''}`),
        )
      }),
    ),
  ])
}

function stopLists(trips: readonly PreparedTrip[], timetable: Timetable) {
  const lists = new Map(trips.map((trip) => [trip.path.stops.map((stop) => stop.id).join(), trip]))
  return [...lists.values()].flatMap((trip) => {
    const { stops } = trip.path
    const last = stops.at(-1)!.name
    return [
      sectionTitle(lists.size > 1 ? `Stops to ${trip.headsign}` : 'Stops'),
      h(
        'ol',
        { class: 'stops' },
        ...stops.map((stop) => h('li', {}, h('a', { href: stopLink(timetable.place(stop.id)!.id) }, stop.name))),
      ),
      last !== trip.headsign &&
        h('p', { class: 'muted pad' }, `The timetable lists no stops after ${last}, so buses leave the map there, before ${trip.headsign}.`),
    ]
  })
}

function reasons(trips: LoadedRoute['file']['trips']) {
  const rows = FLAGS.map((flag) => ({ flag, n: trips.filter((trip) => trip.flags.includes(flag)).length })).filter(({ n }) => n > 0)
  if (rows.length === 0) return []
  return [
    sectionTitle('Why this may be wrong'),
    h('ul', { class: 'reasons' }, ...rows.map(({ flag, n }) => h('li', {}, `${n} of ${count(trips.length, 'trip')}: ${FLAG_TEXT[flag]}.`))),
  ]
}

export function stopView(place: Place, trips: PreparedTrip[], timetable: Timetable, nowMs: number): HTMLElement {
  const arrivals = nextArrivals(trips, place.stopIds, nowMs)
  const row = ({ trip, time, confidence, isStart }: (typeof arrivals)[number]) =>
    h(
      'li',
      {},
      h(
        'a',
        { class: `row${faded(confidence)}`, href: routeLink(trip.routeId, trip.id) },
        h(
          'span',
          { class: 'row-main' },
          h('strong', {}, timetable.routes.get(trip.routeId)!.shortName),
          h('span', { class: 'muted' }, `To ${trip.headsign}${isStart ? ' · starts here' : ''}`),
          confidenceNote(confidence),
        ),
        h('span', { class: 'row-side' }, clockText(time), h('small', {}, untilText(time, nowMs))),
      ),
    )
  return h(
    'div',
    {},
    sectionTitle('Next arrivals', 'timetable'),
    arrivals.length > 0
      ? h('ul', { class: 'list' }, ...arrivals.map(row))
      : h('p', { class: 'pad' }, 'No buses are scheduled here today or tomorrow.'),
    sectionTitle('Routes at this stop'),
    h('ul', { class: 'list' }, ...place.routes.map((i) => routeRow(timetable.index.routes[i]!))),
  )
}
