import '../style.css'
import './check.css'
import { byId, h } from '../app/dom.ts'
import { search, searchable, type Searchable } from '../app/search.ts'
import { clockText, count } from '../app/text.ts'
import { dayFromDate, kolkataTime } from '../engine/time.ts'
import type { RouteFile } from '../shared/format.ts'
import {
  callsAround, compare, errorText, hourText, likelyCall, mergeObservations, MIN_OBSERVATIONS, observationKey,
  observationsFromCsv, observationsToCsv, resultsByHour, stopsOf, variantsOf,
  type Bundle, type Call, type HourResult, type Observation, type Variant,
} from './observations.ts'
import {
  fetchBundle, fetchIndex, readApprovals, readBundle, readObservations, saveBundle, writeApprovals, writeObservations,
} from './store.ts'

const TICK_MS = 5000
/** Stops a double tap from recording the next bus too. */
const PAUSE_MS = 3000
/** Long enough to read, and to undo a wrong tap. */
const FEEDBACK_MS = 20_000
const MAX_ROUTES = 8
const MAX_LISTED = 20

let bundle: Bundle | undefined
let files: ReadonlyMap<string, RouteFile> = new Map()
let routeNames: Searchable<string>[] = []
let problem = ''

let routeName = ''
let variants: Variant[] = []
let variant: Variant | undefined
let stopId = ''
/** Set when the user chose a scheduled time instead of the nearest. */
let picked: string | undefined
let shownCall: Call | undefined
let pausedUntil = 0
let listAll = false

const problemText = (error: unknown) => (error instanceof Error ? error.message : String(error))
const dateText = (ms: number) =>
  new Date(ms).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' })
const button = (text: string, click: () => void, className = 'button') =>
  h('button', { type: 'button', class: className, click }, text)

let feedbackTimer = 0
function feedback(text: string, undo?: () => void) {
  clearTimeout(feedbackTimer)
  feedbackTimer = window.setTimeout(() => byId('feedback').replaceChildren(), FEEDBACK_MS)
  byId('feedback').replaceChildren(h('span', {}, text), ...(undo ? [button('Undo', undo)] : []))
}

/** Reads, changes and saves the list. Another tab may have changed it, so it is always read again. */
function changeObservations(change: (list: Observation[]) => Observation[]): boolean {
  try {
    writeObservations(change(readObservations()))
  } catch (error) {
    feedback(`Not saved: this browser refused to store it (${problemText(error)}).`)
    return false
  }
  renderResults()
  return true
}
const remove = (key: string) => changeObservations((list) => list.filter((o) => observationKey(o) !== key))
const restore = (o: Observation) => changeObservations((list) => mergeObservations(list, [o]).observations)

// --- Record a bus ---

const routeInput = h('input', {
  id: 'route', type: 'search', placeholder: 'Route name or number', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
  input: () => renderRouteChoices(),
})
const routeChoices = h('ul', {})
const routeField = h('div', { class: 'field' })
const directionSelect: HTMLSelectElement = h('select', {
  id: 'direction',
  change: () => chooseVariant(variants[directionSelect.selectedIndex]),
})
const stopSelect: HTMLSelectElement = h('select', { id: 'stop', change: () => chooseStop(stopSelect.value) })
const callSelect = h('select', {
  id: 'call',
  change: () => {
    picked = callSelect.value || undefined
    tick()
  },
})
const callHint = h('p', { class: 'muted' })
const arrivedButton = button('Bus arrived now', recordBus, 'button main-action')
const directionField = h('div', { class: 'field' }, h('label', { for: 'direction' }, 'Direction'), directionSelect)
const stopField = h('div', { class: 'field' }, h('label', { for: 'stop' }, 'Your stop'), stopSelect)
const callField = h(
  'div',
  { class: 'field' },
  h('label', { for: 'call' }, 'Scheduled time to compare with'),
  callSelect,
  callHint,
  arrivedButton,
)

function buildRecord() {
  byId('record').replaceChildren(routeField, directionField, stopField, callField)
}

function renderRoute() {
  if (routeName) {
    routeField.replaceChildren(
      h('span', { class: 'label' }, 'Route'),
      h('div', { class: 'chosen' }, h('strong', {}, routeName), button('Change', () => chooseRoute(''))),
    )
  } else {
    routeInput.value = ''
    routeField.replaceChildren(h('label', { for: 'route' }, 'Route'), routeInput, routeChoices)
    renderRouteChoices()
  }
  directionField.hidden = !routeName
  stopField.hidden = callField.hidden = !variant
}

function renderRouteChoices() {
  const query = routeInput.value.trim()
  const found = search(query, routeNames)
  const rows = found.slice(0, MAX_ROUTES).map((name) =>
    h('li', {}, button(name, () => {
      chooseRoute(name)
      directionSelect.focus()
    }, 'row')),
  )
  const more = found.length - rows.length
  if (query && found.length === 0) rows.push(h('li', { class: 'muted' }, `No route matches “${query}”.`))
  if (more > 0) rows.push(h('li', { class: 'muted' }, `${more} more. Type more letters to narrow this down.`))
  routeChoices.replaceChildren(...rows)
}

function chooseRoute(name: string) {
  routeName = name
  variants = bundle && name ? variantsOf(bundle, name) : []
  directionSelect.replaceChildren(...variants.map((v) => h('option', {}, `${v.from} to ${v.towards}`)))
  chooseVariant(variants[0])
}

function chooseVariant(next: Variant | undefined) {
  variant = next
  const stops = bundle && next ? stopsOf(bundle, files.get(next.routeId)!, next.direction) : []
  stopSelect.replaceChildren(
    h('option', { value: '' }, 'Choose your stop'),
    ...stops.map((stop, i) => h('option', { value: stop.id }, `${i + 1}. ${stop.name}`)),
  )
  renderRoute()
  chooseStop('')
}

function chooseStop(id: string) {
  stopId = id
  stopSelect.value = id
  picked = undefined
  // Kept in the address, so that the choice survives when the phone closes the tab.
  const parts = variant ? [variant.routeId, String(variant.direction), id] : []
  history.replaceState(null, '', parts.length > 0 ? `#${parts.map(encodeURIComponent).join('/')}` : location.pathname)
  tick()
}

function openFromAddress() {
  let parts: string[]
  try {
    parts = location.hash.slice(1).split('/').map(decodeURIComponent)
  } catch {
    parts = []
  }
  const [routeId, direction, stop = ''] = parts
  const route = bundle?.index.routes.find((row) => row.id === routeId)
  chooseRoute(route?.shortName ?? '')
  const i = variants.findIndex((v) => v.routeId === routeId && (!direction || v.direction === Number(direction)))
  if (i < 0) return
  directionSelect.selectedIndex = i
  chooseVariant(variants[i])
  if ([...stopSelect.options].some((option) => option.value === stop)) chooseStop(stop)
}

let shownOptions = ''
/** Updates everything that depends on the time. */
function tick() {
  if (!bundle || !variant) return
  const nowMs = Date.now()
  const calls = stopId ? callsAround(bundle, files.get(variant.routeId)!, variant.direction, stopId, nowMs) : []
  let recorded: ReadonlyMap<string, Observation>
  try {
    recorded = new Map(readObservations().map((o) => [observationKey(o), o]))
  } catch {
    recorded = new Map()
  }
  const free = (call: Call) => !recorded.has(observationKey(call))
  shownCall =
    calls.find((call) => observationKey(call) === picked && free(call)) ??
    likelyCall(calls, new Set(recorded.keys()), nowMs)

  const options = [
    { value: '', text: calls.length > 0 ? 'Choose a time' : 'None', disabled: false },
    ...calls.map((call) => {
      const seen = recorded.get(observationKey(call))
      return {
        value: observationKey(call),
        text: `${clockText(call.scheduled)}${seen ? ` (recorded ${clockText(seen.actual)})` : ''}`,
        disabled: seen !== undefined,
      }
    }),
  ]
  // Replacing the options would close the list while someone is choosing.
  const signature = JSON.stringify(options)
  if (signature !== shownOptions) {
    shownOptions = signature
    callSelect.replaceChildren(...options.map((o) => h('option', { value: o.value, disabled: o.disabled }, o.text)))
  }
  callSelect.value = shownCall ? observationKey(shownCall) : ''
  callSelect.disabled = calls.length === 0

  arrivedButton.textContent = shownCall?.isStart ? 'Bus left now' : 'Bus arrived now'
  arrivedButton.disabled = !shownCall || nowMs < pausedUntil
  const { index } = bundle
  const day = kolkataTime(nowMs).day
  callHint.textContent = shownCall
    ? `${shownCall.isStart ? 'The trip starts here, so tap when the bus leaves. ' : ''}If you tap now: ${errorText((nowMs - shownCall.scheduled) / 1000)}.`
    : !stopId
      ? 'Choose your stop first.'
      : day > dayFromDate(index.validTo) || day < dayFromDate(index.validFrom)
        ? 'The timetable does not cover today. It needs updating.'
        : calls.length > 0
          ? 'No unrecorded bus is scheduled within 30 minutes of now. If you know which bus this is, choose its time.'
          : 'No bus is scheduled here within 90 minutes of now, so there is nothing to compare with.'
}

function recordBus() {
  const nowMs = Date.now()
  if (!variant || !shownCall || nowMs < pausedUntil) return
  const { isStart, ...call } = shownCall
  const observation: Observation = {
    ...call,
    routeId: variant.routeId,
    direction: variant.direction,
    routeName,
    towards: variant.towards,
    stopId,
    stopName: bundle!.index.stops.find(([id]) => id === stopId)![1],
    actual: Math.floor(nowMs / 1000) * 1000,
  }
  if (!changeObservations((list) => mergeObservations(list, [observation]).observations)) return
  picked = undefined
  pausedUntil = nowMs + PAUSE_MS
  setTimeout(tick, PAUSE_MS + 50)
  tick()
  const late = errorText((observation.actual - observation.scheduled) / 1000)
  feedback(`Saved: ${isStart ? 'left' : 'arrived'} ${clockText(nowMs)}, scheduled ${clockText(observation.scheduled)}, ${late}.`, () => {
    if (!remove(observationKey(observation))) return
    pausedUntil = 0
    tick()
    feedback('Removed.')
  })
}

// --- Results, suggestions and the list ---

function renderResults() {
  let observations: Observation[]
  let approvals: Record<string, number>
  try {
    observations = readObservations()
    approvals = readApprovals()
  } catch (error) {
    byId('results').replaceChildren(
      h('p', { class: 'pad' }, `Your saved observations cannot be read (${problemText(error)}). They were left as they are, and nothing new can be saved.`),
    )
    return
  }
  if (!bundle) return renderObservations(observations, 0)

  const compared = observations.map((o) => compare(bundle!, files, o)).filter((item) => item !== null)
  const results = resultsByHour(compared, files)
  renderSuggestions(results, approvals)
  renderTable(results)
  renderObservations(observations, observations.length - compared.length)
}

const routeTitle = ({ routeId, direction }: HourResult) => {
  const { shortName } = bundle!.index.routes.find((route) => route.id === routeId)!
  const v = variantsOf(bundle!, shortName).find((item) => item.routeId === routeId && item.direction === direction)!
  return `${shortName}: ${v.from} to ${v.towards}`
}
const hours = (hour: number) => `${hourText(hour)}–${hourText(hour + 1)}`
const minutesText = (minutes: number) => `${Math.abs(minutes)} min ${minutes > 0 ? 'later' : 'earlier'}`

function renderSuggestions(results: HourResult[], approvals: Record<string, number>) {
  const suggested = results.filter((result) => result.suggestion)
  const approved = suggested.filter((result) => approvals[result.key] === result.suggestion!.minutes)
  const setApproval = (result: HourResult, on: boolean) => {
    try {
      const { [result.key]: _, ...others } = readApprovals()
      writeApprovals(on ? { ...others, [result.key]: result.suggestion!.minutes } : others)
    } catch (error) {
      feedback(`Not saved: this browser refused to store it (${problemText(error)}).`)
    }
    renderResults()
  }
  const card = (result: HourResult) => {
    const { minutes } = result.suggestion!
    const isApproved = approved.includes(result)
    return h(
      'li',
      { class: 'card' },
      h('strong', {}, routeTitle(result)),
      h('span', {}, minutes === 0
        ? `Remove the correction from trips that start ${hours(result.hour)}.`
        : `Move trips that start ${hours(result.hour)} to ${minutesText(minutes)} than the original timetable.`),
      h('span', { class: 'muted' }, `${evidence(result)}, from ${errorText(result.earliest)} to ${errorText(result.latest)}.`),
      isApproved && h('strong', {}, 'Approved, not applied yet'),
      button(isApproved ? 'Withdraw approval' : 'Approve', () => setApproval(result, !isApproved)),
    )
  }
  const download = () => {
    const shiftTimes = approved.map((result) => ({
      ...result.suggestion,
      reason: `Median of ${evidence(result)}, approved ${dateText(Date.now())}`,
    }))
    saveFile('approved-corrections.json', 'application/json', `${JSON.stringify({ shiftTimes }, null, 2)}\n`)
    feedback('Downloaded. Nothing has changed yet.')
  }
  byId('suggestions').replaceChildren(
    ...(suggested.length > 0 ? [h('h2', {}, 'Suggested corrections'), h('ul', {}, ...suggested.map(card))] : []),
    ...(approved.length > 0
      ? [
          h('div', { class: 'buttons' }, button(`Download ${count(approved.length, 'approved correction')}`, download)),
          h('p', { class: 'muted pad' }, 'To apply them, run these on your computer, one after the other: npm run corrections -- "path to the file", npm run data:offline, npm run check.'),
        ]
      : []),
  )
}

const evidence = (result: HourResult) => `${count(result.count, 'observation')} on ${count(result.days, 'day')}`

function renderTable(results: HourResult[]) {
  if (results.length === 0) {
    byId('results').replaceChildren(
      h('h2', {}, 'Results'),
      h('p', { class: 'pad' }, `Nothing to show yet. After ${MIN_OBSERVATIONS} observations for one route and hour, a correction can be suggested.`),
    )
    return
  }
  const rows = [...Map.groupBy(results, routeTitle)]
    .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
    .flatMap(([title, group]) => [
      h('tr', {}, h('th', { colspan: '3', scope: 'colgroup' }, title)),
      ...group.map((result) =>
        h('tr', {}, h('th', { scope: 'row' }, hours(result.hour)), h('td', {}, errorText(result.median)), h('td', {}, String(result.count))),
      ),
    ])
  byId('results').replaceChildren(
    h('h2', {}, 'Results'),
    h(
      'table',
      { class: 'results' },
      h('thead', {}, h('tr', {}, ...['Trip starts', 'Median error', 'Observations'].map((text) => h('th', { scope: 'col' }, text)))),
      h('tbody', {}, ...rows),
    ),
    h('p', { class: 'muted pad' }, 'The hour is when the bus starts its trip, not when it reaches your stop. A median is the middle value, so one very late bus does not distort it.'),
  )
}

function renderObservations(observations: Observation[], outdated: number) {
  const latest = observations.toReversed()
  const shown = listAll ? latest : latest.slice(0, MAX_LISTED)
  const row = (o: Observation) =>
    h(
      'li',
      { class: 'row' },
      h(
        'span',
        { class: 'row-main' },
        h('strong', {}, `${o.routeName} to ${o.towards}`),
        h('span', {}, `${o.stopName}, ${dateText(o.actual)}`),
        h('span', { class: 'muted' }, `Scheduled ${clockText(o.scheduled)}, actual ${clockText(o.actual)}: ${errorText((o.actual - o.scheduled) / 1000)}`),
      ),
      button('Delete', () => {
        if (!remove(observationKey(o))) return
        tick()
        feedback('Observation deleted.', () => {
          if (!restore(o)) return
          tick()
          feedback('Put back.')
        })
      }),
    )
  const fileInput = h('input', { type: 'file', accept: '.csv,text/csv', hidden: true, change: () => void importFile(fileInput) })
  byId('observations').replaceChildren(
    h('h2', {}, `Your observations (${observations.length})`),
    outdated > 0 &&
      h('p', { class: 'muted pad' }, `${count(outdated, 'observation')} left out of the results: the timetable has changed for ${outdated === 1 ? 'that bus' : 'those buses'}.`) || '',
    h('ul', {}, ...shown.map(row)),
    h(
      'div',
      { class: 'buttons' },
      shown.length < latest.length && button(`Show all ${latest.length}`, () => {
        listAll = true
        renderResults()
      }),
      observations.length > 0 && button('Export CSV', () => {
        saveFile('bus-observations.csv', 'text/csv', observationsToCsv(observations))
        feedback(`Exported ${count(observations.length, 'observation')}.`)
      }),
      button('Import CSV', () => fileInput.click()),
      fileInput,
    ),
    h('p', { class: 'muted pad' }, 'Observations are kept only in this browser. Clearing its data deletes them, so export them now and then.'),
  )
}

async function importFile(input: HTMLInputElement) {
  const file = input.files?.[0]
  if (!file) return
  try {
    const { observations, problems } = observationsFromCsv(await file.text())
    let added = 0
    const saved = changeObservations((list) => {
      const merged = mergeObservations(list, observations)
      added = merged.added
      return merged.observations
    })
    if (!saved) return
    tick()
    const known = observations.length - added
    feedback(
      [
        `Imported ${count(added, 'observation')}.`,
        known > 0 && `${known} already here.`,
        problems.length > 0 && `${count(problems.length, 'row')} skipped. ${problems.slice(0, 3).join('. ')}.`,
      ].filter(Boolean).join(' '),
    )
  } catch (error) {
    feedback(`Not imported. ${problemText(error)}`)
  } finally {
    input.value = ''
  }
}

function saveFile(name: string, type: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  h('a', { href: url, download: name }).click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

// --- The timetable, and working offline ---

function useBundle(next: Bundle) {
  bundle = next
  files = new Map(next.files.map((file) => [file.id, file]))
  const names = Map.groupBy(next.index.routes, (route) => route.shortName)
  routeNames = [...names].map(([name, routes]) => searchable(name, name, ...routes.map((route) => route.longName)))
  // Keeps what was chosen, as far as it still exists.
  openFromAddress()
  renderResults()
}

function showOffline(text: string, retry = false) {
  const sample = bundle?.index.sample ? 'Sample data: these routes and stops are invented. ' : ''
  byId('offline').replaceChildren(
    h('div', { class: `banner${problem ? ' error' : ''}` }, h('span', {}, sample + text), retry && button('Try again', () => void prepare())),
  )
}

/** Saves the page itself. Returns why it cannot be opened offline, or an empty string when it can. */
async function savePage(): Promise<string> {
  if (import.meta.env.DEV) return 'This is the development version, which needs the server. For offline use, run “npm run check”.'
  if (!('serviceWorker' in navigator))
    return 'This address does not allow offline pages. Keep this tab open: it works without a connection until you close or reload it.'
  const base = import.meta.env.BASE_URL
  const registration = await navigator.serviceWorker.register(`${base}check-sw.js`, { scope: `${base}check` })
  const worker = registration.installing ?? registration.waiting ?? registration.active!
  await new Promise<void>((resolve, reject) => {
    const look = () => {
      if (worker.state === 'activated') resolve()
      if (worker.state === 'redundant') reject(new Error('the page could not be saved'))
    }
    worker.addEventListener('statechange', look)
    look()
  })
  return ''
}

/** Shows the saved timetable at once, then looks for a newer one. */
async function prepare() {
  problem = ''
  if (!bundle) {
    showOffline('Loading the timetable…')
    const saved = await readBundle().catch(() => undefined)
    if (saved) useBundle(saved)
  }
  let online = true
  try {
    const index = await fetchIndex().catch((error: unknown) => {
      if (!bundle) throw error
      online = false
      return bundle.index
    })
    if (index.generatedAt !== bundle?.index.generatedAt) {
      const next = await fetchBundle(index, (done) => showOffline(`Saving the timetable for offline use… ${done}/${index.routes.length}`))
      useBundle(next)
      await saveBundle(next)
    }
  } catch (error) {
    console.error(error)
    problem = problemText(error)
    showOffline(
      bundle
        ? `The latest timetable could not be saved (${problem}). The one shown may be missing after you close this page.`
        : 'The timetable could not be loaded. If you have not made it yet, run “npm run data”.',
      true,
    )
    return
  }
  const made = `Timetable made on ${dateText(Date.parse(bundle!.index.generatedAt))}.`
  try {
    // Without a connection, this page came from the saved copy, or is already open.
    const limit = online || navigator.serviceWorker?.controller ? (online ? await savePage() : '') : 'Keep this tab open: this page is not saved for offline use.'
    showOffline(limit ? `${made} ${limit}` : `Ready to use offline. ${made}`)
  } catch (error) {
    console.error(error)
    problem = problemText(error)
    showOffline(`This page could not be saved for offline use (${problem}). Keep this tab open.`, true)
  }
}

buildRecord()
renderRoute()
renderResults()
window.addEventListener('storage', () => {
  renderResults()
  tick()
})
window.addEventListener('hashchange', openFromAddress)
document.addEventListener('visibilitychange', () => !document.hidden && tick())
setInterval(() => !document.hidden && tick(), TICK_MS)
// Asks the browser not to clear the observations when space runs low.
void navigator.storage?.persist?.().catch(() => false)
void prepare()
