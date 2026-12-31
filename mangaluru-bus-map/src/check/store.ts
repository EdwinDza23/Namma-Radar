import { fetchJson } from '../app/timetable.ts'
import type { RouteFile, TimetableIndex } from '../shared/format.ts'
import type { Bundle, Observation } from './observations.ts'

// --- Observations and approvals: small, and must survive a sudden close, so localStorage. ---

const OBSERVATIONS = 'check.observations'
const APPROVALS = 'check.approvals'

/** Throws when the saved text is damaged, so that it is never overwritten by an empty list. */
function read<T>(key: string, empty: T): T {
  const text = localStorage.getItem(key)
  return text === null ? empty : (JSON.parse(text) as T)
}
export const readObservations = () => read<Observation[]>(OBSERVATIONS, [])
export const writeObservations = (list: readonly Observation[]) => localStorage.setItem(OBSERVATIONS, JSON.stringify(list))

/** Approved minutes by `HourResult.key`. An approval counts only for exactly those minutes. */
export type Approvals = Record<string, number>
export const readApprovals = () => read<Approvals>(APPROVALS, {})
export const writeApprovals = (approvals: Approvals) => localStorage.setItem(APPROVALS, JSON.stringify(approvals))

// --- The timetable: too big for localStorage, so IndexedDB. ---

const STORE = 'timetable'

async function withStore<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('timetable-check', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode)
      const request = use(transaction.objectStore(STORE))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}
export const readBundle = () => withStore<Bundle | undefined>('readonly', (store) => store.get('current'))
export const saveBundle = (bundle: Bundle) => withStore('readwrite', (store) => store.put(bundle, 'current'))

const PARALLEL_LOADS = 6
const options = (seconds: number): RequestInit => ({ cache: 'no-cache', signal: AbortSignal.timeout(seconds * 1000) })

export const fetchIndex = () => fetchJson<TimetableIndex>('index.json', options(10))

/** Fetches every route, or fails: a timetable with holes is never saved. */
export async function fetchBundle(index: TimetableIndex, onProgress: (done: number) => void): Promise<Bundle> {
  const files: RouteFile[] = []
  const waiting = [...index.routes.entries()]
  let done = 0
  const worker = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const [i, route] = next
      const file = await fetchJson<RouteFile>(route.file, options(30))
      if (file.id !== route.id) throw new Error(`${route.file} belongs to another version of the timetable`)
      files[i] = file
      onProgress(++done)
    }
  }
  await Promise.all(Array.from({ length: PARALLEL_LOADS }, worker))
  return { index, files }
}
