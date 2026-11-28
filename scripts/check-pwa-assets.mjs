import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFile(path.join(root, file), 'utf8');
const index = await read('index.html');
const main = await read('src/main.tsx');
const manifest = JSON.parse(await read('public/manifest.webmanifest'));
const worker = await read('public/sw.js');

assert.match(index, /rel="manifest" href="\/manifest\.webmanifest"/);
assert.match(index, /rel="icon" type="image\/svg\+xml" href="\/toby-icon-512\.svg"/);
assert.match(index, /rel="apple-touch-icon"/);
assert.equal(manifest.name, 'Toby AI Savings Assistant');
assert.equal(manifest.short_name, 'Toby');
assert.equal(manifest.start_url, '/');
assert.equal(manifest.scope, '/');
assert.equal(manifest.display, 'standalone');
assert.ok(manifest.icons.some((icon) => icon.sizes === '192x192' && icon.type === 'image/png'));
assert.ok(manifest.icons.some((icon) => icon.sizes === 'any' && icon.type === 'image/svg+xml' && icon.purpose === 'any'));
assert.ok(manifest.icons.some((icon) => icon.sizes === 'any' && icon.type === 'image/svg+xml' && icon.purpose === 'maskable'));

for (const icon of manifest.icons) {
  await access(path.join(root, 'public', icon.src.replace(/^\//, '')));
}
for (const file of ['public/toby-icon-192.png', 'public/toby-icon-512.svg', 'public/toby-icon-maskable.svg']) {
  await access(path.join(root, file));
}
const png = await readFile(path.join(root, 'public/toby-icon-192.png'));
assert.equal(png.readUInt32BE(16), 192);
assert.equal(png.readUInt32BE(20), 192);

const normalSvg = await read('public/toby-icon-512.svg');
const maskableSvg = await read('public/toby-icon-maskable.svg');
assert.match(normalSvg, /data:image\/png;base64,/);
assert.match(maskableSvg, /data:image\/png;base64,/);
assert.match(main, /import\.meta\.env\.PROD && 'serviceWorker' in navigator/);
assert.match(main, /serviceWorker\.register\('\/sw\.js'/);
assert.match(worker, /request\.method !== 'GET'/);
assert.match(worker, /url\.origin !== self\.location\.origin/);
assert.match(worker, /url\.pathname === '\/config\.js'/);
assert.match(worker, /PRIVATE_PATH\.test\(url\.pathname\)/);
assert.match(worker, /request\.mode === 'navigate'/);
assert.match(worker, /cache\.match\('\/'\)/);
const shellAssets = worker.split('const SHELL_ASSETS = [')[1]?.split('];')[0] ?? '';
assert.ok(!shellAssets.includes('/config.js'), 'runtime config must not be precached');
assert.ok(!worker.includes("cache.add('/config.js'"), 'runtime config must never be cached');
assert.ok(!worker.includes("cache.put('/config.js'"), 'runtime config must never be cached');
assert.doesNotMatch(worker, /fetch\(['"]\/config\.js/);

console.log('Toby PWA manifest, icons, production registration, and safe service-worker checks passed.');
