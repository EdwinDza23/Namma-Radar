/**
 * The sidebar search box, shared by the browser tests.
 *
 * Everything that depends on the search box's label, tabs and result rows lives here, so a
 * redesign of `src/components/PlaceSearchBox.tsx` needs one change instead of one per test.
 */

/** The badge a result row carries, by the kind of result. */
const BADGE = { route: 'BMTC', stop: 'Stop', station: 'Metro' }

export const busSearch = (page) =>
  page.getByRole('combobox', { name: /^Search places, localities, .* bus routes, or stops$/ })

export const metroSearch = (page) =>
  page.getByRole('combobox', { name: 'Search places, Namma Metro lines, or stations' })

const exactly = (text) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)

/** Searches the app's own transit data, never the online place search, and opens the exact match. */
async function openResult(page, search, tab, kind, query, name = query) {
  await search.click()
  await search.fill(query)
  await page.getByRole('tab', { name: tab, exact: true }).click()
  const row = page
    .getByRole('listbox', { name: 'Search suggestions' })
    .getByRole('option')
    .filter({ has: page.locator('.ps-badge', { hasText: exactly(BADGE[kind]) }) })
    .filter({
      has: page.locator('.ps-primary', { hasText: name instanceof RegExp ? name : exactly(name) }),
    })
    .first()
  await row.click()
}

export const openBusRoute = (page, number) =>
  openResult(page, busSearch(page), 'BMTC', 'route', number)

export const openBusStop = (page, name) => openResult(page, busSearch(page), 'BMTC', 'stop', name)

/** `name` may be a pattern, for stations whose full name is longer than the usual query. */
export const openMetroStation = (page, query, name) =>
  openResult(page, metroSearch(page), 'Metro', 'station', query, name)
