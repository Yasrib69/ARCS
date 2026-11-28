// Keeps a copy of the app on the device so it opens without a connection.
// Bump the version to throw away old copies after a release.
const CACHE = 'arcs-v1';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

// The page lists what it loaded before this worker took over, so the first visit is kept too
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'cache') return;
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.allSettled(event.data.urls.map((url) => cache.add(url)));
  })());
});

// Files that never change under the same name: built assets, the face engine and its model
const FIXED = /\/(assets|mediapipe|models)\//;

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (FIXED.test(url.pathname)) {
      const kept = await cache.match(request);
      if (kept) return kept;
    }
    try {
      const fresh = await fetch(request);
      if (fresh.ok) cache.put(request, fresh.clone());
      return fresh;
    } catch (error) {
      const kept = await cache.match(request, { ignoreSearch: request.mode === 'navigate' });
      if (kept) return kept;
      throw error;
    }
  })());
});
