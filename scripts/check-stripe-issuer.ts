/**
 * Local verification for the paid-unlock path.
 *
 * Exercises the REAL code that the deployed functions run:
 *   - _shared/stripe.ts          signature verification + key generation
 *   - _shared/webhook-handler.ts paid checkout -> license_keys insert
 *
 * No network, no database, no Stripe account: the PostgREST call is stubbed, so
 * this proves the wiring without minting a real key or writing to the real table.
 *
 * Run: npx tsx scripts/check-stripe-issuer.ts
 */

import { createHmac } from 'node:crypto';
import {
  generateLicenseKey,
  hmacSha256Hex,
  isPaidSession,
  verifyStripeSignature,
} from '../supabase/functions/_shared/stripe.ts';
import { handleStripeWebhook } from '../supabase/functions/_shared/webhook-handler.ts';

let passed = 0;
const failures: string[] = [];

function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    passed += 1;
    return;
  }
  failures.push(detail ? `${name} — ${detail}` : name);
}

function section(title: string): void {
  console.log(`\n${title}`);
}

const SECRET = 'whsec_test_0123456789abcdef';
const KEY_PATTERN = /^TOBY-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;

/** Builds a header exactly the way Stripe does. */
function sign(payload: string, timestamp: number, secret = SECRET): string {
  const mac = createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
  return `t=${timestamp},v1=${mac}`;
}

function sessionEvent(
  overrides: Record<string, unknown> = {},
  type = 'checkout.session.completed',
  livemode = true,
): string {
  return JSON.stringify({
    id: 'evt_test_1',
    type,
    livemode,
    data: {
      object: {
        id: 'cs_test_a1B2c3D4e5F6g7H8',
        object: 'checkout.session',
        payment_status: 'paid',
        amount_total: 1999,
        customer_details: { email: 'buyer@example.com' },
        ...overrides,
      },
    },
  });
}

interface Captured {
  url: string;
  method: string;
  body: Array<Record<string, unknown>>;
}

/**
 * Stub PostgREST by operation, not by raw request order.
 *
 * The real webhook now performs several GETs (event replay/watermark and
 * subscription/hold lookups) before its writes. Treating those reads as the
 * first scripted write response made the old tests feed 201/409/500 bodies
 * to GET requests, causing false database-read failures. Reads return valid
 * empty JSON arrays; bookkeeping/subscription writes succeed; scripted
 * responses are reserved for the license_keys insert being tested.
 */
function stubFetch(responses: Array<{ status: number; text?: string }>) {
  const calls: Captured[] = [];
  let index = 0;

  const impl = (async (url: string, init: RequestInit = {}) => {
    const requestUrl = String(url);
    const method = init.method ?? "GET";
    calls.push({
      url: requestUrl,
      method,
      body: init.body ? JSON.parse(String(init.body)) as Array<Record<string, unknown>> : [],
    });

    if (method === "GET") {
      return new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // These writes are side effects of the current webhook architecture,
    // not the license-key insert whose collision/failure is under test.
    if (requestUrl.includes("/stripe_webhook_events") ||
        requestUrl.includes("/subscriptions?on_conflict=") ||
        requestUrl.includes("/stripe_billing_holds")) {
      return new Response("", { status: 201 });
    }

    const scripted = responses[Math.min(index, responses.length - 1)] ?? { status: 201 };
    index += 1;
    return new Response(scripted.text ?? "", { status: scripted.status });
  }) as unknown as typeof fetch;

  return { impl, calls };
}

async function main(): Promise<void> {
  // ---------------------------------------------------------------- key shape
  section('License key generation');
  const samples = Array.from({ length: 5000 }, () => generateLicenseKey());
  check('every key matches TOBY-XXXX-XXXX-XXXX', samples.every((k) => KEY_PATTERN.test(k)), samples.find((k) => !KEY_PATTERN.test(k)) ?? '');
  check('no ambiguous characters (I, O, 0, 1)', samples.every((k) => !/[IO01]/.test(k.slice(5))));
  check('all 5000 keys are unique', new Set(samples).size === samples.length, `${new Set(samples).size} unique`);
  check('key length is 19 characters', samples.every((k) => k.length === 19));

  // --------------------------------------------------------------------- hmac
  section('HMAC implementation');
  let hmacMismatch = '';
  for (const [secret, payload] of [
    [SECRET, 't=1.payload'],
    ['whsec_x', ''],
    ['another_secret', 'unicode ✅ payload'],
  ] as const) {
    const ours = await hmacSha256Hex(secret, payload);
    const reference = createHmac('sha256', secret).update(payload).digest('hex');
    if (ours !== reference && !hmacMismatch) hmacMismatch = `${ours} != ${reference}`;
  }
  check('hmacSha256Hex matches node:crypto', hmacMismatch === '', hmacMismatch);

  // ---------------------------------------------------------------- signatures
  section('Signature verification');
  const body = sessionEvent();
  const now = 1_800_000_000_000; // fixed clock
  const nowSec = Math.floor(now / 1000);

  const good = await verifyStripeSignature(body, sign(body, nowSec), SECRET, 300, now);
  check('valid signature is accepted', good.ok === true, good.reason);

  const tampered = body.replace('1999', '1');
  const bad = await verifyStripeSignature(tampered, sign(body, nowSec), SECRET, 300, now);
  check('tampered body is rejected', bad.ok === false, 'accepted a modified payload');
  check('tampered body reports no_matching_v1_signature', bad.reason === 'no_matching_v1_signature', String(bad.reason));

  const wrongSecret = await verifyStripeSignature(body, sign(body, nowSec, 'whsec_other'), SECRET, 300, now);
  check('wrong signing secret is rejected', wrongSecret.ok === false);

  const stale = await verifyStripeSignature(body, sign(body, nowSec - 900), SECRET, 300, now);
  check('stale timestamp is rejected (replay guard)', stale.reason === 'timestamp_outside_tolerance', String(stale.reason));

  const future = await verifyStripeSignature(body, sign(body, nowSec + 900), SECRET, 300, now);
  check('future timestamp is rejected', future.reason === 'timestamp_outside_tolerance', String(future.reason));

  // Stripe can send several v1 entries during secret rotation; any match wins.
  const multi = `t=${nowSec},v1=${'0'.repeat(64)},${sign(body, nowSec)}`;
  const multiResult = await verifyStripeSignature(body, multi, SECRET, 300, now);
  check('multiple v1 entries: any match is accepted', multiResult.ok === true, multiResult.reason);

  const junk = await verifyStripeSignature(body, 'not-a-signature', SECRET, 300, now);
  check('malformed header is rejected', junk.reason === 'malformed_signature_header', String(junk.reason));

  const noSecret = await verifyStripeSignature(body, sign(body, nowSec), '', 300, now);
  check('missing webhook secret fails closed', noSecret.reason === 'missing_webhook_secret', String(noSecret.reason));

  // ------------------------------------------------------------- paid session
  section('Payment status classification');
  check('paid is payable', isPaidSession('paid'));
  check('no_payment_required is payable', isPaidSession('no_payment_required'));
  check('unpaid is not payable', isPaidSession('unpaid') === false);
  check('undefined is not payable', isPaidSession(undefined) === false);

  // ------------------------------------------- subscription lifecycle events
  section('Subscription lifecycle updates Toby Plus entitlement');
  {
    const userId = '00000000-0000-4000-8000-000000000001';
    const periodEnd = nowSec + 30 * 24 * 60 * 60;
    const subscriptionBody = JSON.stringify({
      id: 'evt_subscription_created',
      type: 'customer.subscription.created',
      livemode: true,
      data: {
        object: {
          id: 'sub_test_monthly_123',
          customer: 'cus_test_123',
          status: 'active',
          current_period_end: periodEnd,
          cancel_at_period_end: false,
          metadata: { user_id: userId },
          items: { data: [{ quantity: 1, price: { id: 'price_test_monthly', active: true, type: 'recurring', currency: 'usd', unit_amount: 799, lookup_key: 'toby_plus_monthly', metadata: { toby_plus: '1' }, recurring: { interval: 'month', interval_count: 1 } } }] },
        },
      },
    });
    const { impl, calls } = stubFetch([{ status: 201 }]);
    const result = await handleStripeWebhook(subscriptionBody, sign(subscriptionBody, nowSec), {
      supabaseUrl: 'https://stub.supabase.co',
      serviceRoleKey: 'service-role-key',
      webhookSecret: SECRET,
      fetchImpl: impl,
      nowMs: now,
    });

    check('subscription-created event returns 200', result.status === 200, JSON.stringify(result.body));
    const writes = calls.filter((c) => c.url.includes('on_conflict=user_id'));
    check('subscription-created event writes one row', writes.length === 1, `writes: ${writes.length}`);
    check('subscription upsert conflicts on user_id', writes[0]?.url === 'https://stub.supabase.co/rest/v1/subscriptions?on_conflict=user_id', writes[0]?.url);

    const row = writes[0]?.body[0] ?? {};
    check('subscription row belongs to the signed-up user', row.user_id === userId, String(row.user_id));
    check('subscription row activates Toby Plus', row.plan === 'plus' && row.status === 'active', `${row.plan}/${row.status}`);
    check('subscription row stores Stripe subscription id', row.stripe_subscription_id === 'sub_test_monthly_123', String(row.stripe_subscription_id));
    check('subscription row stores the recurring price', row.price_id === 'price_test_monthly' && row.billing_interval === 'month');
    check('subscription row preserves the paid-through date', row.current_period_end === new Date(periodEnd * 1000).toISOString(), String(row.current_period_end));

    const canceledBody = JSON.stringify({
      id: 'evt_subscription_deleted',
      type: 'customer.subscription.deleted',
      livemode: true,
      data: {
        object: {
          id: 'sub_test_monthly_123',
          customer: 'cus_test_123',
          status: 'canceled',
          current_period_end: periodEnd,
          cancel_at_period_end: true,
          metadata: { user_id: userId },
          items: { data: [{ quantity: 1, price: { id: 'price_test_monthly', active: true, type: 'recurring', currency: 'usd', unit_amount: 799, lookup_key: 'toby_plus_monthly', metadata: { toby_plus: '1' }, recurring: { interval: 'month', interval_count: 1 } } }] },
        },
      },
    });
    const canceled = await handleStripeWebhook(canceledBody, sign(canceledBody, nowSec), {
      supabaseUrl: 'https://stub.supabase.co',
      serviceRoleKey: 'service-role-key',
      webhookSecret: SECRET,
      fetchImpl: (async (url: string, init: RequestInit = {}) => {
        if ((init.method ?? "GET") === "GET") {
          return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response("", { status: 201 });
      }) as typeof fetch,
      nowMs: now,
    });
    check('subscription-deleted event is acknowledged', canceled.status === 200, JSON.stringify(canceled.body));
    check('canceled subscription keeps its paid-through date', canceled.body.current_period_end === new Date(periodEnd * 1000).toISOString());
    check('canceled subscription status is recorded', canceled.body.status === 'canceled');
  }

  // -------------------------------- Stripe's newer item-level billing date
  {
    const userId = '00000000-0000-4000-8000-000000000002';
    const periodEnd = nowSec + 45 * 24 * 60 * 60;
    const itemLevelBody = JSON.stringify({
      id: 'evt_subscription_item_period_end',
      type: 'customer.subscription.updated',
      livemode: true,
      data: {
        object: {
          id: 'sub_test_item_period_end',
          customer: 'cus_test_item_period_end',
          status: 'active',
          cancel_at_period_end: false,
          metadata: { user_id: userId },
          items: { data: [{
            current_period_end: periodEnd,
            quantity: 1,
            price: { id: 'price_test_annual', active: true, type: 'recurring', currency: 'usd', unit_amount: 5999, lookup_key: 'toby_plus_annual', metadata: { toby_plus: '1' }, recurring: { interval: 'year', interval_count: 1 } },
          }] },
        },
      },
    });
    const { impl, calls } = stubFetch([{ status: 201 }]);
    const result = await handleStripeWebhook(itemLevelBody, sign(itemLevelBody, nowSec), {
      supabaseUrl: 'https://stub.supabase.co',
      serviceRoleKey: 'service-role-key',
      webhookSecret: SECRET,
      fetchImpl: impl,
      nowMs: now,
    });
    const row = calls.filter((c) => c.url.includes('on_conflict=user_id'))[0]?.body[0] ?? {};
    check('new Stripe item-level period end is accepted', result.status === 200, JSON.stringify(result.body));
    check('new Stripe item-level period end is saved', row.current_period_end === new Date(periodEnd * 1000).toISOString(), String(row.current_period_end));
    check('new Stripe item-level annual price is preserved', row.billing_interval === 'year', String(row.billing_interval));
  }

  // -------------------------------------------- production/test-mode isolation
  section('Production webhook ignores signed test-mode events');
  {
    const testBody = sessionEvent({}, 'checkout.session.completed', false);
    const { impl, calls } = stubFetch([{ status: 201 }]);
    const result = await handleStripeWebhook(testBody, sign(testBody, nowSec), {
      supabaseUrl: 'https://stub.supabase.co',
      serviceRoleKey: 'service-role-key',
      webhookSecret: SECRET,
      fetchImpl: impl,
      nowMs: now,
    });
    check('test-mode event is acknowledged and ignored', result.status === 200 && result.body.ignored === 'test_mode_event', JSON.stringify(result.body));
    check('test-mode event writes no production rows', calls.length === 0, `unexpected calls: ${calls.length}`);
  }

  // -------------------------------------------------- happy path: paid -> key
  section('Paid checkout issues a key');
  {
    const { impl, calls } = stubFetch([{ status: 201 }]);
    const result = await handleStripeWebhook(sessionEvent(), sign(sessionEvent(), nowSec), {
      supabaseUrl: 'https://stub.supabase.co',
      serviceRoleKey: 'service-role-key',
      webhookSecret: SECRET,
      fetchImpl: impl,
      nowMs: now,
    });

    check('returns 200', result.status === 200, JSON.stringify(result.body));
    check('reports issued: true', result.body.issued === true, JSON.stringify(result.body));
    check('exactly one insert was attempted', calls.filter((call) => call.url.includes('/license_keys')).length === 1, `license inserts: ${calls.filter((call) => call.url.includes('/license_keys')).length}`);
    const licenseWrites = calls.filter((call) => call.url.includes('/license_keys'));
    check('inserts into /rest/v1/license_keys', licenseWrites[0]?.url === 'https://stub.supabase.co/rest/v1/license_keys', licenseWrites[0]?.url);

    const row = licenseWrites[0]?.body[0] ?? {};
    check('row has a well-formed license_key', KEY_PATTERN.test(String(row.license_key)), String(row.license_key));
    check('row records the checkout session id', row.stripe_session_id === 'cs_test_a1B2c3D4e5F6g7H8', String(row.stripe_session_id));
    check('row is active', row.active === true);
    check('row carries the buyer email', row.email === 'buyer@example.com', String(row.email));
    check('row label references the buyer', String(row.label).includes('buyer@example.com'), String(row.label));
    check('row allows a few device activations', row.max_redemptions === 25, String(row.max_redemptions));
  }

  // ------------------------------------------------------ idempotency: replay
  section('Replayed webhook does not duplicate the key');
  {
    const { impl, calls } = stubFetch([
      { status: 409, text: 'duplicate key value violates unique constraint "license_keys_stripe_session_id_key"' },
    ]);
    const result = await handleStripeWebhook(sessionEvent(), sign(sessionEvent(), nowSec), {
      supabaseUrl: 'https://stub.supabase.co',
      serviceRoleKey: 'k',
      webhookSecret: SECRET,
      fetchImpl: impl,
      nowMs: now,
    });

    check('replay returns 200 (Stripe stops retrying)', result.status === 200, JSON.stringify(result.body));
    check('replay reports already_issued: true', result.body.already_issued === true, JSON.stringify(result.body));
    check('replay reports issued: false', result.body.issued === false, JSON.stringify(result.body));
    check('replay made one attempt only', calls.filter((call) => call.url.includes('/license_keys')).length === 1, `license inserts: ${calls.filter((call) => call.url.includes('/license_keys')).length}`);
  }

  // ------------------------------------------------------- key collision retry
  section('Key collision retries with a fresh key');
  {
    const { impl, calls } = stubFetch([
      { status: 409, text: 'duplicate key value violates unique constraint "license_keys_pkey"' },
      { status: 201 },
    ]);
    let n = 0;
    const result = await handleStripeWebhook(sessionEvent(), sign(sessionEvent(), nowSec), {
      supabaseUrl: 'https://stub.supabase.co',
      serviceRoleKey: 'k',
      webhookSecret: SECRET,
      fetchImpl: impl,
      nowMs: now,
      generateKey: () => `TOBY-TEST-${String(++n).padStart(4, '0')}`,
    });

    check('collision then success returns 200', result.status === 200, JSON.stringify(result.body));
    const licenseWrites = calls.filter((call) => call.url.includes('/license_keys'));
    check('collision retried exactly once', licenseWrites.length === 2, `license inserts: ${licenseWrites.length}`);
    check('second attempt used a different key', licenseWrites[1]?.body[0]?.license_key !== licenseWrites[0]?.body[0]?.license_key);
  }

  // ----------------------------------------------------------- unpaid + other
  section('Unpaid and unrelated events issue nothing');
  {
    const unpaidBody = sessionEvent({ payment_status: 'unpaid' });
    const { impl, calls } = stubFetch([{ status: 201 }]);
    const result = await handleStripeWebhook(unpaidBody, sign(unpaidBody, nowSec), {
      supabaseUrl: 'https://stub.supabase.co',
      serviceRoleKey: 'k',
      webhookSecret: SECRET,
      fetchImpl: impl,
      nowMs: now,
    });
    check('unpaid session returns 200', result.status === 200, JSON.stringify(result.body));
    check('unpaid session inserts nothing', calls.filter((call) => call.url.includes('/license_keys')).length === 0, `license inserts: ${calls.filter((call) => call.url.includes('/license_keys')).length}`);
  }
  {
    const otherBody = sessionEvent({}, 'payment_intent.created');
    const { impl, calls } = stubFetch([{ status: 201 }]);
    const result = await handleStripeWebhook(otherBody, sign(otherBody, nowSec), {
      supabaseUrl: 'https://stub.supabase.co',
      serviceRoleKey: 'k',
      webhookSecret: SECRET,
      fetchImpl: impl,
      nowMs: now,
    });
    check('unrelated event returns 200', result.status === 200, JSON.stringify(result.body));
    check('unrelated event inserts no license key', calls.filter((call) => call.url.includes('/license_keys')).length === 0);
  }

  // -------------------------------------------------------- forged + failures
  section('Forged requests and infrastructure failures');
  {
    const { impl, calls } = stubFetch([{ status: 201 }]);
    const result = await handleStripeWebhook(sessionEvent(), 't=1,v1=deadbeef', {
      supabaseUrl: 'https://stub.supabase.co',
      serviceRoleKey: 'k',
      webhookSecret: SECRET,
      fetchImpl: impl,
      nowMs: now,
    });
    check('forged signature returns 400', result.status === 400, JSON.stringify(result.body));
    check('forged signature inserts nothing', calls.length === 0, `attempts: ${calls.length}`);
  }
  {
    const { impl } = stubFetch([{ status: 500, text: 'relation "license_keys" does not exist' }]);
    const result = await handleStripeWebhook(sessionEvent(), sign(sessionEvent(), nowSec), {
      supabaseUrl: 'https://stub.supabase.co',
      serviceRoleKey: 'k',
      webhookSecret: SECRET,
      fetchImpl: impl,
      nowMs: now,
    });
    check('database failure returns 500 so Stripe retries', result.status === 500, JSON.stringify(result.body));
  }
  {
    const result = await handleStripeWebhook(sessionEvent(), sign(sessionEvent(), nowSec), {
      supabaseUrl: '',
      serviceRoleKey: '',
      webhookSecret: SECRET,
      nowMs: now,
    });
    check('unconfigured function fails closed', result.status === 500, JSON.stringify(result.body));
  }

  // -------------------------------------------------------------------- report
  console.log(`\n${'='.repeat(52)}`);
  if (failures.length === 0) {
    console.log(`PASS — ${passed} checks, 0 failures`);
    return;
  }
  console.log(`FAIL — ${passed} passed, ${failures.length} failed`);
  for (const failure of failures) console.log(`  ✗ ${failure}`);
  process.exitCode = 1;
}

void main();
