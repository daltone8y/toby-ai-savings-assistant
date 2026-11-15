/*
 * Toby service worker.
 *
 * Purpose: satisfies the PWA installability requirement (a registered service
 * worker with a fetch handler) and gives a light offline shell. It never
 * intercepts cross-origin requests (Supabase, Stripe, Tavily) or non-GET
 * requests, and it never caches /config.js so runtime configuration stays
 * fresh after a deploy.
 */
const CACHE_NAME = 'toby-shell-v1';
const SHELL_ASSETS = [
  '/',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      // Best effort: a missing optional asset must not block activation.
      await Promise.all(
        SHELL_ASSETS.map((asset) => cache.add(asset).catch(() => undefined))
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;

  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/config.js') return;

  // Navigations: network first so a new deploy is picked up immediately,
  // cached app shell as the offline fallback.
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(request);
          if (fresh && fresh.ok) {
            const cache = await caches.open(CACHE_NAME);
            cache.put('/', fresh.clone()).catch(() => undefined);
          }
          return fresh;
        } catch {
          const cache = await caches.open(CACHE_NAME);
          const cachedShell = (await cache.match('/')) || (await cache.match(request));
          return (
            cachedShell ||
            new Response('Toby is offline. Reconnect to the internet and try again.', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            })
          );
        }
      })()
    );
    return;
  }

  // Static assets: cache first, then fill the cache from the network.
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;

      const response = await fetch(request);
      if (response && response.ok && response.type === 'basic') {
        cache.put(request, response.clone()).catch(() => undefined);
      }
      return response;
    })()
  );
});
