/**
 * Core Stripe webhook logic, deliberately free of `Deno.serve`.
 *
 * `index.ts` is a thin wrapper around `handleStripeWebhook`, which keeps the
 * decision logic pure and lets a local Node script exercise the real code path
 * (valid signature -> subscription row / license row) with a stubbed fetch
 * instead of a live database.
 *
 * Two payment shapes are supported:
 *
 *   1. Subscriptions (Toby Plus monthly / annual). `checkout.session.completed`
 *      creates the row, then `customer.subscription.*` events keep plan, status
 *      and `current_period_end` in sync. Cancelling does NOT cut access off
 *      immediately: the row keeps `current_period_end`, and the database
 *      `effective_plan()` function keeps returning 'plus' until that moment.
 *
 *   2. One-time payments (the legacy unlock). Still issues a license key so any
 *      buyer who already paid keeps working.
 */

import { generateLicenseKey, isPaidSession, verifyStripeSignature } from "./stripe.ts";
import {
  APPROVED_PLUS_AMOUNT_CENTS,
  entitlementPlan,
  isBlockingSubscription,
  isFullRefund,
  validatePlusItems,
} from "./billing.ts";

/** Events after which money has actually been captured. */
export const ISSUE_EVENTS: ReadonlySet<string> = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
]);

/** Subscription lifecycle events that keep the local row in sync. */
export const SUBSCRIPTION_EVENTS: ReadonlySet<string> = new Set([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
]);

const MAX_KEY_ATTEMPTS = 5;
const MAX_REDEMPTIONS = 25;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface WebhookDeps {
  supabaseUrl: string;
  serviceRoleKey: string;
  webhookSecret: string;
  /**
   * Optional Stripe secret key. When set, subscription state is re-read from
   * Stripe instead of trusting the event payload, so out-of-order or replayed
   * events converge on Stripe's current state. Never logged.
   */
  stripeSecretKey?: string;
  /** Optional expected Stripe product id for Toby Plus prices. */
  expectedProductId?: string | null;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Injectable clock for replay-window tests. */
  nowMs?: number;
  /** Injectable key generator for collision tests. */
  generateKey?: () => string;
}

export interface WebhookResult {
  status: number;
  body: Record<string, unknown>;
}

interface SubscriptionRow {
  user_id: string;
  plan: "plus" | "free";
  status: string;
  price_id: string | null;
  billing_interval: "month" | "year" | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
}

function failure(message: string, status: number): WebhookResult {
  return { status, body: { error: message } };
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asUuid(value: unknown): string | null {
  const raw = str(value);
  return raw && UUID_RE.test(raw) ? raw : null;
}

/** Stripe sends unix seconds; Postgres wants an ISO timestamp. */
function toIso(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return new Date(value * 1000).toISOString();
  }
  if (typeof value === "string" && value.length > 0) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return null;
}

function intervalOf(value: unknown): "month" | "year" | null {
  return value === "month" || value === "year" ? value : null;
}

interface StripeSubscriptionLike {
  id?: unknown;
  customer?: unknown;
  status?: unknown;
  current_period_end?: unknown;
  cancel_at_period_end?: unknown;
  metadata?: { user_id?: unknown } | undefined;
  items?: { data?: Array<{
    current_period_end?: unknown;
    quantity?: unknown;
    price?: {
      id?: unknown;
      active?: unknown;
      type?: unknown;
      currency?: unknown;
      unit_amount?: unknown;
      lookup_key?: unknown;
      metadata?: Record<string, unknown> | null;
      product?: unknown;
      recurring?: { interval?: unknown; interval_count?: unknown } | null;
    } | null;
  }> };
}

function describeSubscription(object: StripeSubscriptionLike): SubscriptionRow | null {
  const subscriptionId = str(object.id);
  const status = str(object.status) ?? "inactive";
  if (!subscriptionId) return null;

  const item = object.items?.data?.[0];
  const price = item?.price;

  return {
    user_id: "", // resolved separately
    plan: "plus",
    status,
    price_id: str(price?.id),
    billing_interval: intervalOf(price?.recurring?.interval),
    stripe_customer_id: str(object.customer),
    stripe_subscription_id: subscriptionId,
    // Stripe's newer API versions put the billing period on each item;
    // retain the legacy subscription-level field as a compatibility fallback.
    current_period_end: toIso(item?.current_period_end ?? object.current_period_end),
    cancel_at_period_end: object.cancel_at_period_end === true,
  };
}

/** Finds the owning user for a Stripe subscription/customer pair. */
async function resolveUserId(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  hints: { userId?: string | null; subscriptionId?: string | null; customerId?: string | null },
): Promise<string | null> {
  if (hints.userId) return hints.userId;

  const filters: string[] = [];
  if (hints.subscriptionId) {
    filters.push(`stripe_subscription_id=eq.${encodeURIComponent(hints.subscriptionId)}`);
  }
  if (hints.customerId) {
    filters.push(`stripe_customer_id=eq.${encodeURIComponent(hints.customerId)}`);
  }
  if (filters.length === 0) return null;

  const response = await doFetch(
    `${deps.supabaseUrl}/rest/v1/subscriptions?select=user_id&or=(${filters.join(",")})&limit=1`,
    {
      headers: {
        apikey: deps.serviceRoleKey,
        Authorization: `Bearer ${deps.serviceRoleKey}`,
        Accept: "application/json",
      },
    },
  );

  if (!response.ok) return null;
  const rows = (await response.json().catch(() => [])) as Array<{ user_id?: unknown }>;
  return asUuid(rows?.[0]?.user_id);
}

async function upsertSubscription(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  row: SubscriptionRow,
): Promise<boolean> {
  const response = await doFetch(
    `${deps.supabaseUrl}/rest/v1/subscriptions?on_conflict=user_id`,
    {
      method: "POST",
      headers: {
        apikey: deps.serviceRoleKey,
        Authorization: `Bearer ${deps.serviceRoleKey}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify([{ ...row, updated_at: new Date().toISOString() }]),
    },
  );
  return response.ok;
}

interface ExistingRow {
  user_id: string;
  plan: string | null;
  status: string | null;
  price_id: string | null;
  billing_interval: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  current_period_end: string | null;
}

const ROW_SELECT =
  "user_id,plan,status,price_id,billing_interval,stripe_customer_id,stripe_subscription_id,current_period_end";

async function fetchExistingRow(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  filter: string,
): Promise<ExistingRow | null> {
  const response = await doFetch(
    `${deps.supabaseUrl}/rest/v1/subscriptions?select=${ROW_SELECT}&${filter}&limit=1`,
    {
      headers: {
        apikey: deps.serviceRoleKey,
        Authorization: `Bearer ${deps.serviceRoleKey}`,
        Accept: "application/json",
      },
    },
  );
  if (!response.ok) return null;
  const rows = (await response.json().catch(() => [])) as ExistingRow[];
  return Array.isArray(rows) && rows[0]?.user_id ? rows[0] : null;
}

/**
 * Re-read the subscription from Stripe so a delayed/replayed older event
 * cannot overwrite newer state. Falls back to the event payload when no key
 * is configured or Stripe is unreachable (the payload is still signed).
 */
async function freshSubscription(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  subscriptionId: string,
  fallback: StripeSubscriptionLike,
): Promise<StripeSubscriptionLike> {
  if (!deps.stripeSecretKey) return fallback;
  try {
    const response = await doFetch(
      `https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subscriptionId)}?expand[]=items.data.price.product`,
      { headers: { Authorization: `Bearer ${deps.stripeSecretKey}` } },
    );
    if (!response.ok) return fallback;
    const fresh = (await response.json().catch(() => null)) as StripeSubscriptionLike | null;
    return fresh && str(fresh.id) === subscriptionId ? fresh : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Subscription rows are written only from Stripe's subscription lifecycle
 * events. Checkout-session events can arrive out of order; writing an
 * incomplete "active" row here could overwrite a subscription.created row
 * (including its paid-through date) and accidentally grant access forever.
 */
async function handleSubscriptionCheckout(
  _doFetch: typeof fetch,
  _deps: WebhookDeps,
  session: Record<string, unknown>,
): Promise<WebhookResult> {
  const userId = asUuid(session.client_reference_id);
  const subscriptionId = str(session.subscription);
  if (!userId || !subscriptionId) {
    console.error("stripe-webhook: subscription checkout missing account linkage", {
      session: str(session.id),
      hasUserId: Boolean(userId),
      hasSubscriptionId: Boolean(subscriptionId),
    });
    return { status: 200, body: { received: true, ignored: "missing_subscription_linkage" } };
  }

  // Promo codes are disabled at checkout, so a Plus checkout must be for
  // exactly the approved amount. Anything else (e.g. a 100%-off promotion
  // created in the dashboard) is acknowledged and ignored, never granted.
  const amount = typeof session.amount_subtotal === "number"
    ? session.amount_subtotal
    : session.amount_total;
  const approvedAmounts = Object.values(APPROVED_PLUS_AMOUNT_CENTS);
  if (session.currency !== "usd" ||
      typeof amount !== "number" ||
      !approvedAmounts.includes(amount)) {
    console.error("stripe-webhook: subscription checkout amount not approved", {
      session: str(session.id),
      currency: session.currency ?? null,
      amount: typeof amount === "number" ? amount : null,
    });
    return { status: 200, body: { received: true, ignored: "unapproved_checkout_amount" } };
  }

  // The customer.subscription.created/updated event is authoritative for
  // status, price and current_period_end. Acknowledge checkout without writing
  // a partial row; Stripe will deliver the lifecycle event separately.
  return { status: 200, body: { received: true, awaiting: "subscription_lifecycle_event", subscription: subscriptionId, user_id: userId } };
}

/** Handles customer.subscription.created / updated / deleted. */
async function handleSubscriptionEvent(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  eventType: string,
  payload: StripeSubscriptionLike,
): Promise<WebhookResult> {
  const payloadId = str(payload.id);
  if (!payloadId) return failure("Subscription object has no id", 400);

  // Converge on Stripe's current state when we can read it; this is the
  // ordering/replay guard (there is no event-id table, and none is added
  // without a reviewed migration). Writes are upserts keyed by user_id, so
  // replaying the same event writes the same row again.
  const object = await freshSubscription(doFetch, deps, payloadId, payload);
  const described = describeSubscription(object);
  if (!described) return failure("Subscription object has no id", 400);

  const metadataUser = asUuid(object.metadata?.user_id) ?? asUuid(payload.metadata?.user_id);
  const userId = await resolveUserId(doFetch, deps, {
    userId: metadataUser,
    subscriptionId: described.stripe_subscription_id,
    customerId: described.stripe_customer_id,
  });

  if (!userId) {
    console.error("stripe-webhook: no local user for subscription", {
      event: eventType,
      subscription: described.stripe_subscription_id,
      customer: described.stripe_customer_id,
    });
    return { status: 200, body: { received: true, ignored: "unmatched_subscription" } };
  }

  const existing = await fetchExistingRow(
    doFetch,
    deps,
    `user_id=eq.${encodeURIComponent(userId)}`,
  );

  // Duplicate-subscription guard: a second subscription must not overwrite
  // the row of a first subscription that is still blocking/entitling. The
  // duplicate needs cancelling in Stripe, not a silent row swap.
  if (existing?.stripe_subscription_id &&
      existing.stripe_subscription_id !== described.stripe_subscription_id) {
    const existingEnd = existing.current_period_end
      ? Date.parse(existing.current_period_end)
      : null;
    if (isBlockingSubscription(existing.status, existingEnd)) {
      console.error("stripe-webhook: duplicate subscription ignored", {
        user_id: userId,
        existing_subscription: existing.stripe_subscription_id,
        duplicate_subscription: described.stripe_subscription_id,
      });
      return { status: 200, body: { received: true, ignored: "duplicate_subscription" } };
    }
  }

  const status = eventType === "customer.subscription.deleted" ? "canceled" : described.status;
  const periodEndMs = described.current_period_end
    ? Date.parse(described.current_period_end)
    : null;

  // Price/product/amount validation: Plus is granted only for exactly the
  // approved $7.99/mo or $59.99/yr Toby Plus price. An unapproved price on
  // the stored subscription downgrades it; on an unknown subscription it is
  // ignored entirely.
  const verdict = validatePlusItems(object.items?.data, {
    expectedProductId: deps.expectedProductId ?? null,
  });
  if (!verdict.ok) {
    console.error("stripe-webhook: subscription price not approved", {
      subscription: described.stripe_subscription_id,
      reason: verdict.reason,
    });
    if (existing?.stripe_subscription_id !== described.stripe_subscription_id) {
      return { status: 200, body: { received: true, ignored: "unapproved_price", reason: verdict.reason } };
    }
    const downgraded: SubscriptionRow = {
      ...described,
      user_id: userId,
      plan: "free",
      status,
      current_period_end: null,
    };
    if (!(await upsertSubscription(doFetch, deps, downgraded))) {
      return failure("Could not update the subscription", 500);
    }
    return { status: 200, body: { received: true, event: eventType, plan: "free", reason: verdict.reason } };
  }

  // On deletion Stripe still sends current_period_end; keep it so access
  // lasts until the end of the paid period. Non-entitling statuses
  // (incomplete/unpaid/paused/...) are stored as plan=free so a future
  // current_period_end alone cannot grant Plus in effective_plan().
  const row: SubscriptionRow = {
    ...described,
    user_id: userId,
    billing_interval: verdict.interval,
    plan: entitlementPlan(status, periodEndMs),
    status,
  };

  const written = await upsertSubscription(doFetch, deps, row);
  if (!written) return failure("Could not update the subscription", 500);

  return {
    status: 200,
    body: {
      received: true,
      event: eventType,
      plan: row.plan,
      status: row.status,
      current_period_end: row.current_period_end,
    },
  };
}

/**
 * Refunds and disputes. A full refund or an opened dispute ends Plus
 * immediately (plan=free, paid-through cleared); ids are kept so the portal
 * and checkout blocking still see the customer. A dispute closed as won
 * re-reads the subscription from Stripe when a key is configured; without
 * one it stays suspended for manual review rather than guessing.
 */
async function handleChargeEvent(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  eventType: string,
  object: Record<string, unknown>,
): Promise<WebhookResult> {
  const customerId = str(object.customer);
  if (!customerId) {
    return { status: 200, body: { received: true, ignored: "charge_without_customer" } };
  }
  const existing = await fetchExistingRow(
    doFetch,
    deps,
    `stripe_customer_id=eq.${encodeURIComponent(customerId)}`,
  );
  if (!existing) {
    return { status: 200, body: { received: true, ignored: "unmatched_charge" } };
  }

  if (eventType === "charge.dispute.closed") {
    if (object.status === "won" && existing.stripe_subscription_id && deps.stripeSecretKey) {
      return handleSubscriptionEvent(doFetch, deps, "customer.subscription.updated", {
        id: existing.stripe_subscription_id,
        metadata: { user_id: existing.user_id },
      });
    }
    if (object.status === "lost") {
      const row: SubscriptionRow = {
        user_id: existing.user_id,
        plan: "free",
        status: "dispute_lost",
        price_id: existing.price_id,
        billing_interval: intervalOf(existing.billing_interval),
        stripe_customer_id: existing.stripe_customer_id,
        stripe_subscription_id: existing.stripe_subscription_id,
        current_period_end: null,
        cancel_at_period_end: false,
      };
      if (!(await upsertSubscription(doFetch, deps, row))) {
        return failure("Could not update the subscription", 500);
      }
      return { status: 200, body: { received: true, event: eventType, plan: "free" } };
    }
    return { status: 200, body: { received: true, ignored: "dispute_closed_unresolved" } };
  }

  if (eventType === "charge.refunded" && !isFullRefund(object)) {
    return { status: 200, body: { received: true, ignored: "partial_refund" } };
  }

  const row: SubscriptionRow = {
    user_id: existing.user_id,
    plan: "free",
    status: eventType === "charge.refunded" ? "refunded" : "disputed",
    price_id: existing.price_id,
    billing_interval: intervalOf(existing.billing_interval),
    stripe_customer_id: existing.stripe_customer_id,
    stripe_subscription_id: existing.stripe_subscription_id,
    current_period_end: null,
    cancel_at_period_end: false,
  };
  if (!(await upsertSubscription(doFetch, deps, row))) {
    return failure("Could not update the subscription", 500);
  }
  return { status: 200, body: { received: true, event: eventType, plan: "free", status: row.status } };
}

export const CHARGE_EVENTS: ReadonlySet<string> = new Set([
  "charge.refunded",
  "charge.dispute.created",
  "charge.dispute.closed",
]);

export async function handleStripeWebhook(
  rawBody: string,
  signatureHeader: string,
  deps: WebhookDeps,
): Promise<WebhookResult> {
  const doFetch = deps.fetchImpl ?? fetch;

  if (!deps.supabaseUrl || !deps.serviceRoleKey) {
    return failure("Webhook is not configured", 500);
  }

  const verdict = await verifyStripeSignature(
    rawBody,
    signatureHeader,
    deps.webhookSecret,
    300,
    deps.nowMs ?? Date.now(),
  );

  if (!verdict.ok) {
    // 400, not 401/500: a request we can never verify must not be retried.
    return {
      status: 400,
      body: { error: "Invalid signature", reason: verdict.reason },
    };
  }

  let event: Record<string, unknown>;
  try {
    event = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return failure("Invalid JSON", 400);
  }

  // This endpoint is deployed in production. A validly signed Stripe TEST event
  // must never create or change a row in the production Supabase project.
  // Acknowledge it after signature verification so Stripe does not retry it.
  if (event.livemode !== true) {
    return { status: 200, body: { received: true, ignored: "test_mode_event" } };
  }

  const eventType = typeof event.type === "string" ? event.type : "";
  const data = event.data as { object?: Record<string, unknown> } | undefined;
  const object = data?.object ?? {};

  if (SUBSCRIPTION_EVENTS.has(eventType)) {
    return handleSubscriptionEvent(doFetch, deps, eventType, object as StripeSubscriptionLike);
  }

  if (CHARGE_EVENTS.has(eventType)) {
    return handleChargeEvent(doFetch, deps, eventType, object);
  }

  if (!ISSUE_EVENTS.has(eventType)) {
    // Acknowledge everything else so Stripe stops resending it.
    return { status: 200, body: { received: true, ignored: eventType } };
  }

  const session = object;

  if (session.mode === "subscription") {
    // Delayed payment methods land here unpaid; Stripe sends
    // async_payment_succeeded once the money arrives.
    if (!isPaidSession(session.payment_status)) {
      return {
        status: 200,
        body: {
          received: true,
          ignored: "unpaid",
          payment_status: session.payment_status ?? null,
        },
      };
    }
    return handleSubscriptionCheckout(doFetch, deps, session);
  }

  if (!isPaidSession(session.payment_status)) {
    // e.g. completed-but-unpaid for delayed payment methods; the
    // async_payment_succeeded event issues the key later.
    return {
      status: 200,
      body: { received: true, ignored: "unpaid", payment_status: session.payment_status ?? null },
    };
  }

  const sessionId = typeof session.id === "string" ? session.id : "";
  if (!sessionId) return failure("Checkout session has no id", 400);

  const customerDetails = session.customer_details as { email?: unknown } | undefined;
  const rawEmail = customerDetails?.email ?? session.customer_email;
  const email = typeof rawEmail === "string" && rawEmail.length <= 320 ? rawEmail : null;

  const nextKey = deps.generateKey ?? generateLicenseKey;

  for (let attempt = 0; attempt < MAX_KEY_ATTEMPTS; attempt++) {
    const licenseKey = nextKey();

    const response = await doFetch(`${deps.supabaseUrl}/rest/v1/license_keys`, {
      method: "POST",
      headers: {
        apikey: deps.serviceRoleKey,
        Authorization: `Bearer ${deps.serviceRoleKey}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify([
        {
          license_key: licenseKey,
          label: email ? `stripe:${email}` : "stripe",
          email,
          stripe_session_id: sessionId,
          active: true,
          max_redemptions: MAX_REDEMPTIONS,
        },
      ]),
    });

    if (response.ok) {
      return { status: 200, body: { received: true, issued: true, already_issued: false } };
    }

    const text = await response.text().catch(() => "");

    if (response.status === 409) {
      // Unique violation. Either the session id (this checkout already has a
      // key — Stripe is retrying, so treat as success) or the generated key
      // (astronomically rare — just draw another one).
      if (text.includes("stripe_session_id")) {
        return { status: 200, body: { received: true, issued: false, already_issued: true } };
      }
      continue;
    }

    // Real failure (permissions, missing column, network). 500 so Stripe
    // retries and the buyer still gets a key once the cause is fixed.
    return failure("Could not issue a license key", 500);
  }

  return failure("Could not allocate a unique license key", 500);
}
