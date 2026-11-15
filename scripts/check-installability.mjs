/**
 * Chrome installability diagnostics for Toby.
 *
 * Asks Chromium itself why a site is or is not installable, using the DevTools
 * protocol (Page.getInstallabilityErrors + Page.getAppManifest) rather than
 * inferring it from file presence. Read-only: no repository or app changes.
 *
 * Usage: node scripts/check-installability.mjs [url]
 */
import pw from '/opt/appjet/browser/node_modules/playwright/index.js';

const { chromium } = pw;
const CHROME = '/opt/appjet/browser-binaries/chromium-1234/chrome-linux64/chrome';
const base = (process.argv[2] ?? process.env.PWA_BASE_URL ?? 'https://j6ssw36urh.dev.onappjet.com').replace(/\/+$/, '');

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  const consoleLines = [];
  page.on('console', (message) => consoleLines.push(`${message.type()}: ${message.text()}`));
  page.on('pageerror', (error) => consoleLines.push(`pageerror: ${error.message}`));

  await page.goto(`${base}/`, { waitUntil: 'load', timeout: 45000 });

  // Wait for the service worker to activate: Chrome only reports installability
  // once the page has a controlling worker.
  await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return;
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((resolve) => setTimeout(resolve, 15000)),
    ]);
  });

  const cdp = await context.newCDPSession(page);
  await cdp.send('Page.enable');

  const manifest = await cdp.send('Page.getAppManifest');
  const { errors } = await cdp.send('Page.getInstallabilityErrors');

  let parsed = null;
  try {
    parsed = JSON.parse(manifest.data ?? '{}');
  } catch {
    parsed = null;
  }

  console.log('Target:', base);
  console.log('Manifest URL:', manifest.url);
  console.log('Manifest parse errors:', JSON.stringify(manifest.errors ?? [], null, 2));
  console.log('Manifest id/start_url/scope:', JSON.stringify({
    id: parsed?.id,
    start_url: parsed?.start_url,
    scope: parsed?.scope,
    display: parsed?.display,
    display_override: parsed?.display_override,
    icons: (parsed?.icons ?? []).map((icon) => `${icon.src} ${icon.sizes} ${icon.type ?? ''} ${icon.purpose ?? ''}`),
  }, null, 2));
  console.log('Installability errors:', JSON.stringify(errors ?? [], null, 2));

  // Cross-check each declared icon actually decodes as an image of the stated size.
  for (const icon of parsed?.icons ?? []) {
    const url = new URL(icon.src, base).toString();
    const response = await fetch(url);
    const buffer = Buffer.from(await response.arrayBuffer());
    const isPng = buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const width = isPng ? buffer.readUInt32BE(16) : null;
    const height = isPng ? buffer.readUInt32BE(20) : null;
    console.log(
      `icon ${icon.src}: status=${response.status} type=${response.headers.get('content-type')} ` +
        `bytes=${buffer.length} png=${isPng} actual=${width}x${height} declared=${icon.sizes}`
    );
  }

  const workerInfo = await page.evaluate(() => ({
    controller: Boolean(navigator.serviceWorker.controller),
    scriptURL: navigator.serviceWorker.controller?.scriptURL ?? null,
    state: navigator.serviceWorker.controller?.state ?? null,
  }));
  console.log('Service worker:', JSON.stringify(workerInfo));
  console.log('Console:', consoleLines.length ? consoleLines.join('\n') : '(none)');
} finally {
  await browser.close();
}
