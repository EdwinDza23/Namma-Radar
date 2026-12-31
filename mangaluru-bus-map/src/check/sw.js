// Lets /check open without a connection. vite.config.ts fills in the version and
// the files. The timetable itself is in IndexedDB, not here.
const CACHE = 'check-__VERSION__'
const PAGE = 'check.html'
const FILES = [PAGE, ...__FILES__]

self.addEventListener('install', (event) => {
  const save = async () => {
    const cache = await caches.open(CACHE)
    await cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' })))
    await self.skipWaiting()
  }
  event.waitUntil(save())
})

self.addEventListener('activate', (event) => {
  const tidy = async () => {
    const names = await caches.keys()
    await Promise.all(names.filter((name) => name.startsWith('check-') && name !== CACHE).map((name) => caches.delete(name)))
    await self.clients.claim()
  }
  event.waitUntil(tidy())
})

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return
  const answer = async () => {
    const cache = await caches.open(CACHE)
    // Servers may send "Vary: Origin", which would hide the saved scripts from the page.
    const saved = await cache.match(event.request.mode === 'navigate' ? PAGE : event.request, { ignoreVary: true })
    return saved ?? fetch(event.request)
  }
  event.respondWith(answer())
})
