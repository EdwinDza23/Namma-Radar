/** Other spellings of names in the timetable. */
const ALIASES: Record<string, string> = { mangaluru: 'mangalore', moodabidri: 'moodbidri', moodabidre: 'moodbidri' }

/** Lower-case words, with spellings that vary (Mulky/Mulki, Talapady/Thalapady) made the same. */
export function searchWords(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((word) =>
    (ALIASES[word] ?? word).replace(/th/g, 't').replace(/y/g, 'i').replace(/(\p{L})\1+/gu, '$1'),
  )
}

export interface Searchable<T> {
  item: T
  /** The most important name first. */
  names: string[][]
}

export function searchable<T>(item: T, ...names: string[]): Searchable<T> {
  return { item, names: names.map(searchWords) }
}

/** 0 is best; null is no match. */
function score(query: string[], names: string[][]): number | null {
  const joined = query.join('')
  for (const [i, name] of names.entries()) {
    const whole = name.join('')
    if (whole === joined) return i
    if (whole.startsWith(joined)) return 10 + i
  }
  // Each typed word has to start a word in one of the names.
  const words = names.flat()
  if (query.every((part) => words.some((word) => word.startsWith(part)))) return 20
  return joined.length >= 3 && names.some((name) => name.join('').includes(joined)) ? 30 : null
}

/** Best matches first; equal matches keep their order. */
export function search<T>(text: string, items: readonly Searchable<T>[]): T[] {
  const query = searchWords(text)
  if (query.length === 0) return []
  return items
    .map(({ item, names }) => ({ item, score: score(query, names) }))
    .filter((match) => match.score !== null)
    .sort((a, b) => a.score! - b.score!)
    .map((match) => match.item)
}
