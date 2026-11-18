import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const migration = read('../supabase/migrations/20261118220000_toby_monthly_search_quota_and_owner_entitlement.sql');
const plans = read('../supabase/functions/_shared/plans.ts');
const quota = read('../supabase/functions/_shared/quota.ts');
const search = read('../supabase/functions/search-deals/index.ts');
const app = read('../src/App.tsx');
const paywall = read('../src/components/PaywallModal.tsx');
const cors = read('../supabase/functions/_shared/cors.ts');
const checkout = read('../supabase/functions/create-checkout-session/index.ts');
const webhook = read('../supabase/functions/_shared/webhook-handler.ts');

assert.match(migration, /Toby Free: 5 successful searches per UTC calendar month/);
assert.match(migration, /Toby Plus: 50 successful searches per UTC calendar month/);
assert.match(migration, /toby_owner_usage/);
assert.match(migration, /lower\(btrim\(email\)\) = 'daltone8y@gmail.com'/);
assert.match(migration, /security invoker set search_path = ''/i, 'browser quota lookup stays SECURITY INVOKER');
assert.match(migration, /revoke all on function public\.reserve_search_quota\(uuid, boolean\) from public, anon, authenticated/i);
assert.match(migration, /grant execute on function public\.reserve_search_quota\(uuid, boolean\) to service_role/i);

assert.match(plans, /monthlySearches: 5/);
assert.match(plans, /monthlySearches: 50/);\nassert.match(plans, /ANNUAL_PROMO_SEARCHES = 60/);\nassert.match(plans, /ANNUAL_PROMO_BONUS_SEARCHES = 10/);\nassert.match(plans, /ANNUAL_PROMO_MONTHS = 12/);
assert.match(plans, /monthlyPriceCents: 799/);
assert.match(plans, /annualPriceCents: 5999/);
assert.match(quota, /p_is_owner: isOwner/);
assert.match(quota, /unlimited: record\.unlimited === true/);
assert.match(quota, /canSearch: quota\.unlimited \|\| quota\.remaining > 0/);
assert.match(search, /user\.email\?\.trim\(\)\.toLowerCase\(\) === "daltone8y@gmail\.com"/);
assert.match(search, /reserveSearch\(supabase, user\.id, isOwner\)/);
assert.match(search, /releaseSearch\(supabase, user\.id, reservation\.quota\.plan, isOwner\)/);
assert.match(search, /readQuota\(supabase, user\.id, isOwner\)/);
assert.match(search, /isOwner \|\| \(reservation\.quota\.plan === "free"/);
assert.match(search, /five free searches this month/i);
assert.match(app, /quota\.unlimited \?/);
assert.match(app, /searches used · Unlimited access/);
assert.match(paywall, /5 successful searches each calendar month/);\nassert.match(paywall, /50 searches\\/month/);\nassert.match(paywall, /60 searches\\/month/);\nassert.match(paywall, /\\$7\\.99/);\nassert.match(paywall, /\\$59\\.99/);
assert.match(cors, /https:\/\/tobydigsdeals\.com/);
assert.match(cors, /https:\/\/feature-personalized-member\.toby-ai-savings-assistant\.pages\.dev/);

assert.match(checkout, /form\.set\("mode", "subscription"\)/);
assert.match(checkout, /alreadyHasPaidAccess/);
assert.match(webhook, /customer\.subscription\.created/);
assert.match(webhook, /customer\.subscription\.updated/);
assert.match(webhook, /customer\.subscription\.deleted/);

console.log('monthly quota, owner entitlement, and subscription regression checks passed');
