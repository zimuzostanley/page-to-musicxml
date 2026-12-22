// The reader caches its models separately, with resumable range requests.
const prefix = 'page-to-musicxml-static-' + self.registration.scope + '-'
const current = prefix + version
const urls = new Map(
  Object.entries(paths).map(([path, integrity]) => [new URL(path, self.registration.scope).href, integrity]),
)
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(current)
      .then((cache) =>
        cache.addAll(
          Array.from(urls, ([url, integrity]) => new Request(url, { cache: 'no-cache', integrity })),
        ),
      ),
  )
})
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((name) => name.startsWith(prefix) && name !== current)
            .map((name) => caches.delete(name)),
        ),
      ),
  )
})
self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const path = request.url.split('#')[0]
  const url = path === self.registration.scope ? self.registration.scope + 'index.html' : path
  if (!urls.has(url)) return
  event.respondWith(caches.open(current).then(async (cache) => (await cache.match(url)) ?? fetch(request)))
})
