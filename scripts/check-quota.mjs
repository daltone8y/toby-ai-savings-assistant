import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const migration = read('../supabase/migrations/20261114000000_toby_monthly_free_quota.sql');
const plans = read('../supabase/functions/_shared/plans.ts');
const quota = read('../supabase/functions/_shared/quota.ts');
const search = read('../supabase/functions/search-deals/index.ts');
const paywall = read('../src/components/PaywallModal.tsx');
const checkout = read('../supabase/functions/create-checkout-session/index.ts');
const webhook = read('../supabase/functions/_shared/webhook-handler.ts');
const searchClient = read('../src/utils/search.ts');
const unlockClient = read('../src/utils/unlock.ts');
const accountMenu = read('../src/components/AccountMenu.tsx');
const accessGate = read('../src/components/TobyAccessGate.tsx');

function functionBody(name) {
  const start = migration.indexOf(`create or replace function public.${name}`);
  assert.notEqual(start, -1, `migration defines ${name}`);
  const end = migration.indexOf('$$;', start);
  assert.notEqual(end, -1, `${name} has a closing function delimiter`);
  return migration.slice(start, end + 3);
}

const quotaFunctions = [
  functionBody('get_search_quota'),
  functionBody('reserve_search_quota'),
  functionBody('release_search_quota'),
];

assert.ok(quotaFunctions.every((body) => body.includes('public.search_usage')), 'both Free and Plus use the same monthly usage table');
assert.ok(quotaFunctions.every((body) => !body.includes('free_trial_usage')), 'legacy lifetime trial rows are not used for monthly enforcement');
assert.match(functionBody('get_search_quota'), /'periodType', 'monthly'/);
assert.match(functionBody('reserve_search_quota'), /where public\.search_usage\.used < v_limit/i, 'reservation refuses a search at the limit');
assert.match(functionBody('reserve_search_quota'), /'allowed', false/i, 'exhausted allowance returns allowed=false');
assert.match(functionBody('reserve_search_quota'), /'allowed', true/i, 'available allowance returns allowed=true');
assert.match(functionBody('release_search_quota'), /greatest\(used - 1, 0\)/i, 'failed searches refund the monthly reservation');

assert.match(plans, /monthlySearches: 5/, 'Free has five searches per month');
assert.match(plans, /monthlySearches: 50/, 'Toby Plus has fifty searches per month');
assert.match(plans, /monthlyPriceCents: 499/, 'Toby Plus is $4.99 per month');
assert.match(plans, /annualPriceCents: null/, 'no annual plan is exposed in the app plan catalogue');
assert.match(quota, /Claim one search from the current calendar month's allowance/);
assert.match(search, /five free searches this month/i);
assert.match(search, /last free search this month/i);
assert.match(paywall, /50 deal searches every month/i);
assert.match(paywall, /5 successful searches each month/i);
assert.match(paywall, /Subscribe — \$4\.99\/month/);

assert.match(checkout, /form\.set\("mode", "subscription"\)/);
assert.match(checkout, /from\("subscriptions"\)/);
assert.match(checkout, /alreadyHasPaidAccess/);
assert.match(checkout, /already active/);
assert.match(checkout, /form\.set\("line_items\[0\]\[price\]", priceId\)/);
assert.match(checkout, /form\.set\("client_reference_id", data\.user\.id\)/);
assert.match(checkout, /subscription_data\[metadata\]\[user_id\]/);
assert.match(webhook, /customer\.subscription\.created/);
assert.match(webhook, /customer\.subscription\.updated/);
assert.match(webhook, /customer\.subscription\.deleted/);
assert.match(webhook, /on_conflict=user_id/);
assert.ok(searchClient.includes('Authorization: `Bearer ${accessToken}`'));
assert.match(searchClient, /apikey: anonKey/);
assert.match(searchClient, /Your Toby session expired/);
assert.match(unlockClient, /apikey: key/);
assert.ok(unlockClient.includes('Authorization: `Bearer ${key}`'));
assert.match(accountMenu, /profileLoadFailed/);
assert.match(accountMenu, /disabled=\{saving \|\| profileLoadFailed \|\| loading\}/);
assert.match(accessGate, /profileLoadFailed/);

console.log('monthly quota and subscription configuration regression checks passed');
