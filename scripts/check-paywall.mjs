/**
 * End-to-end paywall regression check.
 *
 * Builds the SPA with a stub Supabase URL, serves `dist` with `vite preview`,
 * intercepts the two edge functions with Playwright routes and asserts that:
 *   - no promo code reaches the client before unlock,
 *   - QR / promo / email are gated by the paywall and then actually fulfil,
 *   - a valid license key closes the paywall and runs the pending action,
 *   - only one TOP SAVINGS badge is rendered and savings read as estimates,
 *   - a shared `?q=` link reproduces the search.
 *
 * Run with `npm run check:paywall`. Exits non-zero on failure.
 */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadPlaywright() {
  const candidates = [
    process.env.APPJET_PLAYWRIGHT_PATH,
    '/opt/appjet/browser/node_modules/playwright',
    'playwright',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch {
      // try the next location
    }
  }
  throw new Error(
    'Playwright is not installed. Install it with `npm i -D playwright` or set APPJET_PLAYWRIGHT_PATH.',
  );
}

const SUPABASE_STUB = 'http://127.0.0.1:8787';
const PREVIEW_PORT = 4173;
const BASE = `http://127.0.0.1:${PREVIEW_PORT}`;
const API = `${SUPABASE_STUB}/functions/v1/`;

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-max-age': '600',
};

const PROMO_CODE = 'SAVE20-B3';
const VALID_KEY = 'TOBY-TEST-0001';

const dealCoupon = {
  id: 'deal-a',
  pillar: 'A',
  pillarLabel: 'Coupons & Cash-Back',
  businessName: 'AudioBarn',
  description: 'Coupon for wireless headphones.',
  estimatedSavings: 40,
  savingsConfidence: 'high',
  hasPromo: true,
  promoRef: 'sealed-iv.sealed-ct',
  destinationUrl: 'https://audiobarn.example/headphones',
  sourceUrl: 'https://audiobarn.example/headphones',
  sourceName: 'audiobarn.example',
  steps: ['Open the deal page', 'Apply the code at checkout'],
  isLocal: false,
  locationLabel: 'national',
  locationNote: 'Available online.',
  verificationLabel: 'verified',
  verificationNote: 'Offer listed on the merchant page.',
  expirationDate: 'December 31, 2099',
  offerType: 'Coupon',
};

const dealLocal = {
  id: 'deal-b',
  pillar: 'B',
  pillarLabel: 'Local Deals & Events',
  businessName: 'Corner Market',
  description: 'In-store special near your ZIP.',
  estimatedSavings: 12.5,
  savingsConfidence: 'medium',
  destinationUrl: 'https://market.example/special',
  sourceUrl: 'https://market.example/special',
  sourceName: 'market.example',
  steps: ['Visit the store', 'Show the offer at the register'],
  isLocal: true,
  locationLabel: 'local',
  locationNote: 'Local to 94110.',
  verificationLabel: 'partially-verified',
  verificationNote: 'Weekly ad listing.',
  expirationDate: 'may be expired',
  offerType: 'In-store',
};

const searchResponse = {
  query: 'headphones',
  summary: 'One coupon and one local special were found.',
  deals: [dealCoupon, dealLocal],
  searchQueries: { A: 'a', B: 'b', C: 'c', D: 'd' },
};

const failures = [];
function check(ok, message) {
  if (ok) {
    console.log(`ok   ${message}`);
  } else {
    failures.push(message);
    console.log(`FAIL ${message}`);
  }
}

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env: { ...process.env, ...env }, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`))));
  });
}

async function waitForServer(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`${url} did not become ready`);
}

function startPreview() {
  const child = spawn(
    path.join(root, 'node_modules/.bin/vite'),
    ['preview', '--port', String(PREVIEW_PORT), '--host', '127.0.0.1', '--strictPort'],
    { cwd: root, stdio: 'inherit' },
  );
  return child;
}

async function stubApi(page, state) {
  await page.route(API + 'search-deals', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: CORS_HEADERS });
    }
    await route.fulfill({
      status: 200,
      headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify(searchResponse),
    });
  });

  await page.route(API + 'unlock-deal', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: CORS_HEADERS });
    }
    const body = request.postDataJSON() || {};
    const reply = (status, payload) =>
      route.fulfill({
        status,
        headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });

    if (body.action === 'license') {
      state.licenseCalls += 1;
      if (body.licenseKey !== VALID_KEY) {
        return reply(403, { error: 'That license key could not be verified.' });
      }
      return reply(200, { token: 'tok_live_1', expiresAt: Date.now() + 30 * 86400000 });
    }

    if (body.action === 'promo') {
      state.promoTokenHeader = request.headers()['x-unlock-token'] || null;
      if (state.promoTokenHeader !== 'tok_live_1') {
        return reply(403, { error: 'Your lifetime pass is not active.' });
      }
      return reply(200, { promoCode: PROMO_CODE });
    }

    return reply(400, { error: 'unknown action' });
  });
}

async function main() {
  const { chromium } = loadPlaywright();

  await run(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'build'], {
    VITE_SUPABASE_URL: SUPABASE_STUB,
    VITE_SUPABASE_ANON_KEY: 'stub-anon-key',
  });

  const preview = startPreview();
  let browser;
  try {
    await waitForServer(BASE);
    browser = await chromium.launch();
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));
    page.on('console', (message) => {
      // A rejected license key is part of this check: the browser logs the 403
      // response body as a resource error, which is expected here.
      const text = message.text();
      if (message.type() === 'error' && !/Failed to load resource.*403/.test(text)) pageErrors.push(text);
    });

    const state = { licenseCalls: 0, promoTokenHeader: null };
    await stubApi(page, state);

    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.getByPlaceholder('What are you shopping for today?').fill('headphones');
    await page.locator('form button[type="submit"]').click();
    await page.getByText('AI Savings Report: "headphones"').waitFor({ timeout: 30000 });

    const reportText = await page.locator('body').innerText();
    check((reportText.match(/TOP SAVINGS/g) || []).length === 1, 'exactly one TOP SAVINGS badge is rendered');
    check(!reportText.includes(PROMO_CODE), 'promo code is absent from the DOM before unlock');
    check(!JSON.stringify(searchResponse).includes('promoCode'), 'search payload carries no promoCode field');
    check(/estimated savings/i.test(reportText), 'savings amounts are labelled as estimates');
    check(reportText.includes('••••••'), 'locked promo code is masked');

    // --- paywall must gate the QR action ------------------------------------
    await page.getByRole('button', { name: 'Generate QR Code' }).first().click();
    await page.getByText('Unlock Lifetime Savings').waitFor({ timeout: 15000 });
    check((await page.locator('img[alt="QR code for deal link"]').count()) === 0, 'QR code is withheld before unlocking');

    await page.locator('#license-key').fill('WRONG-KEY-0000');
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
    await page.getByText('That license key could not be verified.').waitFor({ timeout: 15000 });
    check(await page.getByText('Unlock Lifetime Savings').isVisible(), 'paywall stays open for an invalid license key');
    check(
      (await page.locator('img[alt="QR code for deal link"]').count()) === 0,
      'QR code still withheld after a rejected key',
    );

    await page.locator('#license-key').fill(VALID_KEY);
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
    await page.locator('img[alt="QR code for deal link"]').first().waitFor({ timeout: 30000 });
    check(true, 'pending QR action runs automatically after a valid key');
    check(!(await page.getByText('Unlock Lifetime Savings').isVisible()), 'paywall closes after unlocking');
    check(state.licenseCalls === 2, 'license validation went through unlock-deal (2 calls)');
    check(await page.getByText('Lifetime Pass').first().isVisible(), 'Lifetime Pass chip appears in the header');

    const qrSrc = await page.locator('img[alt="QR code for deal link"]').first().getAttribute('src');
    check(!!qrSrc && qrSrc.startsWith('data:image/png'), 'QR code renders as a real PNG data URL');

    // --- promo reveal after unlock ------------------------------------------
    await page.getByRole('button', { name: 'Reveal Code' }).first().click();
    await page.getByText(PROMO_CODE).waitFor({ timeout: 30000 });
    check(true, 'promo code is revealed after unlock');
    check(state.promoTokenHeader === 'tok_live_1', 'promo request carries the unlock token header');
    check((await page.getByText('••••••').count()) === 0, 'masked placeholder is replaced by the real code');

    // --- email action after unlock ------------------------------------------
    await page.getByRole('button', { name: 'Email This Deal' }).first().click();
    await page.getByText('Deal Sent!').waitFor({ timeout: 15000 });
    check(true, 'email action completes and confirms');

    // --- pass survives a reload ---------------------------------------------
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByText('Lifetime Pass').first().waitFor({ timeout: 15000 });
    check(true, 'unlock pass persists across a reload');

    // --- shared link reproduces the search ----------------------------------
    const sharedPage = await context.newPage();
    await stubApi(sharedPage, { licenseCalls: 0, promoTokenHeader: null });
    await sharedPage.goto(`${BASE}/?q=headphones`, { waitUntil: 'domcontentloaded' });
    await sharedPage.getByText('AI Savings Report: "headphones"').waitFor({ timeout: 30000 });
    const queryField = await sharedPage.getByPlaceholder('What are you shopping for today?').inputValue();
    check(queryField === 'headphones', 'shared ?q= link re-runs the search and prefills the query');
    check(
      !(await sharedPage.locator('body').innerText()).includes(PROMO_CODE),
      'promo code stays hidden in a second session',
    );

    check(pageErrors.length === 0, `no console or page errors (${pageErrors.slice(0, 2).join(' | ') || 'clean'})`);
  } finally {
    if (browser) await browser.close();
    preview.kill('SIGTERM');
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} paywall browser check(s) failed`);
    process.exit(1);
  }
  console.log('\npaywall browser checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
