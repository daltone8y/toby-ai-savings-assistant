/**
 * Regression checks for the Stripe duplicate/webhook/portal fixes, including
 * the stateful refund/dispute-hold, dedup/ordering and retryable-failure
 * sequences (Stripe fixes 1+3+4).
 *
 * Exercises the real shared billing rules and webhook handler against a
 * stateful stub of PostgREST (subscriptions / stripe_billing_holds /
 * stripe_webhook_events) and the Stripe API (subscription/charge/invoice
 * re-reads, subscription cancel and duplicate-subscription refunds, with
 * failure injection). No network, no Stripe account, no real
 * payment. Plus static assertions on the checkout/portal edge functions,
 * which cannot be imported locally because they call Deno.serve.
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
import { handleStripeWebhook, isTestModeStripeKey } from '../supabase/functions/_shared/webhook-handler.ts';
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
check('checkout allowed after refund (resubscribe)', !isBlockingSubscription('refunded', future, now));
check('checkout allowed after dispute lost (resubscribe)', !isBlockingSubscription('dispute_lost', future, now));

// ------------------------------------------------------------- entitlement
// past_due policy: grace inside the paid period only, stored == effective.
check('active grants plus', entitlementPlan('active', past, now) === 'plus');
check('past_due keeps plus inside paid period (grace)', entitlementPlan('past_due', future, now) === 'plus');
check('past_due after period end is free', entitlementPlan('past_due', past, now) === 'free');
check('past_due with no period end is free', entitlementPlan('past_due', null, now) === 'free');
check('canceled inside period keeps plus', entitlementPlan('canceled', future, now) === 'plus');
check('canceled after period is free', entitlementPlan('canceled', past, now) === 'free');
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

// ------------------------------------------------- stateful webhook harness
const SECRET = 'whsec_test_0123456789abcdef';
const userId = '00000000-0000-4000-8000-0000000000aa';
const otherUserId = '00000000-0000-4000-8000-0000000000bb';
function sign(payload: string): string {
  const mac = createHmac('sha256', SECRET).update(`${nowSec}.${payload}`).digest('hex');
  return `t=${nowSec},v1=${mac}`;
}

type Row = Record<string, unknown>;
interface World {
  subs: Map<string, Row>;          // subscriptions by user_id
  holds: Row[];                     // stripe_billing_holds
  events: Row[];                    // stripe_webhook_events
  stripeSubs: Map<string, Row>;     // Stripe subscriptions by id
  charges: Map<string, Row>;        // Stripe charges by id
  invoices: Map<string, Row>;       // Stripe invoices by id
  invoicePayments: Row[];           // Stripe InvoicePayments (Basil linkage)
  cancels: string[];                // successful DELETE /subscriptions/:id
  cancelAttempts: string[];         // every DELETE attempt, incl. failures
  refunds: Row[];                   // successful POST /refunds (by idempotency key)
  paymentIntents: Map<string, Row>; // Stripe PaymentIntents by id
  failStripeGet: number | null;     // status to fail Stripe GETs with
  failDbGet: number | null;         // status to fail PostgREST GETs with
  failCancel: number | null;        // status to fail subscription DELETEs
  failRefund: number | null;        // status to fail POST /refunds
  failHoldWrite: number | null;     // status to fail stripe_billing_holds POSTs
  impl: typeof fetch;
}

function eqParam(url: URL, name: string): string | null {
  const raw = url.searchParams.get(name);
  return raw?.startsWith('eq.') ? raw.slice(3) : null;
}

function world(seedRow: Row | null = null): World {
  const w: World = {
    subs: new Map(seedRow ? [[String(seedRow.user_id), { ...seedRow }]] : []),
    holds: [], events: [],
    stripeSubs: new Map(), charges: new Map(), invoices: new Map(), invoicePayments: [],
    cancels: [], cancelAttempts: [], refunds: [], paymentIntents: new Map(),
    failStripeGet: null, failDbGet: null,
    failCancel: null, failRefund: null, failHoldWrite: null,
    impl: undefined as unknown as typeof fetch,
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  w.impl = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const rawBody = init.body ? String(init.body) : null;
    const body = rawBody && rawBody.startsWith('{') || rawBody?.startsWith('[')
      ? JSON.parse(rawBody)
      : null;

    // --- Stripe API
    if (url.hostname === 'api.stripe.com') {
      const parts = url.pathname.split('/').filter(Boolean); // v1, resource, id
      const [, resource, id] = parts;
      if (method === 'GET' && w.failStripeGet) return json({ error: {} }, w.failStripeGet);
      if (resource === 'subscriptions' && method === 'GET') {
        const sub = w.stripeSubs.get(id);
        return sub ? json(sub) : json({ error: {} }, 404);
      }
      if (resource === 'subscriptions' && method === 'DELETE') {
        w.cancelAttempts.push(id);
        if (w.failCancel) return json({ error: {} }, w.failCancel);
        w.cancels.push(id);
        const sub = w.stripeSubs.get(id);
        if (sub) sub.status = 'canceled';
        return json(sub ?? { id, status: 'canceled' });
      }
      if (resource === 'invoices' && method === 'GET' && !id) {
        const subId = url.searchParams.get('subscription');
        const rows = [...w.invoices.values()]
          .filter((inv) => !subId || inv.subscription === subId);
        return json({ data: rows });
      }
      if (resource === 'payment_intents' && method === 'GET') {
        const intent = w.paymentIntents.get(id);
        return intent ? json(intent) : json({ error: {} }, 404);
      }
      if (resource === 'refunds' && method === 'POST') {
        if (w.failRefund) return json({ error: {} }, w.failRefund);
        const form = new URLSearchParams(rawBody ?? '');
        const headers = (init.headers ?? {}) as Record<string, string>;
        const idempotencyKey = headers['Idempotency-Key'] ?? null;
        const prior = w.refunds.find((r) => r.idempotency_key === idempotencyKey);
        if (prior) return json(prior);
        const chargeId = form.get('charge');
        const amount = Number(form.get('amount') ?? 0);
        const charge = chargeId ? w.charges.get(chargeId) : undefined;
        if (charge && Number(charge.amount_refunded ?? 0) >= Number(charge.amount ?? 0)) {
          return json({ error: { code: 'charge_already_refunded' } }, 400);
        }
        if (charge) charge.amount_refunded = Number(charge.amount_refunded ?? 0) + amount;
        const refund: Row = {
          id: `re_${w.refunds.length + 1}`, charge: chargeId,
          payment_intent: form.get('payment_intent'), amount,
          reason: form.get('reason'), idempotency_key: idempotencyKey,
          metadata_duplicate: form.get('metadata[toby_duplicate_subscription]'),
          metadata_kept: form.get('metadata[toby_kept_subscription]'),
        };
        w.refunds.push(refund);
        return json(refund);
      }
      if (resource === 'invoice_payments' && method === 'GET') {
        const type = url.searchParams.get('payment[type]');
        const pi = url.searchParams.get('payment[payment_intent]');
        const ch = url.searchParams.get('payment[charge]');
        const rows = w.invoicePayments.filter((entry) => {
          const payment = (entry.payment ?? {}) as Row;
          if (type && payment.type !== type) return false;
          if (pi && payment.payment_intent !== pi) return false;
          if (ch && payment.charge !== ch) return false;
          return true;
        });
        return json({ data: rows });
      }
      if (resource === 'charges' && method === 'GET') {
        const charge = w.charges.get(id);
        return charge ? json(charge) : json({ error: {} }, 404);
      }
      if (resource === 'invoices' && method === 'GET') {
        const invoice = w.invoices.get(id);
        return invoice ? json(invoice) : json({ error: {} }, 404);
      }
      return json({ error: {} }, 404);
    }

    // --- PostgREST
    const table = url.pathname.split('/').pop();
    if (method === 'GET' && w.failDbGet) return json({ message: 'boom' }, w.failDbGet);
    if (table === 'subscriptions' && method === 'GET') {
      let rows = [...w.subs.values()];
      for (const col of ['user_id', 'stripe_subscription_id', 'stripe_customer_id']) {
        const want = eqParam(url, col);
        if (want) rows = rows.filter((r) => r[col] === want);
      }
      return json(rows.slice(0, 1));
    }
    if (table === 'subscriptions' && method === 'POST') {
      for (const row of body as Row[]) w.subs.set(String(row.user_id), { ...row });
      return new Response('', { status: 201 });
    }
    if (table === 'stripe_billing_holds' && method === 'GET') {
      let rows = w.holds;
      const sub = eqParam(url, 'stripe_subscription_id');
      const status = eqParam(url, 'status');
      if (sub) rows = rows.filter((r) => r.stripe_subscription_id === sub);
      if (status) rows = rows.filter((r) => r.status === status);
      return json(rows.slice(0, 1));
    }
    if (table === 'stripe_billing_holds' && method === 'POST') {
      if (w.failHoldWrite) return json({ message: 'boom' }, w.failHoldWrite);
      for (const row of body as Row[]) {
        const i = w.holds.findIndex((h) => h.event_id && h.event_id === row.event_id);
        if (i >= 0) w.holds[i] = { ...w.holds[i], ...row };
        else w.holds.push({ ...row });
      }
      return new Response('', { status: 201 });
    }
    if (table === 'stripe_billing_holds' && method === 'PATCH') {
      const dispute = eqParam(url, 'stripe_dispute_id');
      const subId = eqParam(url, 'stripe_subscription_id');
      const status = eqParam(url, 'status');
      for (const hold of w.holds) {
        if ((!dispute || hold.stripe_dispute_id === dispute) &&
            (!subId || hold.stripe_subscription_id === subId) &&
            (!status || hold.status === status)) {
          Object.assign(hold, body);
        }
      }
      return new Response(null, { status: 204 });
    }
    if (table === 'stripe_webhook_events' && method === 'GET') {
      let rows = w.events;
      const eventId = eqParam(url, 'event_id');
      const sub = eqParam(url, 'stripe_subscription_id');
      const objectId = eqParam(url, 'stripe_object_id');
      if (eventId) rows = rows.filter((r) => r.event_id === eventId);
      if (sub) rows = rows.filter((r) => r.stripe_subscription_id === sub);
      if (objectId) rows = rows.filter((r) => r.stripe_object_id === objectId);
      rows = [...rows].sort((a, b) =>
        Number(b.event_created ?? 0) - Number(a.event_created ?? 0));
      return json(rows.slice(0, 1));
    }
    if (table === 'stripe_webhook_events' && method === 'POST') {
      for (const row of body as Row[]) {
        const i = w.events.findIndex((e) => e.event_id === row.event_id);
        if (i >= 0) w.events[i] = { ...w.events[i], ...row };
        else w.events.push({ ...row });
      }
      return new Response('', { status: 201 });
    }
    if (table === 'license_keys' && method === 'POST') {
      return new Response('', { status: 201 });
    }
    return json({ message: `unhandled ${method} ${table}` }, 404);
  }) as unknown as typeof fetch;
  return w;
}

const deps = (w: World, extra: Record<string, unknown> = {}) => ({
  supabaseUrl: 'https://stub.supabase.co', serviceRoleKey: 'k',
  webhookSecret: SECRET, stripeSecretKey: 'sk_stub',
  fetchImpl: w.impl, nowMs: now, ...extra,
});

let eventSeq = 0;
function evt(type: string, object: Row, opts: { id?: string; created?: number; livemode?: boolean } = {}): string {
  eventSeq += 1;
  return JSON.stringify({
    id: opts.id ?? `evt_${eventSeq}`, type,
    livemode: opts.livemode ?? true,
    created: opts.created ?? nowSec,
    data: { object },
  });
}
async function send(w: World, body: string, extra: Record<string, unknown> = {}) {
  return handleStripeWebhook(body, sign(body), deps(w, extra));
}

function stripeSub(overrides: Row = {}): Row {
  return {
    id: 'sub_1', customer: 'cus_1', status: 'active',
    current_period_end: Math.floor(future / 1000), cancel_at_period_end: false,
    metadata: { user_id: userId },
    items: { data: [{ quantity: 1, price: monthly }] },
    ...overrides,
  };
}
const plusRow: Row = {
  user_id: userId, plan: 'plus', status: 'active', price_id: 'price_m',
  billing_interval: 'month', stripe_customer_id: 'cus_1',
  stripe_subscription_id: 'sub_1', current_period_end: new Date(future).toISOString(),
};
/** Seed a paid sub_1 with charge ch_1 on invoice in_1, as Stripe shapes it. */
function seedPaid(w: World, chargeOverrides: Row = {}): void {
  w.stripeSubs.set('sub_1', stripeSub());
  w.charges.set('ch_1', {
    id: 'ch_1', customer: 'cus_1', invoice: 'in_1',
    amount: 799, amount_refunded: 0, currency: 'usd', ...chargeOverrides,
  });
  w.invoices.set('in_1', { id: 'in_1', customer: 'cus_1', subscription: 'sub_1' });
}

/**
 * Seed an active original (sub_original, older) plus an active duplicate
 * (sub_duplicate, newer) with a paid $7.99 charge ch_duplicate on invoice
 * in_duplicate, as Stripe shapes them. Stored row points at the original.
 */
function seedDuplicatePair(w: World, duplicateOverrides: Row = {}): void {
  w.stripeSubs.set('sub_original', stripeSub({
    id: 'sub_original', created: nowSec - 1000, latest_invoice: 'in_original',
  }));
  w.charges.set('ch_original', {
    id: 'ch_original', customer: 'cus_1', invoice: 'in_original',
    amount: 799, amount_refunded: 0, currency: 'usd',
  });
  w.invoices.set('in_original', {
    id: 'in_original', customer: 'cus_1', subscription: 'sub_original',
    charge: 'ch_original', amount_paid: 799, status: 'paid',
  });
  w.stripeSubs.set('sub_duplicate', stripeSub({
    id: 'sub_duplicate', created: nowSec - 500, latest_invoice: 'in_duplicate',
    ...duplicateOverrides,
  }));
  w.charges.set('ch_duplicate', {
    id: 'ch_duplicate', customer: 'cus_1', invoice: 'in_duplicate',
    amount: 799, amount_refunded: 0, currency: 'usd',
  });
  w.invoices.set('in_duplicate', {
    id: 'in_duplicate', customer: 'cus_1', subscription: 'sub_duplicate',
    charge: 'ch_duplicate', amount_paid: 799, status: 'paid',
  });
}
const originalRow: Row = { ...plusRow, stripe_subscription_id: 'sub_original' };

async function main(): Promise<void> {
  // Unapproved price never grants Plus.
  {
    const w = world();
    w.stripeSubs.set('sub_1', stripeSub({
      items: { data: [{ quantity: 1, price: { ...monthly, unit_amount: 100 } }] },
    }));
    const r = await send(w, evt('customer.subscription.updated', stripeSub()));
    check('unapproved price ignored', r.body.ignored === 'unapproved_price', JSON.stringify(r.body));
    check('unapproved price writes no subscription row', w.subs.size === 0);
  }
  // Incomplete subscription is recorded but does not grant Plus.
  {
    const w = world();
    w.stripeSubs.set('sub_1', stripeSub({ status: 'incomplete' }));
    await send(w, evt('customer.subscription.created', stripeSub({ status: 'incomplete' })));
    check('incomplete stored as free', w.subs.get(userId)?.plan === 'free');
    check('incomplete keeps stripe ids for portal/blocking',
      w.subs.get(userId)?.stripe_customer_id === 'cus_1');
  }
  // past_due webhook storage follows the grace rule.
  {
    const w = world();
    w.stripeSubs.set('sub_1', stripeSub({ status: 'past_due' }));
    await send(w, evt('customer.subscription.updated', stripeSub({ status: 'past_due' })));
    check('past_due inside period stored plus', w.subs.get(userId)?.plan === 'plus');
    const w2 = world();
    w2.stripeSubs.set('sub_1', stripeSub({
      status: 'past_due', current_period_end: Math.floor(past / 1000),
    }));
    await send(w2, evt('customer.subscription.updated', stripeSub({ status: 'past_due' })));
    check('past_due after period stored free', w2.subs.get(userId)?.plan === 'free');
  }
  // Exact replay is deduped by event id and changes nothing.
  {
    const w = world();
    seedPaid(w);
    const body = evt('customer.subscription.updated', stripeSub(), { id: 'evt_replay' });
    const first = await send(w, body);
    const rowAfterFirst = JSON.stringify(w.subs.get(userId));
    const second = await send(w, body);
    check('first delivery grants plus', first.body.plan === 'plus', JSON.stringify(first.body));
    check('replayed event deduped', second.body.ignored === 'duplicate_event', JSON.stringify(second.body));
    check('replay leaves row unchanged', JSON.stringify(w.subs.get(userId)) === rowAfterFirst);
  }
  // Ordering watermark: an older subscription event after a newer one is stale.
  {
    const w = world();
    seedPaid(w);
    await send(w, evt('customer.subscription.updated', stripeSub(), { created: nowSec + 100 }));
    // Stripe now says incomplete, but this event predates the processed one.
    w.stripeSubs.set('sub_1', stripeSub({ status: 'incomplete' }));
    const stale = await send(w, evt('customer.subscription.updated',
      stripeSub({ status: 'incomplete' }), { created: nowSec + 50 }));
    check('stale subscription event ignored', stale.body.ignored === 'stale_event', JSON.stringify(stale.body));
    check('stale event does not strip plus', w.subs.get(userId)?.plan === 'plus');
  }
  // A duplicate subscription cannot overwrite a blocking first subscription.
  {
    const w = world({ ...plusRow, status: 'past_due', stripe_subscription_id: 'sub_original' });
    w.stripeSubs.set('sub_duplicate', stripeSub({ id: 'sub_duplicate' }));
    const r = await send(w, evt('customer.subscription.created', stripeSub({ id: 'sub_duplicate' })));
    check('duplicate subscription ignored', r.body.ignored === 'duplicate_subscription', JSON.stringify(r.body));
    check('duplicate writes nothing', w.subs.get(userId)?.stripe_subscription_id === 'sub_original');
  }

  // ---- Duplicate safeguard: second active approved subscription is
  // auto-cancelled + refunded, original kept, hold/log recorded.
  {
    const w = world(originalRow);
    seedDuplicatePair(w);
    const rowBefore = JSON.stringify(w.subs.get(userId));
    const body = evt('customer.subscription.created',
      stripeSub({ id: 'sub_duplicate', created: nowSec - 500 }),
      { id: 'evt_duplicate_1' });
    const r = await send(w, body);
    check('duplicate auto-cancelled and refunded',
      r.status === 200 &&
      r.body.action === 'duplicate_subscription_cancelled_refunded' &&
      r.body.kept_subscription === 'sub_original' &&
      r.body.cancelled_subscription === 'sub_duplicate' &&
      r.body.refunded_cents === 799, JSON.stringify(r.body));
    check('only the duplicate is cancelled in Stripe',
      JSON.stringify(w.cancels) === JSON.stringify(['sub_duplicate']) &&
      w.stripeSubs.get('sub_original')?.status === 'active');
    check('duplicate charge refunded in full once, reason duplicate',
      w.refunds.length === 1 && w.refunds[0].charge === 'ch_duplicate' &&
      w.refunds[0].amount === 799 && w.refunds[0].reason === 'duplicate' &&
      w.charges.get('ch_duplicate')?.amount_refunded === 799 &&
      w.charges.get('ch_original')?.amount_refunded === 0);
    check('refund carries deterministic idempotency key',
      String(w.refunds[0].idempotency_key).startsWith(
        'toby-duplicate-refund-sub_duplicate-ch_duplicate-'));
    check('original row untouched by duplicate remediation',
      JSON.stringify(w.subs.get(userId)) === rowBefore);
    check('duplicate hold recorded active with charge and amount',
      w.holds.length === 1 && w.holds[0].status === 'active' &&
      w.holds[0].reason === 'refund' &&
      w.holds[0].stripe_subscription_id === 'sub_duplicate' &&
      w.holds[0].stripe_charge_id === 'ch_duplicate' &&
      w.holds[0].amount_cents === 799);
    check('duplicate event logged with remediation outcome',
      w.events.some((e) => e.event_id === 'evt_duplicate_1' &&
        e.outcome === 'duplicate_subscription_cancelled_refunded'));

    // Exact replay: deduped, no second cancel/refund.
    const replay = await send(w, body);
    check('duplicate replay deduped without second refund',
      replay.body.ignored === 'duplicate_event' &&
      w.refunds.length === 1 && w.cancels.length === 1);
    // Fresh event id for the now-cancelled duplicate: idempotent completion
    // via the pending hold, still no second cancel/refund/hold.
    const again = await send(w, evt('customer.subscription.updated',
      stripeSub({ id: 'sub_duplicate', status: 'canceled' }),
      { created: nowSec + 10 }));
    check('duplicate re-delivery completes idempotently',
      again.body.action === 'duplicate_subscription_cancelled_refunded' &&
      again.body.refunded_cents === 0 &&
      again.body.total_refunded_cents === 799 &&
      w.refunds.length === 1 && w.cancels.length === 1 && w.holds.length === 1,
      JSON.stringify(again.body));
    // The refund's own charge.refunded event cannot downgrade the keeper.
    const refundEvent = await send(w, evt('charge.refunded', {
      id: 'ch_duplicate', customer: 'cus_1', invoice: 'in_duplicate',
      amount: 799, amount_refunded: 799, currency: 'usd',
    }, { created: nowSec + 20 }));
    check('duplicate refund event leaves keeper plus intact',
      refundEvent.body.ignored === 'charge_for_other_subscription' &&
      w.subs.get(userId)?.plan === 'plus' &&
      w.subs.get(userId)?.stripe_subscription_id === 'sub_original',
      JSON.stringify(refundEvent.body));
  }
  // Annual duplicate refunds the annual amount.
  {
    const w = world(originalRow);
    seedDuplicatePair(w, { items: { data: [{ quantity: 1, price: annual }] } });
    w.charges.set('ch_duplicate', {
      id: 'ch_duplicate', customer: 'cus_1', invoice: 'in_duplicate',
      amount: 5999, amount_refunded: 0, currency: 'usd',
    });
    const dupInvoice = w.invoices.get('in_duplicate');
    if (dupInvoice) dupInvoice.amount_paid = 5999;
    const r = await send(w, evt('customer.subscription.created',
      stripeSub({ id: 'sub_duplicate' })));
    check('annual duplicate refunded 5999',
      r.body.refunded_cents === 5999 && w.refunds[0]?.amount === 5999,
      JSON.stringify(r.body));
  }
  // Unapproved-price duplicate is never auto-refunded.
  {
    const w = world(originalRow);
    seedDuplicatePair(w, {
      items: { data: [{ quantity: 1, price: { ...monthly, unit_amount: 100 } }] },
    });
    const r = await send(w, evt('customer.subscription.created',
      stripeSub({ id: 'sub_duplicate' })));
    check('unapproved duplicate ignored without cancel or refund',
      r.body.ignored === 'duplicate_subscription' &&
      w.cancels.length === 0 && w.refunds.length === 0 && w.holds.length === 0,
      JSON.stringify(r.body));
  }
  // Refund failure: retryable 500, event unrecorded, hold pending; retry
  // completes the refund exactly once and does not re-cancel.
  {
    const w = world(originalRow);
    seedDuplicatePair(w);
    w.failRefund = 500;
    const body = evt('customer.subscription.created',
      stripeSub({ id: 'sub_duplicate' }), { id: 'evt_duplicate_refund_fail' });
    const failed = await send(w, body);
    check('duplicate refund failure returns retryable 500',
      failed.status === 500 && w.events.length === 0 &&
      w.holds.length === 1 && w.cancels.length === 1 && w.refunds.length === 0,
      JSON.stringify(failed.body));
    w.failRefund = null;
    const retried = await send(w, body);
    check('duplicate refund retry succeeds exactly once',
      retried.body.action === 'duplicate_subscription_cancelled_refunded' &&
      retried.body.refunded_cents === 799 &&
      w.refunds.length === 1 && w.cancels.length === 1 &&
      w.cancelAttempts.length === 1 && w.holds.length === 1,
      JSON.stringify(retried.body));
  }
  // Cancel failure: 500 before any refund; retry cancels then refunds once.
  {
    const w = world(originalRow);
    seedDuplicatePair(w);
    w.failCancel = 502;
    const body = evt('customer.subscription.created',
      stripeSub({ id: 'sub_duplicate' }), { id: 'evt_duplicate_cancel_fail' });
    const failed = await send(w, body);
    check('duplicate cancel failure returns 500 without refunding',
      failed.status === 500 && w.events.length === 0 &&
      w.refunds.length === 0 && w.cancels.length === 0,
      JSON.stringify(failed.body));
    w.failCancel = null;
    const retried = await send(w, body);
    check('duplicate cancel retry then refunds exactly once',
      retried.body.refunded_cents === 799 &&
      JSON.stringify(w.cancels) === JSON.stringify(['sub_duplicate']) &&
      w.refunds.length === 1 && w.holds.length === 1,
      JSON.stringify(retried.body));
  }
  // DB failure writing the hold: 500 before any Stripe mutation; retry works.
  {
    const w = world(originalRow);
    seedDuplicatePair(w);
    w.failHoldWrite = 503;
    const body = evt('customer.subscription.created',
      stripeSub({ id: 'sub_duplicate' }), { id: 'evt_duplicate_db_fail' });
    const failed = await send(w, body);
    check('duplicate hold DB failure returns 500 with no Stripe mutation',
      failed.status === 500 && w.events.length === 0 &&
      w.cancelAttempts.length === 0 && w.refunds.length === 0,
      JSON.stringify(failed.body));
    w.failHoldWrite = null;
    const retried = await send(w, body);
    check('duplicate DB-failure retry succeeds exactly once',
      retried.body.refunded_cents === 799 &&
      w.cancels.length === 1 && w.refunds.length === 1 && w.holds.length === 1,
      JSON.stringify(retried.body));
  }
  // Stripe re-read failure for the original: retryable, nothing mutated.
  {
    const w = world(originalRow);
    seedDuplicatePair(w);
    // Duplicate re-read succeeds, original re-read then fails: fail all GETs
    // after seeding by pointing the duplicate payload at fresh state is not
    // possible, so instead remove the original from Stripe (404 handled as
    // gone) is covered below; here a hard GET failure must 500.
    w.failStripeGet = 500;
    const r = await send(w, evt('customer.subscription.created',
      stripeSub({ id: 'sub_duplicate' })));
    check('duplicate stripe failure returns 500 with no mutation',
      r.status === 500 && w.cancels.length === 0 && w.refunds.length === 0,
      JSON.stringify(r.body));
  }
  // Out-of-order delivery: stored subscription is the NEWER duplicate, the
  // incoming older one is the original to keep.
  {
    const w = world({ ...plusRow, stripe_subscription_id: 'sub_newer' });
    w.stripeSubs.set('sub_newer', stripeSub({
      id: 'sub_newer', created: nowSec - 500, latest_invoice: 'in_newer',
    }));
    w.charges.set('ch_newer', {
      id: 'ch_newer', customer: 'cus_1', invoice: 'in_newer',
      amount: 799, amount_refunded: 0, currency: 'usd',
    });
    w.invoices.set('in_newer', {
      id: 'in_newer', customer: 'cus_1', subscription: 'sub_newer',
      charge: 'ch_newer', amount_paid: 799, status: 'paid',
    });
    w.stripeSubs.set('sub_older', stripeSub({
      id: 'sub_older', created: nowSec - 1000, latest_invoice: 'in_older',
    }));
    const r = await send(w, evt('customer.subscription.created',
      stripeSub({ id: 'sub_older', created: nowSec - 1000 })));
    check('out-of-order duplicate cancels newest, keeps older original',
      r.body.kept_subscription === 'sub_older' &&
      r.body.cancelled_subscription === 'sub_newer' &&
      JSON.stringify(w.cancels) === JSON.stringify(['sub_newer']) &&
      w.refunds.length === 1 && w.refunds[0].charge === 'ch_newer' &&
      w.subs.get(userId)?.stripe_subscription_id === 'sub_older' &&
      w.subs.get(userId)?.plan === 'plus',
      JSON.stringify(r.body));
  }
  // Stored original already cancelled in Stripe (stale row): the incoming
  // subscription is a legitimate resubscribe, not a duplicate to refund.
  {
    const w = world(originalRow);
    seedDuplicatePair(w);
    const original = w.stripeSubs.get('sub_original');
    if (original) original.status = 'canceled';
    const r = await send(w, evt('customer.subscription.created',
      stripeSub({ id: 'sub_duplicate' })));
    check('stale-cancelled original lets resubscribe through unrefunded',
      r.body.plan === 'plus' && w.cancels.length === 0 && w.refunds.length === 0 &&
      w.subs.get(userId)?.stripe_subscription_id === 'sub_duplicate',
      JSON.stringify(r.body));
  }
  // PaymentIntent-only invoice linkage still resolves and refunds the charge.
  {
    const w = world(originalRow);
    seedDuplicatePair(w);
    w.invoices.set('in_duplicate', {
      id: 'in_duplicate', customer: 'cus_1', subscription: 'sub_duplicate',
      payment_intent: 'pi_duplicate', amount_paid: 799, status: 'paid',
    });
    w.paymentIntents.set('pi_duplicate', {
      id: 'pi_duplicate', status: 'succeeded', amount_received: 799,
      currency: 'usd', latest_charge: 'ch_duplicate',
    });
    const r = await send(w, evt('customer.subscription.created',
      stripeSub({ id: 'sub_duplicate' })));
    check('payment-intent-linked duplicate charge refunded',
      r.body.refunded_cents === 799 && w.refunds[0]?.charge === 'ch_duplicate',
      JSON.stringify(r.body));
  }
  // Duplicate with nothing paid yet: cancel only, no refund.
  {
    const w = world(originalRow);
    seedDuplicatePair(w);
    w.invoices.set('in_duplicate', {
      id: 'in_duplicate', customer: 'cus_1', subscription: 'sub_duplicate',
      amount_paid: 0, status: 'open',
    });
    const r = await send(w, evt('customer.subscription.created',
      stripeSub({ id: 'sub_duplicate' })));
    check('unpaid duplicate cancelled without refund',
      r.body.action === 'duplicate_subscription_cancelled_refunded' &&
      r.body.refunded_cents === 0 &&
      JSON.stringify(w.cancels) === JSON.stringify(['sub_duplicate']) &&
      w.refunds.length === 0,
      JSON.stringify(r.body));
  }

  // Linkage: metadata naming another user cannot steal a stored subscription.
  {
    const w = world(plusRow);
    seedPaid(w);
    w.stripeSubs.set('sub_1', stripeSub({ metadata: { user_id: otherUserId } }));
    const r = await send(w, evt('customer.subscription.updated',
      stripeSub({ metadata: { user_id: otherUserId } })));
    check('linkage mismatch ignored', r.body.ignored === 'linkage_mismatch', JSON.stringify(r.body));
    check('linkage mismatch writes no other row', !w.subs.has(otherUserId));
  }
  // Stripe re-read failure is a retryable 500, never a stale-payload write,
  // and the event is not recorded so the retry can succeed.
  {
    const w = world();
    seedPaid(w);
    w.failStripeGet = 500;
    const body = evt('customer.subscription.updated', stripeSub(), { id: 'evt_retry' });
    const failed = await send(w, body);
    check('retrieve failure returns 500', failed.status === 500, JSON.stringify(failed.body));
    check('retrieve failure writes nothing', w.subs.size === 0);
    check('failed event not recorded', w.events.length === 0);
    w.failStripeGet = null;
    const retried = await send(w, body);
    check('retry after retrieve failure succeeds', retried.body.plan === 'plus', JSON.stringify(retried.body));
  }
  // Database read failure is a retryable 500, not a 200 "unmatched".
  {
    const w = world();
    seedPaid(w);
    w.failDbGet = 503;
    const r = await send(w, evt('customer.subscription.updated', stripeSub()));
    check('db read failure returns 500', r.status === 500, JSON.stringify(r.body));
    check('db read failure writes nothing', w.subs.size === 0);
  }

  // ---- Full refund: hold + downgrade + Stripe cancel, then no re-grant.
  {
    const w = world(plusRow);
    seedPaid(w, { amount_refunded: 799 });
    const refundBody = evt('charge.refunded', {
      id: 'ch_1', customer: 'cus_1', invoice: 'in_1',
      amount: 799, amount_refunded: 799, currency: 'usd',
    }, { id: 'evt_refund_full', created: nowSec + 10 });
    const r = await send(w, refundBody);
    check('full refund ends plus', w.subs.get(userId)?.plan === 'free' &&
      w.subs.get(userId)?.status === 'refunded' &&
      w.subs.get(userId)?.current_period_end === null, JSON.stringify(r.body));
    check('full refund writes durable hold',
      w.holds.length === 1 && w.holds[0].status === 'active' &&
      w.holds[0].reason === 'refund' && w.holds[0].stripe_subscription_id === 'sub_1');
    check('full refund cancels stripe subscription', w.cancels.includes('sub_1'));

    // Operator/renewal race: Stripe subscription looks active again and a
    // NEWER subscription.updated arrives. The hold must still block Plus.
    w.stripeSubs.set('sub_1', stripeSub({ status: 'active' }));
    const updated = await send(w, evt('customer.subscription.updated', stripeSub(),
      { created: nowSec + 20 }));
    check('refund -> subscription.updated cannot restore plus',
      w.subs.get(userId)?.plan === 'free' && updated.body.ignored === 'billing_hold',
      JSON.stringify(updated.body));

    // Refund -> subscription.deleted with a future period end stays free.
    const deleted = await send(w, evt('customer.subscription.deleted',
      stripeSub({ status: 'canceled' }), { created: nowSec + 30 }));
    check('refund -> subscription.deleted cannot restore plus',
      w.subs.get(userId)?.plan === 'free' &&
      w.subs.get(userId)?.current_period_end === null, JSON.stringify(deleted.body));

    // Resubscribe on a NEW subscription id is not held and grants Plus.
    w.stripeSubs.set('sub_2', stripeSub({ id: 'sub_2' }));
    const resub = await send(w, evt('customer.subscription.created',
      stripeSub({ id: 'sub_2' }), { created: nowSec + 40 }));
    check('resubscribe after refund grants plus on new subscription',
      resub.body.plan === 'plus' && w.subs.get(userId)?.stripe_subscription_id === 'sub_2',
      JSON.stringify(resub.body));

    // Duplicate refund replay after resubscribe: exact replay deduped, and
    // even a fresh event id for the old charge cannot downgrade sub_2.
    const replay = await send(w, refundBody);
    check('duplicate refund replay deduped after resubscribe',
      replay.body.ignored === 'duplicate_event' && w.subs.get(userId)?.plan === 'plus');
    const freshOldRefund = await send(w, evt('charge.refunded', {
      id: 'ch_1', customer: 'cus_1', invoice: 'in_1',
      amount: 799, amount_refunded: 799, currency: 'usd',
    }, { created: nowSec + 50 }));
    check('old-subscription refund cannot downgrade new subscription',
      freshOldRefund.body.ignored === 'charge_for_other_subscription' &&
      w.subs.get(userId)?.plan === 'plus', JSON.stringify(freshOldRefund.body));
  }
  // Partial refund keeps Plus and writes no hold.
  {
    const w = world(plusRow);
    seedPaid(w, { amount_refunded: 100 });
    const r = await send(w, evt('charge.refunded', {
      id: 'ch_1', customer: 'cus_1', invoice: 'in_1',
      amount: 799, amount_refunded: 100, currency: 'usd',
    }));
    check('partial refund keeps plus', r.body.ignored === 'partial_refund' &&
      w.subs.get(userId)?.plan === 'plus' && w.holds.length === 0, JSON.stringify(r.body));
  }
  // A charge with no subscription linkage never ends Plus.
  {
    const w = world(plusRow);
    seedPaid(w);
    w.charges.set('ch_one_time', {
      id: 'ch_one_time', customer: 'cus_1', invoice: null,
      amount: 799, amount_refunded: 799, currency: 'usd',
    });
    const r = await send(w, evt('charge.refunded', {
      id: 'ch_one_time', customer: 'cus_1', amount: 799, amount_refunded: 799,
    }));
    check('unlinked charge refund ignored', r.body.ignored === 'charge_without_subscription' &&
      w.subs.get(userId)?.plan === 'plus', JSON.stringify(r.body));
  }
  // Basil shape (2025-03-31+): charge has NO invoice field; linkage is
  // charge -> payment_intent -> invoice_payments -> invoice -> parent
  // subscription. This is the live test-mode refund that was ignored as
  // charge_without_subscription, leaving Plus in place.
  {
    const w = world(plusRow);
    seedPaid(w);
    w.charges.set('ch_1', {
      id: 'ch_1', customer: 'cus_1', payment_intent: 'pi_1',
      amount: 799, amount_refunded: 799, currency: 'usd',
    });
    w.invoices.set('in_1', {
      id: 'in_1', customer: 'cus_1',
      parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_1' } },
    });
    w.invoicePayments.push({
      id: 'inpay_1', invoice: 'in_1', status: 'paid',
      payment: { type: 'payment_intent', payment_intent: 'pi_1' },
    });
    const r = await send(w, evt('charge.refunded', {
      id: 'ch_1', customer: 'cus_1', payment_intent: 'pi_1',
      amount: 799, amount_refunded: 799, currency: 'usd',
    }));
    check('basil full refund ends plus', r.body.plan === 'free' &&
      w.subs.get(userId)?.plan === 'free' &&
      w.subs.get(userId)?.status === 'refunded', JSON.stringify(r.body));
    check('basil full refund writes hold and cancels',
      w.holds.length === 1 && w.holds[0].reason === 'refund' &&
      w.holds[0].stripe_subscription_id === 'sub_1' && w.cancels.includes('sub_1'));
    const updated = await send(w, evt('customer.subscription.updated', stripeSub(),
      { created: nowSec + 20 }));
    check('basil refund -> subscription.updated cannot restore plus',
      w.subs.get(userId)?.plan === 'free' && updated.body.ignored === 'billing_hold',
      JSON.stringify(updated.body));
  }
  // Basil one-time charge: payment_intent present but no invoice payment
  // links it to any invoice, so Plus is untouched.
  {
    const w = world(plusRow);
    seedPaid(w);
    w.charges.set('ch_basil_one_time', {
      id: 'ch_basil_one_time', customer: 'cus_1', payment_intent: 'pi_one_time',
      amount: 799, amount_refunded: 799, currency: 'usd',
    });
    const r = await send(w, evt('charge.refunded', {
      id: 'ch_basil_one_time', customer: 'cus_1', payment_intent: 'pi_one_time',
      amount: 799, amount_refunded: 799, currency: 'usd',
    }));
    check('basil unlinked charge refund ignored',
      r.body.ignored === 'charge_without_subscription' &&
      w.subs.get(userId)?.plan === 'plus' && w.holds.length === 0, JSON.stringify(r.body));
  }

  // ---- Realistic dispute payload: NO customer field, only charge.
  {
    const w = world(plusRow);
    seedPaid(w);
    const dispute = {
      id: 'dp_1', object: 'dispute', amount: 799, currency: 'usd',
      charge: 'ch_1', payment_intent: 'pi_1', reason: 'fraudulent',
      status: 'needs_response',
    };
    const opened = await send(w, evt('charge.dispute.created', dispute, { created: nowSec + 10 }));
    check('realistic dispute suspends plus', w.subs.get(userId)?.plan === 'free' &&
      w.subs.get(userId)?.status === 'disputed', JSON.stringify(opened.body));
    check('dispute writes durable hold', w.holds.length === 1 &&
      w.holds[0].reason === 'dispute' && w.holds[0].stripe_dispute_id === 'dp_1');
    check('dispute opened does not cancel subscription', w.cancels.length === 0);

    // While disputed, a subscription update cannot restore Plus.
    const updated = await send(w, evt('customer.subscription.updated', stripeSub(),
      { created: nowSec + 20 }));
    check('disputed -> subscription.updated cannot restore plus',
      w.subs.get(userId)?.plan === 'free' && updated.body.ignored === 'billing_hold');

    // Dispute won releases the hold and restores Plus from Stripe state.
    const won = await send(w, evt('charge.dispute.closed',
      { ...dispute, status: 'won' }, { created: nowSec + 30 }));
    check('dispute won releases hold', w.holds[0].status === 'released');
    check('dispute won restores plus', won.body.plan === 'plus' &&
      w.subs.get(userId)?.plan === 'plus', JSON.stringify(won.body));

    // A late-arriving older dispute.created for the same dispute is stale.
    const lateCreated = await send(w, evt('charge.dispute.created', dispute,
      { created: nowSec + 10 }));
    check('late dispute.created after won is stale',
      lateCreated.body.ignored === 'stale_event' && w.subs.get(userId)?.plan === 'plus',
      JSON.stringify(lateCreated.body));
  }
  // Dispute lost: hold kept, Plus ended, subscription cancelled.
  {
    const w = world(plusRow);
    seedPaid(w);
    const dispute = {
      id: 'dp_2', object: 'dispute', amount: 799, currency: 'usd',
      charge: 'ch_1', payment_intent: 'pi_1', status: 'needs_response',
    };
    await send(w, evt('charge.dispute.created', dispute, { created: nowSec + 10 }));
    const lost = await send(w, evt('charge.dispute.closed',
      { ...dispute, status: 'lost' }, { created: nowSec + 20 }));
    check('dispute lost ends plus', lost.body.plan === 'free' &&
      w.subs.get(userId)?.status === 'dispute_lost', JSON.stringify(lost.body));
    check('dispute lost keeps active hold',
      w.holds.some((h) => h.status === 'active' && h.reason === 'dispute'));
    check('dispute lost cancels stripe subscription', w.cancels.includes('sub_1'));
    const updated = await send(w, evt('customer.subscription.updated', stripeSub(),
      { created: nowSec + 30 }));
    check('dispute lost -> subscription.updated cannot restore plus',
      w.subs.get(userId)?.plan === 'free' && updated.body.ignored === 'billing_hold');
  }
  // Dispute charge re-read failure is retryable, not a silent 200.
  {
    const w = world(plusRow);
    seedPaid(w);
    w.failStripeGet = 429;
    const r = await send(w, evt('charge.dispute.created', {
      id: 'dp_3', charge: 'ch_1', amount: 799, currency: 'usd', status: 'needs_response',
    }));
    check('dispute retrieve failure returns 500', r.status === 500, JSON.stringify(r.body));
    check('dispute retrieve failure leaves row untouched',
      w.subs.get(userId)?.plan === 'plus' && w.holds.length === 0);
  }

  // ---- Test-mode gate: flag AND a test-mode secret key are both required.
  // The test project (flag on + sk_test_/rk_test_) processes test events;
  // production (live key) rejects them even if the flag is set by mistake.
  check('sk_test_ key recognised as test-mode', isTestModeStripeKey('sk_test_stub'));
  check('rk_test_ key recognised as test-mode', isTestModeStripeKey('rk_test_stub'));
  check('sk_live_ key is not test-mode', !isTestModeStripeKey('sk_live_stub'));
  check('rk_live_ key is not test-mode', !isTestModeStripeKey('rk_live_stub'));
  check('missing key fails closed', !isTestModeStripeKey(undefined) && !isTestModeStripeKey(''));
  check('unrecognised key fails closed', !isTestModeStripeKey('sk_stub'));
  {
    const body = () => evt('customer.subscription.created', stripeSub(), { livemode: false });

    const wDefault = world(); seedPaid(wDefault);
    const ignored = await send(wDefault, body());
    check('test-mode event ignored by default',
      ignored.body.ignored === 'test_mode_event' && wDefault.subs.size === 0, JSON.stringify(ignored.body));

    const wTestKeyNoFlag = world(); seedPaid(wTestKeyNoFlag);
    const noFlag = await send(wTestKeyNoFlag, body(), { stripeSecretKey: 'sk_test_stub' });
    check('test-mode event ignored with test key but no flag',
      noFlag.body.ignored === 'test_mode_event' && wTestKeyNoFlag.subs.size === 0, JSON.stringify(noFlag.body));

    const wProd = world(); seedPaid(wProd);
    const prodFlag = await send(wProd, body(),
      { allowTestModeEvents: true, stripeSecretKey: 'sk_live_stub' });
    check('production rejects test event even with flag set (live key)',
      prodFlag.body.ignored === 'test_mode_event' && wProd.subs.size === 0, JSON.stringify(prodFlag.body));

    const wNoKey = world(); seedPaid(wNoKey);
    const noKey = await send(wNoKey, body(),
      { allowTestModeEvents: true, stripeSecretKey: undefined });
    check('test-mode event ignored with flag but no secret key',
      noKey.body.ignored === 'test_mode_event' && wNoKey.subs.size === 0, JSON.stringify(noKey.body));

    const wTest = world(); seedPaid(wTest);
    const allowed = await send(wTest, body(),
      { allowTestModeEvents: true, stripeSecretKey: 'sk_test_stub' });
    check('test project processes test event (flag + sk_test_)',
      allowed.body.plan === 'plus' && wTest.subs.get(userId)?.plan === 'plus', JSON.stringify(allowed.body));

    const wRestricted = world(); seedPaid(wRestricted);
    const allowedRk = await send(wRestricted, body(),
      { allowTestModeEvents: true, stripeSecretKey: 'rk_test_stub' });
    check('test project processes test event (flag + rk_test_)',
      allowedRk.body.plan === 'plus' && wRestricted.subs.get(userId)?.plan === 'plus', JSON.stringify(allowedRk.body));

    // Live events are unaffected by the gate in production configuration.
    const wLive = world(); seedPaid(wLive);
    const live = await send(wLive, evt('customer.subscription.created', stripeSub()),
      { allowTestModeEvents: true, stripeSecretKey: 'sk_live_stub' });
    check('live event still processed with flag set (live key)',
      live.body.plan === 'plus' && wLive.subs.get(userId)?.plan === 'plus', JSON.stringify(live.body));
  }

  // Checkout completed at a promo-undercut amount is ignored.
  {
    const w = world();
    const r = await send(w, evt('checkout.session.completed', {
      id: 'cs_1', mode: 'subscription', payment_status: 'paid', currency: 'usd',
      amount_subtotal: 0, amount_total: 0,
      client_reference_id: userId, subscription: 'sub_1',
    }));
    check('undercut checkout amount ignored',
      r.body.ignored === 'unapproved_checkout_amount' && w.subs.size === 0, JSON.stringify(r.body));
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

  // --------------------------------- static migration / env-flag / docs
  const migration = readFileSync(
    'supabase/migrations/20261224020000_stripe_webhook_holds_and_dedup.sql', 'utf8');
  check('migration creates holds table', migration.includes('create table if not exists public.stripe_billing_holds'));
  check('migration creates webhook events table', migration.includes('create table if not exists public.stripe_webhook_events'));
  check('migration enables RLS on both tables',
    migration.includes('alter table public.stripe_billing_holds enable row level security') &&
    migration.includes('alter table public.stripe_webhook_events enable row level security'));
  check('migration revokes client access',
    migration.includes('revoke all on table public.stripe_billing_holds from authenticated') &&
    migration.includes('revoke all on table public.stripe_webhook_events from anon'));
  check('migration grants service role only',
    migration.includes('to service_role') && !/grant[^;]*to (anon|authenticated)/.test(migration));
  check('migration effective_plan honours holds and past_due grace',
    migration.includes('stripe_billing_holds') &&
    migration.includes("'active', 'trialing', 'past_due', 'canceled'"));
  const webhookIndex = readFileSync('supabase/functions/stripe-webhook/index.ts', 'utf8');
  check('test-mode flag defaults off in webhook entrypoint',
    webhookIndex.includes('Deno.env.get("STRIPE_ALLOW_TEST_MODE_EVENTS") === "true"'));
  const billingDocs = readFileSync('docs/TOBY_BILLING_SETUP.md', 'utf8');
  check('docs list charge webhook events',
    billingDocs.includes('charge.refunded') &&
    billingDocs.includes('charge.dispute.created') &&
    billingDocs.includes('charge.dispute.closed'));
  check('docs describe duplicate auto-cancel and refund safeguard',
    billingDocs.includes('Duplicate-subscription safeguard') &&
    billingDocs.includes('reason `duplicate`'));
  check('webhook entrypoint documents duplicate safeguard',
    webhookIndex.includes('auto-cancelled and its paid charge refunded'));
  check('docs warn test-mode flag is test-project only',
    billingDocs.includes('STRIPE_ALLOW_TEST_MODE_EVENTS') &&
    billingDocs.includes('Never set that flag in production'));

  check('docs state flag needs a test-mode secret key',
    billingDocs.includes('sk_test_') && billingDocs.includes('rk_test_'));
  const handler = readFileSync('supabase/functions/_shared/webhook-handler.ts', 'utf8');
  check('handler gates test events on test-mode key prefix',
    handler.includes('isTestModeStripeKey(deps.stripeSecretKey)'));

  console.log(`\nStripe billing checks: ${passed} passed, ${failures.length} failed`);
  for (const f of failures) console.error(`FAIL: ${f}`);
  if (failures.length) process.exit(1);
}

await main();
