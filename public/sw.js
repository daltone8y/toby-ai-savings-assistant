/* Toby's offline shell. Private data, runtime config, APIs, and payments are never cached. */
const CACHE_NAME = 'toby-shell-20261208';
const SHELL_ASSETS = [
  '/',
  '/manifest.webmanifest',
  '/toby-icon-192-20261208.png',
  '/toby-mascot-20261208.webp',
  '/toby-welcome-20261208.webp'
];
const PRIVATE_PATH = /^\/(?:api|functions|rest|auth|storage)(?:\/|$)/;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(SHELL_ASSETS.map((asset) => cache.add(asset).catch(() => undefined)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith('toby-shell-') && key !== CACHE_NAME)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/config.js' || PRIVATE_PATH.test(url.pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(request);
        if (fresh.ok && url.pathname === '/') {
          const cache = await caches.open(CACHE_NAME);
          await cache.put('/', fresh.clone()).catch(() => undefined);
        }
        return fresh;
      } catch {
        const cache = await caches.open(CACHE_NAME);
        return (await cache.match('/')) || new Response(
          'Toby is offline. Reconnect to the internet and try again.',
          { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }
        );
      }
    })());
    return;
  }

  const isShellAsset = SHELL_ASSETS.includes(url.pathname);
  const isBuiltAsset = url.pathname.startsWith('/assets/');
  if (!isShellAsset && !isBuiltAsset) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') {
      await cache.put(request, response.clone()).catch(() => undefined);
    }
    return response;
  })());
});
