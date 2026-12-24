/**
 * Regression checks for the Stripe duplicate/webhook/portal fixes.
 *
 * Exercises the real shared billing rules and webhook handler with a stubbed
 * PostgREST fetch (no network, no Stripe account, no real payment), plus
 * static assertions on the checkout/portal edge functions, which cannot be
 * imported locally because they call Deno.serve.
 *
 * Run: npx tsx scripts/check-stripe-billing.ts
 */

import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  entitlementPlan,
  isBlockingSubscription,
  isFullRefund,
  portalEligible,
  validatePlusItems,
  validatePlusPrice,
} from '../supabase/functions/_shared/billing.ts';
import { handleStripeWebhook } from '../supabase/functions/_shared/webhook-handler.ts';
import { reservationIdempotencyKey } from '../supabase/functions/_shared/checkout.ts';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) { passed += 1; return; }
  failures.push(detail ? `${name} — ${detail}` : name);
}

const now = 1_800_000_000_000;
const nowSec = Math.floor(now / 1000);
const future = now + 30 * 24 * 60 * 60 * 1000;
const past = now - 1000;

// ---------------------------------------------------------- duplicate block
for (const status of ['active', 'trialing', 'past_due', 'incomplete', 'unpaid', 'paused']) {
  check(`checkout blocked while ${status}`, isBlockingSubscription(status, past, now));
}
check('checkout blocked while canceled inside paid period', isBlockingSubscription('canceled', future, now));
check('checkout allowed after canceled period ends', !isBlockingSubscription('canceled', past, now));
check('checkout allowed when incomplete_expired', !isBlockingSubscription('incomplete_expired', future, now));
check('checkout allowed with no subscription', !isBlockingSubscription(null, null, now));

// ------------------------------------------------------------- entitlement
check('active grants plus', entitlementPlan('active', past, now) === 'plus');
check('past_due keeps plus during card retries', entitlementPlan('past_due', past, now) === 'plus');
check('canceled inside period keeps plus', entitlementPlan('canceled', future, now) === 'plus');
for (const status of ['incomplete', 'incomplete_expired', 'unpaid', 'paused', 'refunded', 'disputed']) {
  check(`${status} does not grant plus even with future period end`,
    entitlementPlan(status, future, now) === 'free');
}

// --------------------------------------------------------- price validation
const monthly = {
  id: 'price_m', active: true, type: 'recurring', currency: 'usd',
  unit_amount: 799, lookup_key: 'toby_plus_monthly',
  metadata: { toby_plus: '1' }, recurring: { interval: 'month', interval_count: 1 },
};
const annual = {
  ...monthly, id: 'price_y', unit_amount: 5999,
  lookup_key: 'toby_plus_annual', recurring: { interval: 'year', interval_count: 1 },
};
check('approved monthly price passes', validatePlusPrice(monthly).ok);
check('approved annual price passes', validatePlusPrice(annual).ok);
check('cheaper price rejected', !validatePlusPrice({ ...monthly, unit_amount: 499 }).ok);
check('promo-priced amount rejected', !validatePlusPrice({ ...monthly, unit_amount: 0 }).ok);
check('wrong currency rejected', !validatePlusPrice({ ...monthly, currency: 'eur' }).ok);
check('untagged price rejected',
  !validatePlusPrice({ ...monthly, lookup_key: 'other', metadata: {} }).ok);
check('annual amount on monthly interval rejected',
  !validatePlusPrice({ ...monthly, unit_amount: 5999 }).ok);
check('expected product enforced',
  !validatePlusPrice({ ...monthly, product: 'prod_other' }, { expectedProductId: 'prod_toby' }).ok);
check('expected product accepted',
  validatePlusPrice({ ...monthly, product: 'prod_toby' }, { expectedProductId: 'prod_toby' }).ok);
check('two items rejected', !validatePlusItems([{ quantity: 1, price: monthly }, { quantity: 1, price: monthly }]).ok);
check('quantity 2 rejected', !validatePlusItems([{ quantity: 2, price: monthly }]).ok);
check('single approved item passes', validatePlusItems([{ quantity: 1, price: annual }]).ok);

// --------------------------------------------------------------- misc rules
check('full refund detected', isFullRefund({ amount: 799, amount_refunded: 799 }));
check('partial refund is not full', !isFullRefund({ amount: 799, amount_refunded: 100 }));
check('portal open for any customer record', portalEligible('cus_123'));
check('portal closed without customer', !portalEligible(null) && !portalEligible(''));
// Reservation-derived: one lease per user across intervals, so month and
// year can never mint two sessions (stateful proof in
// scripts/check-checkout-reservation.ts).
check('idempotency key derived from reservation',
  reservationIdempotencyKey('res-1') === 'toby-checkout-res-1');
check('idempotency key differs by reservation',
  reservationIdempotencyKey('res-1') !== reservationIdempotencyKey('res-2'));

// ------------------------------------------------------- webhook behaviour
const SECRET = 'whsec_test_0123456789abcdef';
const userId = '00000000-0000-4000-8000-0000000000aa';
function sign(payload: string): string {
  const mac = createHmac('sha256', SECRET).update(`${nowSec}.${payload}`).digest('hex');
  return `t=${nowSec},v1=${mac}`;
}
interface Call { url: string; method: string; body: Array<Record<string, unknown>> }
function stub(existingRow: Record<string, unknown> | null) {
  const calls: Call[] = [];
  const impl = (async (url: string, init: RequestInit = {}) => {
    calls.push({
      url: String(url),
      method: init.method ?? 'GET',
      body: init.body ? JSON.parse(String(init.body)) : [],
    });
    if ((init.method ?? 'GET') === 'GET') {
      return new Response(JSON.stringify(existingRow ? [existingRow] : []), { status: 200 });
    }
    return new Response('', { status: 201 });
  }) as unknown as typeof fetch;
  return { impl, calls, writes: () => calls.filter((c) => c.method === 'POST') };
}
function subEvent(overrides: Record<string, unknown> = {}, type = 'customer.subscription.updated'): string {
  return JSON.stringify({
    id: 'evt_billing_1', type, livemode: true, created: nowSec,
    data: {
      object: {
        id: 'sub_1', customer: 'cus_1', status: 'active',
        current_period_end: Math.floor(future / 1000), cancel_at_period_end: false,
        metadata: { user_id: userId },
        items: { data: [{ quantity: 1, price: monthly }] },
        ...overrides,
      },
    },
  });
}
const deps = (impl: typeof fetch) => ({
  supabaseUrl: 'https://stub.supabase.co', serviceRoleKey: 'k',
  webhookSecret: SECRET, fetchImpl: impl, nowMs: now,
});

async function main(): Promise<void> {
  // Unapproved price never grants Plus.
  {
    const { impl, writes } = stub(null);
    const body = subEvent({ items: { data: [{ quantity: 1, price: { ...monthly, unit_amount: 100 } }] } });
    const r = await handleStripeWebhook(body, sign(body), deps(impl));
    check('unapproved price ignored', r.body.ignored === 'unapproved_price', JSON.stringify(r.body));
    check('unapproved price writes nothing', writes().length === 0);
  }
  // Incomplete subscription is recorded but does not grant Plus.
  {
    const { impl, writes } = stub(null);
    const body = subEvent({ status: 'incomplete' });
    const r = await handleStripeWebhook(body, sign(body), deps(impl));
    check('incomplete stored as free', writes()[0]?.body[0]?.plan === 'free', JSON.stringify(r.body));
    check('incomplete keeps stripe ids for portal/blocking',
      writes()[0]?.body[0]?.stripe_customer_id === 'cus_1');
  }
  // Replay of the same event writes the identical row (idempotent upsert).
  {
    const a = stub(null); const b = stub(null);
    const body = subEvent();
    await handleStripeWebhook(body, sign(body), deps(a.impl));
    await handleStripeWebhook(body, sign(body), deps(b.impl));
    const strip = (c: Call[]) => JSON.stringify(c[0]?.body.map(({ updated_at, ...rest }) => rest));
    check('replayed event writes identical row', strip(a.writes()) === strip(b.writes()));
  }
  // A duplicate subscription cannot overwrite a blocking first subscription.
  {
    const existing = {
      user_id: userId, plan: 'plus', status: 'past_due', price_id: 'price_m',
      billing_interval: 'month', stripe_customer_id: 'cus_1',
      stripe_subscription_id: 'sub_original',
      current_period_end: new Date(future).toISOString(),
    };
    const { impl, writes } = stub(existing);
    const body = subEvent({ id: 'sub_duplicate' });
    const r = await handleStripeWebhook(body, sign(body), deps(impl));
    check('duplicate subscription ignored', r.body.ignored === 'duplicate_subscription', JSON.stringify(r.body));
    check('duplicate writes nothing', writes().length === 0);
  }
  // Full refund ends Plus; partial refund does not.
  const existingRow = {
    user_id: userId, plan: 'plus', status: 'active', price_id: 'price_m',
    billing_interval: 'month', stripe_customer_id: 'cus_1',
    stripe_subscription_id: 'sub_1', current_period_end: new Date(future).toISOString(),
  };
  for (const [name, obj, expectPlan] of [
    ['full refund ends plus', { amount: 799, amount_refunded: 799 }, 'free'],
    ['partial refund keeps plus', { amount: 799, amount_refunded: 100 }, null],
  ] as const) {
    const { impl, writes } = stub(existingRow);
    const body = JSON.stringify({
      id: 'evt_refund', type: 'charge.refunded', livemode: true, created: nowSec,
      data: { object: { id: 'ch_1', customer: 'cus_1', ...obj } },
    });
    await handleStripeWebhook(body, sign(body), deps(impl));
    check(name, expectPlan === null
      ? writes().length === 0
      : writes()[0]?.body[0]?.plan === expectPlan && writes()[0]?.body[0]?.current_period_end === null);
  }
  // Opened dispute suspends Plus.
  {
    const { impl, writes } = stub(existingRow);
    const body = JSON.stringify({
      id: 'evt_dispute', type: 'charge.dispute.created', livemode: true, created: nowSec,
      data: { object: { id: 'dp_1', customer: 'cus_1', status: 'needs_response' } },
    });
    await handleStripeWebhook(body, sign(body), deps(impl));
    check('dispute suspends plus',
      writes()[0]?.body[0]?.plan === 'free' && writes()[0]?.body[0]?.status === 'disputed');
  }
  // Checkout completed at a promo-undercut amount is ignored.
  {
    const { impl, writes } = stub(null);
    const body = JSON.stringify({
      id: 'evt_co', type: 'checkout.session.completed', livemode: true, created: nowSec,
      data: {
        object: {
          id: 'cs_1', mode: 'subscription', payment_status: 'paid', currency: 'usd',
          amount_subtotal: 0, amount_total: 0,
          client_reference_id: userId, subscription: 'sub_1',
        },
      },
    });
    const r = await handleStripeWebhook(body, sign(body), deps(impl));
    check('undercut checkout amount ignored',
      r.body.ignored === 'unapproved_checkout_amount' && writes().length === 0, JSON.stringify(r.body));
  }

  // ------------------------------------------- static checkout/portal rules
  const checkout = readFileSync('supabase/functions/create-checkout-session/index.ts', 'utf8') +
    readFileSync('supabase/functions/_shared/checkout.ts', 'utf8');
  const portal = readFileSync('supabase/functions/create-customer-portal-session/index.ts', 'utf8');
  check('checkout disables promotion codes', checkout.includes('allow_promotion_codes", "false"'));
  check('checkout never enables promotion codes', !checkout.includes('allow_promotion_codes", "true"'));
  check('checkout sends an idempotency key', checkout.includes('"Idempotency-Key"'));
  check('checkout reuses the Stripe customer', checkout.includes('form.set("customer", customerId)'));
  check('checkout never uses customer_email', !checkout.includes('form.set("customer_email"'));
  check('checkout claims reservation before Stripe', checkout.includes('claim_checkout_reservation'));
  check('checkout session expiry aligned to lease', checkout.includes('form.set("expires_at"'));
  check('checkout checks Stripe subscriptions server-side',
    checkout.includes('api.stripe.com/v1/subscriptions') && checkout.includes('isBlockingSubscription'));
  check('portal has no status gate', portal.includes('portalEligible') && !portal.includes('hasCurrentAccess'));

  console.log(`\nStripe billing checks: ${passed} passed, ${failures.length} failed`);
  for (const f of failures) console.error(`FAIL: ${f}`);
  if (failures.length) process.exit(1);
}

await main();
