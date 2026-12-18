const CACHE_NAME = 'toby-static-v2';
const OFFLINE_URL = '/offline.html';
const API_PREFIXES = [
  '/config.js',
  '/auth/v1/',
  '/rest/v1/',
  '/functions/v1/',
  '/storage/v1/',
  '/realtime/v1/',
  '/graphql/v1/',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.add(OFFLINE_URL);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith('toby-static-') && key !== CACHE_NAME)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (API_PREFIXES.some((prefix) => url.pathname === prefix || url.pathname.startsWith(prefix))) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok && response.type === 'basic') {
          const cache = await caches.open(CACHE_NAME);
          await cache.put('/', response.clone());
        }
        return response;
      } catch {
        return (await caches.match(OFFLINE_URL)) || (await caches.match('/')) || Response.error();
      }
    })());
    return;
  }

  const isHashedAsset = url.pathname.startsWith('/assets/');
  const isBrandAsset = [
    '/toby-mascot.webp',
    '/toby-login.webp',
    '/toby-icon.webp',
    '/toby-icon-512.webp',
    '/toby-icon-192.png',
    '/toby-icon-512.png',
    '/apple-touch-icon.png',
    '/favicon.ico',
  ].includes(url.pathname);

  if (!isHashedAsset && !isBrandAsset) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);

    // Vite's fingerprinted assets are immutable; brand icons are network-first
    // so a new Toby image replaces an older cached mascot as soon as possible.
    if (isHashedAsset && cached) return cached;
    try {
      const response = await fetch(request);
      if (response.ok && response.type === 'basic') await cache.put(request, response.clone());
      return response;
    } catch {
      return cached || Response.error();
    }
  })());
});
