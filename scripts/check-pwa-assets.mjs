import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';

const manifest = JSON.parse(await readFile('public/manifest.webmanifest', 'utf8'));
const index = await readFile('index.html', 'utf8');
const worker = await readFile('public/sw.js', 'utf8');
const mascot = await readFile('src/components/TobyMascot.tsx', 'utf8');
const app = await readFile('src/App.tsx', 'utf8');

assert.equal(manifest.name, 'Toby — AI Savings Search Engine');
assert.equal(manifest.short_name, 'Toby');
assert.equal(manifest.start_url, '/');
assert.equal(manifest.scope, '/');
assert.equal(manifest.display, 'standalone');
assert.ok(manifest.icons.some((i) => i.src === '/toby-icon-192-20261208.png' && i.type === 'image/png'));
assert.ok(manifest.icons.some((i) => i.src === '/toby-mascot-20261208.webp' && i.type === 'image/webp'));
for (const file of [
  'public/toby-icon-192-20261208.png',
  'public/toby-mascot-20261208.webp',
  'public/toby-welcome-20261208.webp',
  'public/sw.js',
]) await access(file);

const icon = await readFile('public/toby-icon-192-20261208.png');
assert.equal(icon.toString('ascii', 1, 4), 'PNG');
assert.equal(icon.readUInt32BE(16), 192);
assert.equal(icon.readUInt32BE(20), 192);
for (const file of ['public/toby-mascot-20261208.webp', 'public/toby-welcome-20261208.webp']) {
  const bytes = await readFile(file);
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
  assert.ok(bytes.length > 1000);
}
assert.match(index, /rel="icon"[^>]+toby-icon-192-20261208\.png/);
assert.match(index, /rel="apple-touch-icon"[^>]+toby-icon-192-20261208\.png/);
assert.match(mascot, /toby-mascot-20261208\.webp/);
assert.match(mascot, /toby-welcome-20261208\.webp/);
assert.match(app, /variant="welcome"/);
assert.match(worker, /request\.method !== 'GET'/);
assert.match(worker, /url\.origin !== self\.location\.origin/);
assert.match(worker, /url\.pathname === '\/config\.js'/);
assert.match(worker, /PRIVATE_PATH\.test\(url\.pathname\)/);
assert.match(worker, /request\.mode === 'navigate'/);
assert.ok(!worker.includes("cache.add('/config.js'"));
assert.ok(!worker.includes("cache.put('/config.js'"));

console.log('Toby PWA asset, mascot variant, manifest, and safe service-worker checks passed.');
