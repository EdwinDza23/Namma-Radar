/**
 * The sidebar search box, shared by the browser tests.
 *
 * Everything that depends on the search box's label, tabs and result rows lives here, so a
 * redesign of `src/components/PlaceSearchBox.tsx` needs one change instead of one per test.
 */

export const busSearch = (page) =>
  page.getByRole('combobox', { name: /^Search places, localities, .* bus routes, or stops$/ })

export const metroSearch = (page) =>
  page.getByRole('combobox', { name: 'Search places, Namma Metro lines, or stations' })

const exactly = (text) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)

/** Searches the app's own transit data, never the online place search, and opens the exact match. */
async function openResult(page, search, tab, badge, query, name = query) {
  await search.click()
  await search.fill(query)
  await page.getByRole('tab', { name: tab, exact: true }).click()
  const row = page
    .getByRole('listbox', { name: 'Search suggestions' })
    .getByRole('option')
    .filter({ has: page.locator('.ps-badge', { hasText: exactly(badge) }) })
    .filter({
      has: page.locator('.ps-primary', { hasText: name instanceof RegExp ? name : exactly(name) }),
    })
    .first()
  await row.click()
}

/** `operator` names the search tab and the badge of the routes: BMTC, or Private Bus in Mangaluru. */
export const openBusRoute = (page, number, operator = 'BMTC') =>
  openResult(page, busSearch(page), operator, operator, number)

export const openBusStop = (page, name) => openResult(page, busSearch(page), 'BMTC', 'Stop', name)

/** `name` may be a pattern, for stations whose full name is longer than the usual query. */
export const openMetroStation = (page, query, name) =>
  openResult(page, metroSearch(page), 'Metro', 'Metro', query, name)
