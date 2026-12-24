/**
 * Stateful regression checks for the concurrent-checkout reservation fix.
 *
 * Exercises the real shared checkout orchestration
 * (supabase/functions/_shared/checkout.ts) against a fake atomic claim store
 * with the same semantics as public.claim_checkout_reservation and a fake
 * stateful Stripe (customers, subscriptions, prices, Checkout Sessions,
 * idempotency replay). No network, no Stripe account, no real payment.
 *
 * Covered: concurrent month+year, concurrent month+month, same-interval
 * retry returning the open session, different-interval retry blocked,
 * pre-existing open session (adopt vs block), expired-lease takeover,
 * explicit customer creation/reuse, blocking subscription, ambiguous
 * session-creation failure keeping the lease, expires_at alignment and
 * reservation-derived idempotency.
 *
 * Run: npx tsx scripts/check-checkout-reservation.ts
 */

import {
  CHECKOUT_LEASE_SECONDS,
  createTobyCheckout,
  reservationIdempotencyKey,
  type CheckoutDeps,
  type CheckoutReservation,
  type ClaimResult,
} from '../supabase/functions/_shared/checkout.ts';
import type { BillingInterval } from '../supabase/functions/_shared/billing.ts';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) { passed += 1; return; }
  failures.push(detail ? `${name} — ${detail}` : name);
}

const userId = '00000000-0000-4000-8000-0000000000aa';
let now = 1_800_000_000_000;
const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

// ------------------------------------------------------------- claim store
// Mirrors the SQL: insert-if-absent, takeover only when expired, otherwise
// return the active reservation. The mutation happens synchronously, which
// is what makes it atomic under concurrent async callers here, exactly as
// the primary key + row lock make it atomic in Postgres.
class ClaimStore {
  rows = new Map<string, CheckoutReservation>();
  private seq = 0;
  claim(user: string, interval: BillingInterval): ClaimResult {
    const existing = this.rows.get(user);
    if (!existing || existing.expiresAtMs <= now) {
      const reservation: CheckoutReservation = {
        reservationId: `00000000-0000-4000-8000-${String(++this.seq).padStart(12, '0')}`,
        billingInterval: interval,
        status: 'claimed',
        stripeCustomerId: null,
        stripeSessionId: null,
        expiresAtMs: now + CHECKOUT_LEASE_SECONDS * 1000,
      };
      this.rows.set(user, reservation);
      return { claimed: true, reservation: { ...reservation } };
    }
    return { claimed: false, reservation: { ...existing } };
  }
  release(user: string, reservationId: string): void {
    if (this.rows.get(user)?.reservationId === reservationId) this.rows.delete(user);
  }
  patch(user: string, reservationId: string, fields: Partial<CheckoutReservation>): boolean {
    const row = this.rows.get(user);
    if (!row || row.reservationId !== reservationId) return false;
    Object.assign(row, fields);
    return true;
  }
}

// -------------------------------------------------------------- fake Stripe
interface FakeSession {
  id: string; url: string; status: string; mode: string;
  customer: string; client_reference_id: string;
  metadata: Record<string, string>; expires_at: number;
}
class FakeStripe {
  customers: Array<Record<string, any>> = [];
  subscriptions: Array<Record<string, any>> = [];
  sessions: FakeSession[] = [];
  sessionForms: URLSearchParams[] = [];
  sessionIdempotencyKeys: string[] = [];
  customerCreations = 0;
  failNextSessionCreate: number | null = null;
  private seq = 0;
  private idempotentSessions = new Map<string, FakeSession>();
  private idempotentCustomers = new Map<string, Record<string, any>>();

  fetch = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const headers = (init.headers ?? {}) as Record<string, string>;
    const form = init.body instanceof URLSearchParams
      ? init.body
      : new URLSearchParams(String(init.body ?? ''));
    await tick(); // force interleaving between concurrent checkouts
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status });

    if (url.pathname === '/v1/customers' && method === 'GET') {
      const email = url.searchParams.get('email');
      return json({ data: this.customers.filter((c) => c.email === email) });
    }
    if (url.pathname === '/v1/customers' && method === 'POST') {
      const key = headers['Idempotency-Key'];
      if (key && this.idempotentCustomers.has(key)) {
        return json(this.idempotentCustomers.get(key));
      }
      this.customerCreations += 1;
      const customer = {
        id: `cus_${++this.seq}`,
        email: form.get('email'),
        metadata: { user_id: form.get('metadata[user_id]') },
      };
      this.customers.push(customer);
      if (key) this.idempotentCustomers.set(key, customer);
      return json(customer);
    }
    if (url.pathname === '/v1/subscriptions' && method === 'GET') {
      const customer = url.searchParams.get('customer');
      return json({ data: this.subscriptions.filter((s) => s.customer === customer) });
    }
    if (url.pathname === '/v1/prices' && method === 'GET') {
      const lookup = url.searchParams.get('lookup_keys[]');
      const annual = lookup === 'toby_plus_annual';
      return json({
        data: [{
          id: annual ? 'price_y' : 'price_m', active: true, currency: 'usd',
          unit_amount: annual ? 5999 : 799, lookup_key: lookup,
          metadata: { toby_plus: '1' },
          recurring: { interval: annual ? 'year' : 'month', interval_count: 1 },
        }],
      });
    }
    if (url.pathname === '/v1/checkout/sessions' && method === 'GET') {
      const customer = url.searchParams.get('customer');
      const status = url.searchParams.get('status');
      return json({
        data: this.sessions.filter((s) => s.customer === customer && s.status === status),
      });
    }
    if (url.pathname.startsWith('/v1/checkout/sessions/') && method === 'GET') {
      const id = decodeURIComponent(url.pathname.split('/').pop() ?? '');
      const session = this.sessions.find((s) => s.id === id);
      return session ? json(session) : json({ error: {} }, 404);
    }
    if (url.pathname === '/v1/checkout/sessions' && method === 'POST') {
      this.sessionForms.push(form);
      const key = headers['Idempotency-Key'] ?? '';
      this.sessionIdempotencyKeys.push(key);
      if (this.failNextSessionCreate) {
        const status = this.failNextSessionCreate;
        this.failNextSessionCreate = null;
        return json({ error: { type: 'api_error' } }, status);
      }
      if (key && this.idempotentSessions.has(key)) {
        return json(this.idempotentSessions.get(key));
      }
      const id = `cs_${++this.seq}`;
      const session: FakeSession = {
        id,
        url: `https://checkout.stripe.test/${id}`,
        status: 'open',
        mode: form.get('mode') ?? '',
        customer: form.get('customer') ?? '',
        client_reference_id: form.get('client_reference_id') ?? '',
        metadata: {
          user_id: form.get('metadata[user_id]') ?? '',
          billing_interval: form.get('metadata[billing_interval]') ?? '',
          reservation_id: form.get('metadata[reservation_id]') ?? '',
        },
        expires_at: Number(form.get('expires_at')),
      };
      this.sessions.push(session);
      if (key) this.idempotentSessions.set(key, session);
      return json(session);
    }
    return json({ error: { message: `unhandled ${method} ${url.pathname}` } }, 404);
  }) as unknown as typeof fetch;
}

function deps(
  store: ClaimStore,
  stripe: FakeStripe,
  interval: BillingInterval,
  overrides: Partial<CheckoutDeps> = {},
): CheckoutDeps {
  return {
    userId,
    email: 'eddie@example.com',
    interval,
    appUrl: 'https://tobydigsdeals.com',
    stripeKey: 'sk_test_fake',
    lookupKey: interval === 'year' ? 'toby_plus_annual' : 'toby_plus_monthly',
    expectedAmountCents: interval === 'year' ? 5999 : 799,
    knownCustomerId: null,
    claim: async () => store.claim(userId, interval),
    release: async (reservationId) => store.release(userId, reservationId),
    recordCustomer: async (reservationId, customerId) => {
      store.patch(userId, reservationId, { stripeCustomerId: customerId });
    },
    recordSession: async (reservationId, sessionId, customerId) => {
      store.patch(userId, reservationId, {
        status: 'session_created', stripeSessionId: sessionId, stripeCustomerId: customerId,
      });
    },
    extendLease: async (reservationId, expiresAtMs) =>
      store.patch(userId, reservationId, { expiresAtMs }),
    fetchImpl: stripe.fetch,
    nowMs: () => now,
    ...overrides,
  };
}

async function main(): Promise<void> {
  // ------------------------------------------ concurrent month + year
  {
    now = 1_800_000_000_000;
    const store = new ClaimStore(); const stripe = new FakeStripe();
    const [month, year] = await Promise.all([
      createTobyCheckout(deps(store, stripe, 'month')),
      createTobyCheckout(deps(store, stripe, 'year')),
    ]);
    const statuses = [month.status, year.status].sort();
    check('concurrent month+year: exactly one wins', statuses[0] === 200 && statuses[1] === 409,
      JSON.stringify(statuses));
    check('concurrent month+year: exactly one session created', stripe.sessions.length === 1);
    check('concurrent month+year: exactly one customer created', stripe.customerCreations === 1);
    const form = stripe.sessionForms[0];
    check('session uses explicit customer, never customer_email',
      Boolean(form.get('customer')) && !form.has('customer_email'));
    check('session expires_at aligned to lease expiry',
      Number(form.get('expires_at')) === Math.floor((now + CHECKOUT_LEASE_SECONDS * 1000) / 1000));
    check('promotion codes stay off', form.get('allow_promotion_codes') === 'false');
    check('idempotency key derived from reservation',
      stripe.sessionIdempotencyKeys[0] ===
        reservationIdempotencyKey(form.get('metadata[reservation_id]') ?? ''));

    // Same-interval retry returns the open session; other interval blocked.
    const winnerInterval = stripe.sessions[0].metadata.billing_interval as BillingInterval;
    const loserInterval: BillingInterval = winnerInterval === 'month' ? 'year' : 'month';
    const retry = await createTobyCheckout(deps(store, stripe, winnerInterval));
    check('same-interval retry returns the open session URL',
      retry.status === 200 && retry.body.url === stripe.sessions[0].url);
    const other = await createTobyCheckout(deps(store, stripe, loserInterval));
    check('different-interval attempt while session open is 409', other.status === 409);
    check('retries created no extra session', stripe.sessions.length === 1);

    // Lease + session expire together; then the other interval may proceed
    // and reuses the same explicit customer.
    now += (CHECKOUT_LEASE_SECONDS + 60) * 1000;
    stripe.sessions[0].status = 'expired';
    const after = await createTobyCheckout(deps(store, stripe, loserInterval));
    check('after lease/session expiry the other interval succeeds', after.status === 200,
      JSON.stringify(after));
    check('expired takeover created exactly one new session', stripe.sessions.length === 2);
    check('customer reused after expiry, not re-minted', stripe.customerCreations === 1);
    check('new reservation means new idempotency key',
      stripe.sessionIdempotencyKeys[0] !== stripe.sessionIdempotencyKeys[1]);
  }

  // ------------------------------------------ concurrent month + month
  {
    now = 1_800_000_000_000;
    const store = new ClaimStore(); const stripe = new FakeStripe();
    const results = await Promise.all([
      createTobyCheckout(deps(store, stripe, 'month')),
      createTobyCheckout(deps(store, stripe, 'month')),
    ]);
    check('concurrent month+month: one session only', stripe.sessions.length === 1);
    const urls = results.filter((r) => r.status === 200).map((r) => r.body.url);
    check('concurrent month+month: any success URL is the one session',
      urls.length >= 1 && urls.every((u) => u === stripe.sessions[0].url));
    check('concurrent month+month: loser is 409 or same URL',
      results.every((r) => r.status === 200 || r.status === 409));
  }

  // ------------------------------------------ pre-existing open session
  {
    now = 1_800_000_000_000;
    const store = new ClaimStore(); const stripe = new FakeStripe();
    stripe.customers.push({ id: 'cus_known', email: 'eddie@example.com', metadata: { user_id: userId } });
    // Legacy abandoned annual session, open far beyond a lease.
    stripe.sessions.push({
      id: 'cs_legacy', url: 'https://checkout.stripe.test/cs_legacy', status: 'open',
      mode: 'subscription', customer: 'cus_known', client_reference_id: userId,
      metadata: { user_id: userId, billing_interval: 'year', reservation_id: '' },
      expires_at: Math.floor(now / 1000) + 20 * 3600,
    });
    const blocked = await createTobyCheckout(
      deps(store, stripe, 'month', { knownCustomerId: 'cus_known' }));
    check('open annual session blocks new monthly checkout', blocked.status === 409);
    check('blocked attempt created no session', stripe.sessions.length === 1);
    check('blocked attempt released its lease', store.rows.size === 0);
    const blockedSame = await createTobyCheckout(
      deps(store, stripe, 'year', { knownCustomerId: 'cus_known' }));
    check('open session outliving lease is not adopted', blockedSame.status === 409);

    // Same-interval open session expiring inside the lease is adopted.
    stripe.sessions[0].expires_at = Math.floor(now / 1000) + 10 * 60;
    const adopted = await createTobyCheckout(
      deps(store, stripe, 'year', { knownCustomerId: 'cus_known' }));
    check('same-interval open session inside lease is adopted',
      adopted.status === 200 && adopted.body.url === stripe.sessions[0].url);
    check('adoption created no new session', stripe.sessions.length === 1);
  }

  // ------------------------------------------ blocking subscription
  {
    now = 1_800_000_000_000;
    const store = new ClaimStore(); const stripe = new FakeStripe();
    stripe.customers.push({ id: 'cus_known', email: 'eddie@example.com', metadata: { user_id: userId } });
    stripe.subscriptions.push({
      id: 'sub_1', customer: 'cus_known', status: 'active',
      current_period_end: Math.floor(now / 1000) + 86400, metadata: { user_id: userId },
    });
    const result = await createTobyCheckout(
      deps(store, stripe, 'year', { knownCustomerId: 'cus_known' }));
    check('blocking Stripe subscription is 409', result.status === 409);
    check('blocking subscription created no session', stripe.sessions.length === 0);
    check('blocking subscription released the lease', store.rows.size === 0);
  }

  // ------------------------------------------ ambiguous failure keeps lease
  {
    now = 1_800_000_000_000;
    const store = new ClaimStore(); const stripe = new FakeStripe();
    stripe.failNextSessionCreate = 500;
    const failed = await createTobyCheckout(deps(store, stripe, 'month'));
    check('ambiguous 500 session create is 502', failed.status === 502);
    check('ambiguous failure keeps the lease', store.rows.size === 1);
    const other = await createTobyCheckout(deps(store, stripe, 'year'));
    check('kept lease blocks the other interval', other.status === 409);
    now += (CHECKOUT_LEASE_SECONDS + 60) * 1000;
    const retry = await createTobyCheckout(deps(store, stripe, 'year'));
    check('after lease expiry checkout succeeds again', retry.status === 200,
      JSON.stringify(retry));
  }

  // ------------------------------------------ idempotency key shape
  check('reservation key is interval-independent by construction',
    reservationIdempotencyKey('res-1') === 'toby-checkout-res-1' &&
    reservationIdempotencyKey('res-1') !== reservationIdempotencyKey('res-2'));

  console.log(`\nCheckout reservation checks: ${passed} passed, ${failures.length} failed`);
  for (const f of failures) console.error(`FAIL: ${f}`);
  if (failures.length) process.exit(1);
}

await main();
