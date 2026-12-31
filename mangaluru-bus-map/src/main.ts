import './style.css'
import { byId, h } from './app/dom.ts'
import { BusMap } from './app/map.ts'
import { nearestPlaces, type Place } from './app/places.ts'
import { search } from './app/search.ts'
import { count, dateText } from './app/text.ts'
import { Timetable, type LoadedRoute } from './app/timetable.ts'
import { loadingMessage, message, nearView, panelHeader, routeLink, routeView, searchView, stopLink, stopView } from './app/views.ts'
import { SOURCE_TEXT, type BusPosition, type PositionSourceName, type PreparedTrip } from './engine/positions.ts'
import { TimetableSource, type PositionSource } from './engine/source.ts'
import { dayFromDate, kolkataTime, weekdayBit } from './engine/time.ts'
import { ALL_DAYS } from './shared/format.ts'
import type { LatLon } from './shared/geo.ts'

/** The README explains how to add a live source here. */
const source: PositionSource = new TimetableSource()

const PANEL_REFRESH_MS = 5000
const NEAR_LIMIT = 10
const NEAR_MAX_M = 5000
const SUNDAY = (ALL_DAYS + 1) / 2

type View =
  | { name: 'home' }
  | { name: 'near' }
  | { name: 'stop'; id: string }
  | { name: 'route'; id: string; tripId: string | undefined }

const app = byId('app')
const panel = byId('panel')
const searchBox = byId<HTMLInputElement>('search')

let timetable: Timetable | undefined
let view: View = { name: 'home' }
/** Set once the route files that the current view needs have arrived. */
let viewRoutes: LoadedRoute[] | undefined
let viewFailed = false
let restFailed = 0
let restDone = false
let backgroundFailed = false
let userLocation: { at: LatLon; accuracyM: number } | 'none' | 'finding' | { error: string } = 'none'

const map = createMap()

function createMap(): BusMap | undefined {
  try {
    return new BusMap(byId('map'), {
      onBus: ({ routeId, tripId }) => (location.hash = routeLink(routeId, tripId)),
      onStop: (id) => (location.hash = stopLink(id)),
      onBackgroundProblem(failed) {
        if (backgroundFailed === failed) return
        backgroundFailed = failed
        showBanners()
      },
    })
  } catch (error) {
    // No WebGL. Search, departures and arrivals still work.
    console.error(error)
    byId('map').replaceChildren(message('This browser cannot draw the map. You can still search for routes and stops.'))
    return undefined
  }
}

function readHash(): View {
  const [name, id, tripId] = location.hash.slice(2).split('/').map((part) => {
    try {
      return decodeURIComponent(part)
    } catch {
      return part
    }
  })
  if (name === 'route' && id) return { name, id, tripId }
  if (name === 'stop' && id) return { name, id }
  return name === 'near' ? { name } : { name: 'home' }
}

const viewPlace = () => (view.name === 'stop' ? timetable?.place(view.id) : undefined)
const pathPlaces = (trips: readonly PreparedTrip[]): Place[] => [
  ...new Set(trips.flatMap((trip) => trip.path.stops.map((stop) => timetable!.place(stop.id)!))),
]

/** Trips whose buses are on the map: those of the open route or stop, or all of them. */
function shownTrips(): PreparedTrip[] {
  const isDetail = view.name === 'route' || view.name === 'stop'
  const routes = isDetail ? (viewRoutes ?? []) : [...(timetable?.loaded.values() ?? [])]
  return routes.flatMap((route) => route.trips)
}

// --- Navigation ---

async function openView() {
  const previous = view
  view = readHash()
  const current = view
  const sameRoute = previous.name === 'route' && view.name === 'route' && previous.id === view.id && viewRoutes
  if (sameRoute) {
    render()
    followBus()
    return
  }
  viewRoutes = undefined
  viewFailed = false
  panel.scrollTop = 0
  map?.clearSelection()
  map?.follow(undefined)
  if (view.name === 'home') map?.returnHomeIfFar()
  render()
  showNearOnMap()
  if (view.name !== 'home') panel.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true })
  if (!timetable) return

  const place = viewPlace()
  const routeIds =
    view.name === 'route'
      ? timetable.routes.has(view.id) ? [view.id] : []
      : (place?.routes.map((i) => timetable!.index.routes[i]!.id) ?? [])
  if (routeIds.length === 0) return
  if (place) {
    map?.setStops([place])
    map?.fit([place.at])
  }
  try {
    const routes = await Promise.all(routeIds.map((id) => timetable!.route(id)))
    if (view !== current) return
    viewRoutes = routes
    if (view.name === 'route') {
      const { trips } = routes[0]!
      map?.setRoute(trips, pathPlaces(trips))
      followBus()
    }
  } catch {
    if (view !== current) return
    viewFailed = true
  }
  render()
}

/** Follows the chosen bus. One that is not running has no position, so the whole route stays in view. */
function followBus() {
  const tripId = view.name === 'route' ? view.tripId : undefined
  const trip = viewRoutes?.[0]?.trips.find((candidate) => candidate.id === tripId)
  map?.follow(trip && source.positions([trip], Date.now())[0])
}

// --- Panel ---

function panelContent(nowMs: number): HTMLElement[] | null {
  const query = searchBox.value.trim()
  if (!timetable) return view.name === 'home' && !query ? null : [loadingMessage('Loading the timetable…')]
  if (query) {
    const routes = search(query, timetable.routeSearch)
    return [searchView(query, routes, search(query, timetable.placeSearch), timetable)]
  }
  switch (view.name) {
    case 'home':
      return null
    case 'near':
      return [panelHeader('Stops near you', ''), nearContent(timetable)]
    case 'route': {
      const route = timetable.routes.get(view.id)
      if (!route) return [panelHeader('Route not found', ''), message('This route is not in the timetable. It may have been removed in an update.')]
      const body = viewRoutes
        ? routeView(viewRoutes[0]!, source.positions(viewRoutes[0]!.trips, nowMs), view.tripId, timetable, nowMs)
        : routeProblem('Loading this route…')
      return [panelHeader(route.shortName, route.longName), body]
    }
    case 'stop': {
      const place = viewPlace()
      if (!place) return [panelHeader('Stop not found', ''), message('This stop is not in the timetable. It may have been removed in an update.')]
      const body = viewRoutes
        ? stopView(place, viewRoutes.flatMap((route) => route.trips), timetable, nowMs)
        : routeProblem('Loading arrivals…')
      return [panelHeader(place.name, count(place.routes.length, 'route')), body]
    }
  }
}

function routeProblem(loading: string): HTMLElement {
  return viewFailed
    ? message('This part of the timetable could not be loaded. Check your connection.', () => void openView())
    : loadingMessage(loading)
}

function nearContent(data: Timetable): HTMLElement {
  if (userLocation === 'none') return message('Find the stops closest to you. Your location stays on this device.', findLocation, 'Use my location')
  if (userLocation === 'finding') return loadingMessage('Finding your location…')
  if ('error' in userLocation) return message(userLocation.error, findLocation)
  const near = nearPlaces()
  if (near.length === 0) return message('There are no bus stops from this timetable within 5 km of you.', findLocation, 'Check again')
  return nearView(near, userLocation.accuracyM, data)
}

let shownHtml = ''
function render() {
  const nowMs = Date.now()
  const content = panelContent(nowMs)
  app.dataset.view = searchBox.value.trim() ? 'search' : view.name
  document.title = [panelTitle(), 'Mangaluru Bus Map'].filter(Boolean).join(' – ')
  const html = content?.map((element) => element.outerHTML).join('') ?? ''
  if (html !== shownHtml) {
    shownHtml = html
    // Keep keyboard users where they are when times change.
    const focused = panel.contains(document.activeElement) ? document.activeElement?.getAttribute('href') : null
    panel.replaceChildren(...(content ?? []))
    if (focused) panel.querySelector<HTMLElement>(`[href="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true })
  }
  panel.hidden = content === null
  showNotice(nowMs)
  moveBuses(nowMs)
}

function panelTitle(): string | undefined {
  if (view.name === 'route') return timetable?.routes.get(view.id)?.shortName
  if (view.name === 'near') return 'Stops near you'
  return viewPlace()?.name
}

// --- Map, status and messages ---

let lastMove = 0
function moveBuses(nowMs: number) {
  lastMove = performance.now()
  const buses = source.positions(shownTrips(), nowMs)
  map?.setBuses(buses, view.name === 'route' ? view.tripId : undefined)
  if (!timetable) return
  const isDetail = view.name === 'route' || view.name === 'stop'
  const loading = isDetail ? !viewRoutes && !viewFailed : !restDone
  const total = timetable.index.routes.length
  const text = loading
    ? isDetail ? 'Loading buses…' : `${count(buses.length, 'bus', 'buses')} · loading routes ${timetable.loaded.size}/${total}`
    : buses.length > 0
      ? count(buses.length, 'bus', 'buses')
      : (isDetail ? viewFailed : restFailed > 0)
        ? 'Buses could not be loaded'
        : 'No buses scheduled right now'
  const faded = buses.some((bus) => bus.confidence === 'low')
  setStatus(sourcesText(buses), text, faded)
}

/** "Timetable estimate", or how many buses there are of each kind once some have GPS. */
function sourcesText(buses: readonly BusPosition[]): string {
  if (buses.every((bus) => bus.source === 'timetable')) return SOURCE_TEXT.timetable
  return (Object.keys(SOURCE_TEXT) as PositionSourceName[])
    .map((name) => ({ name, n: buses.filter((bus) => bus.source === name).length }))
    .filter(({ n }) => n > 0)
    .map(({ name, n }) => `${SOURCE_TEXT[name]}: ${n}`)
    .join(' · ')
}

let shownStatus = ''
function setStatus(sources: string, text: string, faded: boolean) {
  const key = `${sources}|${text}|${faded}`
  if (key === shownStatus) return
  shownStatus = key
  byId('status').replaceChildren(
    h('strong', {}, sources),
    h('span', {}, text),
    ...(faded ? [h('span', { class: 'muted' }, 'Faded = low confidence')] : []),
  )
}

const NOTICE = byId('notice').textContent!.trim()
function showNotice(nowMs: number) {
  const isSunday = weekdayBit(kolkataTime(nowMs).day) === SUNDAY
  const text = isSunday ? `${NOTICE} Sunday timings are unverified.` : NOTICE
  if (byId('notice').textContent !== text) byId('notice').textContent = text
}

function showBanners() {
  const banners: HTMLElement[] = []
  const add = (text: string, retry?: () => void) =>
    banners.push(h('div', { class: 'banner' }, h('span', {}, text), ...(retry ? [h('button', { type: 'button', click: retry }, 'Try again')] : [])))
  if (timetable) {
    const { index } = timetable
    const { day } = kolkataTime(Date.now())
    if (index.sample) add('Sample data: these routes, stops and buses are invented.')
    if (day > dayFromDate(index.validTo)) add(`This timetable ended on ${dateText(index.validTo)}, so no buses are shown. It needs updating.`)
    if (day < dayFromDate(index.validFrom)) add(`This timetable starts on ${dateText(index.validFrom)}, so no buses are shown yet.`)
    if (restFailed > 0) add(`${count(restFailed, 'route')} could not be loaded, so some buses are missing.`, () => void loadRest())
  }
  if (backgroundFailed) add('The background map is not loading. Check your connection.', () => map?.retryBackground())
  byId('banners').replaceChildren(...banners)
}

function nearPlaces(): { place: Place; metres: number }[] {
  if (!timetable || typeof userLocation !== 'object' || !('at' in userLocation)) return []
  return nearestPlaces(timetable.places, userLocation.at, NEAR_LIMIT).filter(({ metres }) => metres <= NEAR_MAX_M)
}

function showNearOnMap() {
  if (view.name !== 'near' || typeof userLocation !== 'object' || !('at' in userLocation)) return
  const places = nearPlaces().map(({ place }) => place)
  map?.setStops(places)
  map?.fit([userLocation.at, ...places.map((place) => place.at)])
}

function findLocation() {
  const finish = (result: typeof userLocation) => {
    userLocation = result
    if (typeof result === 'object' && 'at' in result) {
      map?.setUser(result.at)
      showNearOnMap()
    }
    render()
  }
  if (!window.isSecureContext || !navigator.geolocation) {
    finish({ error: 'Your location only works on https pages or on localhost. You can search for a stop instead.' })
    return
  }
  finish('finding')
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => finish({ at: [coords.latitude, coords.longitude], accuracyM: coords.accuracy }),
    ({ code, PERMISSION_DENIED }) =>
      finish({
        error:
          code === PERMISSION_DENIED
            ? 'Location is blocked for this page. Allow it in your browser settings, or search for a stop.'
            : 'Your location could not be found. Check that location is turned on, or search for a stop.',
      }),
    { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
  )
}

// --- Start ---

async function loadRest() {
  if (!timetable) return
  restDone = false
  restFailed = 0
  showBanners()
  restFailed = await timetable.loadRest()
  restDone = true
  showBanners()
  if (viewFailed) await openView()
  else render()
}

async function start() {
  byId('banners').replaceChildren(h('div', { class: 'banner' }, h('span', { class: 'loading' }, 'Loading the timetable…')))
  try {
    timetable = await Timetable.load()
  } catch (error) {
    console.error(error)
    byId('banners').replaceChildren(
      h(
        'div',
        { class: 'banner error' },
        h('span', {}, 'The timetable could not be loaded. If you have not made it yet, run “npm run data”.'),
        h('button', { type: 'button', click: () => void start() }, 'Try again'),
      ),
    )
    return
  }
  showBanners()
  map?.setPlaces(timetable.places)
  // The open route or stop comes first; the others follow.
  await openView()
  await loadRest()
}

window.addEventListener('hashchange', () => {
  searchBox.value = ''
  void openView()
})
window.addEventListener('online', () => {
  if (backgroundFailed) map?.retryBackground()
  if (restFailed > 0) void loadRest()
})
searchBox.addEventListener('input', () => {
  panel.scrollTop = 0
  render()
})
searchBox.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return
  searchBox.value = ''
  render()
})
searchBox.form!.addEventListener('submit', (event) => {
  event.preventDefault()
  searchBox.blur()
})
// Choosing the page that is already open does not change the address.
panel.addEventListener('click', (event) => {
  const link = (event.target as Element).closest('a')
  if (link && link.getAttribute('href') === location.hash && searchBox.value) {
    searchBox.value = ''
    render()
  }
})
byId('near').addEventListener('click', () => {
  searchBox.value = ''
  if (view.name !== 'near') location.hash = '#/near'
  findLocation()
})

function frame() {
  if (performance.now() - lastMove >= (map?.frameMs() ?? 1000)) moveBuses(Date.now())
  requestAnimationFrame(frame)
}
setInterval(() => {
  if (!document.hidden && !searchBox.value.trim()) render()
}, PANEL_REFRESH_MS)
// The date can change while the page is open.
setInterval(() => timetable && restDone && showBanners(), 60_000)

requestAnimationFrame(frame)
void start()
