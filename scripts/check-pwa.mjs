import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const html = read('../index.html');
const main = read('../src/main.tsx');
const manifest = JSON.parse(read('../public/manifest.webmanifest'));
const worker = read('../public/sw.js');

assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/, 'index.html must link the web app manifest');
assert.match(html, /apple-touch-icon/, 'index.html must link the Apple touch icon');
assert.ok(Array.isArray(manifest.icons) && manifest.icons.some((icon) => icon.sizes === '192x192'), 'manifest must include a 192px icon');
assert.ok(manifest.icons.some((icon) => icon.sizes === '512x512'), 'manifest must include a 512px icon');
assert.match(main, /import\.meta\.env\.PROD[\s\S]*serviceWorker\.register\('\/sw\.js'\)/, 'service worker must register only in production');
assert.match(worker, /request\.mode === 'navigate'/, 'navigation must use a network-first fallback');
assert.match(worker, /\/config\.js[\s\S]*\/functions\/v1\//, 'runtime config and Edge Function requests must be excluded from caching');
assert.match(worker, /url\.origin !== self\.location\.origin/, 'cross-origin requests must be excluded from caching');
assert.match(worker, /OFFLINE_URL/, 'worker must provide an offline fallback');

console.log('Toby PWA checks passed.');
