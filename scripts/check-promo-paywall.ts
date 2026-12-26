import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { UnlockApiError, isTobyPlusRequiredError } from '../src/utils/unlock-errors.ts';
import { consumePendingBillingAction, savePendingBillingAction, type PendingBillingStorage } from '../src/utils/pending-billing.ts';
import type { SearchResult } from '../src/types.ts';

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

const values = new Map<string, string>();
const storage: PendingBillingStorage = {
  getItem: key => values.get(key) ?? null,
  setItem: (key, value) => { values.set(key, value); },
  removeItem: key => { values.delete(key); },
};
const report = {
  query: 'coffee',
  summary: 'Coffee savings nearby',
  deals: [{ id: 'deal-1' }],
  searchQueries: {},
} as unknown as SearchResult;
assert.equal(
  savePendingBillingAction(storage, 'user-1', report, { type: 'promo', dealId: 'deal-1' }, 1000),
  true,
  'the requested deal action should be saved before checkout',
);
const resumed = consumePendingBillingAction(storage, 'user-1', 2000);
assert.equal(resumed?.trigger.type, 'promo');
assert.equal(resumed?.trigger.dealId, 'deal-1');
assert.equal(resumed?.result.query, 'coffee');
assert.equal(consumePendingBillingAction(storage, 'user-1', 3000), null, 'a pending action is consumed only once');

assert.equal(
  savePendingBillingAction(storage, 'user-1', report, { type: 'promo', dealId: 'deal-1' }, 1000),
  true,
);
assert.equal(consumePendingBillingAction(storage, 'user-2', 2000), null, 'a different account must not inherit the action');

assert.equal(
  savePendingBillingAction(storage, 'user-1', report, { type: 'promo', dealId: 'deal-1' }, 1000),
  true,
);
assert.equal(consumePendingBillingAction(storage, 'user-1', 60 * 60 * 1000 + 1001), null, 'expired pending actions must be discarded');

const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const modalSource = readFileSync(new URL('../src/components/PaywallModal.tsx', import.meta.url), 'utf8');
const accessSource = readFileSync(new URL('../src/components/TobyAccessGate.tsx', import.meta.url), 'utf8');
const searchSource = readFileSync(new URL('../supabase/functions/search-deals/index.ts', import.meta.url), 'utf8');
const quotaSource = readFileSync(new URL('../supabase/functions/_shared/quota.ts', import.meta.url), 'utf8');
const accountSource = readFileSync(new URL('../src/components/AccountMenu.tsx', import.meta.url), 'utf8');
const myDealsSource = readFileSync(new URL('../src/components/MyDealsPanel.tsx', import.meta.url), 'utf8');
const stripeSetupSource = readFileSync(new URL('../scripts/setup-stripe-plans.ts', import.meta.url), 'utf8');
const corsSource = readFileSync(new URL('../supabase/functions/_shared/cors.ts', import.meta.url), 'utf8');

// Free quota, existing-account copy, and promo redemption must agree.
assert.ok(appSource.includes('quota={quota}'), 'the paywall must receive the current account quota');
assert.ok(appSource.includes('{quota.used} used'), 'the visible account counter must show successful searches used as well as remaining');
assert.ok(modalSource.includes("quota?.periodType === 'lifetime'"), 'trial copy must depend on the actual account quota');
assert.ok(modalSource.includes('No charge has been made'), 'trial exhaustion must say there was no automatic charge');
assert.ok(modalSource.includes("trigger.type !== 'search'"), 'non-search paywall actions must not be described as exhausted search quotas');
assert.ok(modalSource.includes('This action is included with Toby Plus'), 'QR/email/promo paywalls must explain the Plus feature gate without implying searches ran out');
assert.ok(modalSource.includes('Your remaining search allowance is unchanged'), 'non-search paywall actions must not consume another search');
assert.ok(!modalSource.includes('Your 7-day trial includes 10 searches'), 'existing accounts must not be promised a trial they cannot claim');
assert.ok(accessSource.includes('10 free searches. No expiration.'), 'new accounts must see the no-expiration free-search terms before signup');
assert.ok(accessSource.includes('No card required'), 'the trial must not require payment details');
assert.ok(accessSource.includes('No automatic charge'), 'the trial must not auto-convert to paid');
assert.ok(searchSource.includes('reservation.quota.used <= reservation.quota.limit'), 'free promo eligibility must use the actual allowance, including all 10 trial searches');
const limitNoticeStart = searchSource.indexOf('const limitNotice =');
const limitNoticeEnd = searchSource.indexOf('return jsonResponse(', limitNoticeStart);
const limitNoticeSource = searchSource.slice(limitNoticeStart, limitNoticeEnd);
assert.ok(limitNoticeSource.includes('quota.periodType === "lifetime"'), 'the last trial search must not promise a monthly reset');
assert.ok(limitNoticeSource.includes('No charge has been made'), 'trial exhaustion must remain no-card and no-auto-charge');
assert.ok(quotaSource.includes("record.periodType === 'lifetime' || record.periodType === 'trial' ? 'lifetime'"), 'the quota normalizer must preserve the one-time trial period type');
assert.ok(quotaSource.includes('p_period_start: periodStart'), 'failed searches must refund the period that was reserved');
assert.ok(searchSource.includes('reservation.quota.periodStart'), 'the search reservation period must be passed to the refund RPC');
assert.ok(accountSource.includes('previousPath.startsWith'), 'profile photo cleanup must be restricted to the signed-in user folder');
assert.ok(accountSource.includes("storage.from('toby-profile-photos').remove([previousPath])"), 'replaced profile photos must be removed from private storage');
assert.ok(accountSource.includes("window.dispatchEvent(new Event('toby:profile-updated'))"), 'saving profile interests must notify the personalized deals panel');
assert.ok(myDealsSource.includes("window.addEventListener('toby:profile-updated'"), 'personalized deals must refresh after profile saves');

// Optional profile data must never carry over to another account or an empty profile.
const authSwitchStart = accessSource.indexOf('if (nextUserId !== activeUserId)');
const authSwitchEnd = accessSource.indexOf('activeUserId = nextUserId', authSwitchStart);
const emptyProfileStart = accessSource.indexOf('if (saved)');
const emptyProfileEnd = accessSource.indexOf('setChecking(false);', emptyProfileStart);
assert.ok(authSwitchStart >= 0 && authSwitchEnd > authSwitchStart, 'account-switch reset block must exist');
assert.ok(emptyProfileStart >= 0 && emptyProfileEnd > emptyProfileStart, 'empty-profile reset block must exist');
const authSwitch = accessSource.slice(authSwitchStart, authSwitchEnd);
const emptyProfile = accessSource.slice(emptyProfileStart, emptyProfileEnd);
for (const setter of ['setDisplayName', 'setGender', 'setAgeGroup', 'setInterests', 'setBio']) {
  assert.ok(authSwitch.includes(setter + '('), setter + ' must clear on account switch');
  assert.ok(emptyProfile.includes(setter + '('), setter + ' must clear when the profile is missing');
}

// Rebate and BOGO instructions must not be skipped when a promo code is present.
const stepsStart = searchSource.indexOf('function buildSteps(');
const stepsEnd = searchSource.indexOf('// Area assessment', stepsStart);
assert.ok(stepsStart >= 0 && stepsEnd > stepsStart, 'deal-step builder must exist');
const stepsSource = searchSource.slice(stepsStart, stepsEnd);
const rebateBranch = stepsSource.indexOf('if (offerType === "Rebate")');
const bogoBranch = stepsSource.indexOf('if (offerType === "BOGO")');
const loyaltyBranch = stepsSource.indexOf('if (offerType === "Loyalty Reward")');
const genericPromoBranch = stepsSource.lastIndexOf('if (hasPromoCode) {');
assert.ok(rebateBranch >= 0 && bogoBranch > rebateBranch && loyaltyBranch > bogoBranch && genericPromoBranch > loyaltyBranch, 'offer-specific steps must precede generic promo steps');
assert.ok(stepsSource.slice(rebateBranch, bogoBranch).includes('if (hasPromoCode)'), 'rebate instructions must retain promo-code steps');
assert.ok(stepsSource.slice(bogoBranch, loyaltyBranch).includes('if (hasPromoCode)'), 'BOGO instructions must retain promo-code steps');

// Stripe setup must not reuse a price checkout will reject for missing metadata.
assert.ok(stripeSetupSource.includes('price?.metadata?.[MARKER] === "1"'), 'reused Stripe prices must carry Toby metadata');
const portalSource = readFileSync(new URL('../supabase/functions/create-customer-portal-session/index.ts', import.meta.url), 'utf8');
assert.ok(corsSource.includes('"https://tobydigsdeals.com"'), 'the Toby custom domain must be allowed by Edge Function CORS');
assert.ok(corsSource.includes('"https://www.tobydigsdeals.com"'), 'the www Toby custom domain must be allowed by Edge Function CORS');
assert.ok(portalSource.includes('"https://tobydigsdeals.com"'), 'the Toby custom domain must be allowed by customer portal CORS');
assert.ok(portalSource.includes('"https://www.tobydigsdeals.com"'), 'the www Toby custom domain must be allowed by customer portal CORS');
assert.ok(!corsSource.includes('tobydiggsdeals.com'), 'the misspelled Toby domain must not be allowed by Edge Function CORS');
assert.ok(!portalSource.includes('tobydiggsdeals.com'), 'the misspelled Toby domain must not be allowed by customer portal CORS');
assert.match(appSource, /consumePendingBillingAction/);
assert.match(appSource, /setPendingTrigger\(\{ \.\.\.pending\.trigger/);
assert.match(modalSource, /onCheckoutStart\(trigger, sessionData\.session\.user\.id\)/);


const plansSource = readFileSync(new URL('../supabase/functions/_shared/plans.ts', import.meta.url), 'utf8');
const checkoutSource = readFileSync(new URL('../supabase/functions/create-checkout-session/index.ts', import.meta.url), 'utf8');
const sharedCheckoutSource = readFileSync(new URL('../supabase/functions/_shared/checkout.ts', import.meta.url), 'utf8');
assert.match(plansSource, /monthlySearches: 50/);
assert.match(plansSource, /monthlyPriceCents: 799/);
assert.match(plansSource, /annualPriceCents: 5999/);
assert.ok(modalSource.includes('$7.99 / month'), 'monthly Plus price must be $7.99');
assert.ok(modalSource.includes('$59.99 / year'), 'annual Plus price must be $59.99');
assert.ok(modalSource.includes('50 successful searches every month'), 'both billing intervals must promise 50 searches each month');
assert.ok(modalSource.includes('body: { interval: billingInterval }'), 'the selected billing interval must be sent to checkout');
assert.ok(checkoutSource.includes('interval === "year" ? 5999 : 799'), 'checkout must validate the exact approved price for each interval');
assert.match(sharedCheckoutSource, /\.interval ===\s*deps\.interval/, 'shared checkout orchestration must reject a price with the wrong recurring interval');
assert.ok(sharedCheckoutSource.includes('metadata[billing_interval]') && sharedCheckoutSource.includes('subscription_data[metadata][billing_interval]'), 'shared checkout orchestration must record the selected billing interval in both Stripe session and subscription metadata');
assert.ok(checkoutSource.includes('toby_plus_annual'), 'annual checkout must use its own Stripe lookup key');
assert.ok(checkoutSource.includes('toby_plus_monthly'), 'monthly checkout must retain its own Stripe lookup key');

console.log('billing-return action restoration checks passed');
