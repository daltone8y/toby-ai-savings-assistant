import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { UnlockApiError, isTobyPlusRequiredError } from '../src/utils/unlock-errors.ts';

const paywallError = new UnlockApiError(
  401,
  'Toby Plus is required to reveal promo codes. Please subscribe or use an existing lifetime license.',
);
assert.equal(isTobyPlusRequiredError(paywallError), true, 'an exhausted free allowance should open Toby Plus');

assert.equal(
  isTobyPlusRequiredError(new UnlockApiError(401, 'Your session expired. Please sign in again.')),
  false,
  'an expired session should ask the user to sign in, not subscribe',
);
assert.equal(
  isTobyPlusRequiredError(new UnlockApiError(403, paywallError.message)),
  false,
  'a CORS/permission failure must not be mistaken for a subscription denial',
);
assert.equal(
  isTobyPlusRequiredError(new Error(paywallError.message)),
  false,
  'only the typed API response should trigger the paywall',
);

const unlockSource = readFileSync(new URL('../src/utils/unlock.ts', import.meta.url), 'utf8');
assert.match(unlockSource, /new UnlockApiError\(\s*response\.status/);

const cardSource = readFileSync(new URL('../src/components/DealCard.tsx', import.meta.url), 'utf8');
assert.match(cardSource, /isTobyPlusRequiredError\(err\)/);
assert.match(cardSource, /onPaywall\(\{\s*type:\s*'promo',\s*dealId:\s*deal\.id\s*\}\)/);

console.log('promo entitlement/paywall regression checks passed');
