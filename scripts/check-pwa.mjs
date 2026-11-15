/**
 * Focused PWA installability check for Toby.
 *
 * Verifies, in a real Chromium browser against the production build:
 *  - the page links a manifest and the manifest parses with Toby branding
 *  - icons (192, 512, maskable 512) and the apple-touch icon are served
 *  - the service worker registers, activates and controls the page
 *  - the app still renders (existing functionality unaffected)
 *
 * Usage: npm run build && node scripts/check-pwa.mjs
 *        PWA_BASE_URL=https://your-app node scripts/check-pwa.mjs  (live deployment)
 * Exits non-zero on the first failed assertion.
 */
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pw from '/opt/appjet/browser/node_modules/playwright/index.js';

const { chromium } = pw;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const CHROME = '/opt/appjet/browser-binaries/chromium-1234/chrome-linux64/chrome';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const failures = [];
const passed = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed.push(name);
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures.push(name);
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const server = http.createServer(async (req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const candidates = [
    path.join(dist, urlPath),
    path.join(dist, urlPath, 'index.html'),
    path.join(dist, 'index.html'),
  ];
  for (const candidate of candidates) {
    if (!candidate.startsWith(dist)) break;
    try {
      const info = await stat(candidate);
      if (!info.isFile()) continue;
      const body = await readFile(candidate);
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(candidate)] ?? 'application/octet-stream',
        'Service-Worker-Allowed': '/',
      });
      res.end(body);
      return;
    } catch {
      /* try the next candidate */
    }
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('not found');
});

// PWA_BASE_URL targets an already-running deployment instead of the local dist/.
const externalBase = (process.env.PWA_BASE_URL ?? '').replace(/\/+$/, '');
if (!externalBase) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
}
const base = externalBase || `http://127.0.0.1:${server.address().port}`;
console.log(`Target: ${base}`);

let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto(`${base}/`, { waitUntil: 'load', timeout: 30000 });

  // 1. Manifest is linked from the document.
  const manifestHref = await page.evaluate(
    () => document.querySelector('link[rel="manifest"]')?.getAttribute('href') ?? null
  );
  check(
    'index.html links a web app manifest',
    typeof manifestHref === 'string' && manifestHref.startsWith('/manifest.webmanifest'),
    String(manifestHref)
  );

  // 2. Manifest content meets Chrome install criteria and Toby branding.
  const manifestRes = await fetch(`${base}/manifest.webmanifest`);
  const contentType = manifestRes.headers.get('content-type') ?? '';
  const manifest = await manifestRes.json();
  check('manifest served as JSON', manifestRes.ok && contentType.includes('manifest'), contentType);
  check('app name is Toby', manifest.name === 'Toby', String(manifest.name));
  check('short name is Toby', manifest.short_name === 'Toby', String(manifest.short_name));
  check('display is standalone', manifest.display === 'standalone', String(manifest.display));
  check('start_url is the existing site root', manifest.start_url === '/', String(manifest.start_url));
  const icons = manifest.icons ?? [];
  check(
    'has 192x192 and 512x512 icons',
    icons.some((icon) => icon.sizes === '192x192') && icons.some((icon) => icon.sizes === '512x512')
  );
  check('has a maskable 512x512 icon', icons.some((icon) => icon.purpose === 'maskable'));

  // 3. Icon assets are served as images.
  for (const iconPath of ['/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/apple-touch-icon.png']) {
    const response = await fetch(`${base}${iconPath}`);
    check(
      `icon ${iconPath} served`,
      response.ok && (response.headers.get('content-type') ?? '').includes('image/png'),
      String(response.status)
    );
  }

  // 4. Service worker registers and becomes active.
  const registration = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return { supported: false };
    const timeout = new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), 15000));
    const ready = navigator.serviceWorker.ready.then((reg) => ({
      supported: true,
      scope: reg.scope,
      state: reg.active?.state ?? null,
    }));
    return Promise.race([ready, timeout]);
  });
  check('service worker registers', registration.supported === true && !registration.timedOut, JSON.stringify(registration));
  check('service worker is active', registration.state === 'activated', String(registration.state));
  check('service worker scope is site root', String(registration.scope ?? '').endsWith('/'), String(registration.scope));

  // 5. The controlled page reloads and still renders Toby.
  await page.reload({ waitUntil: 'load', timeout: 30000 });
  const controlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
  check('page is controlled by the service worker', controlled);
  const bodyText = await page.evaluate(() => document.body.innerText);
  check('app still renders after worker activation', bodyText.toLowerCase().includes('toby'));
  check('no uncaught page errors', pageErrors.length === 0, pageErrors.join(' | '));
} catch (error) {
  failures.push('runner');
  console.log(`FAIL  runner — ${error instanceof Error ? error.message : String(error)}`);
} finally {
  if (browser) await browser.close();
  if (!externalBase) server.close();
}

console.log(`\n${passed.length} passed, ${failures.length} failed`);
if (failures.length > 0) {
  console.log(`Failed: ${failures.join(', ')}`);
  process.exit(1);
}
