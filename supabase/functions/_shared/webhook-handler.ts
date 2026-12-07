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
    price?: { id?: unknown; recurring?: { interval?: unknown } | null };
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
  object: StripeSubscriptionLike,
): Promise<WebhookResult> {
  const described = describeSubscription(object);
  if (!described) return failure("Subscription object has no id", 400);

  const metadataUser = asUuid(object.metadata?.user_id);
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

  // On deletion Stripe still sends current_period_end; keep it so access lasts
  // until the end of the paid period (the DB decides when plan reverts to free).
  const row: SubscriptionRow = {
    ...described,
    user_id: userId,
    plan: "plus",
    status: eventType === "customer.subscription.deleted" ? "canceled" : described.status,
  };

  const written = await upsertSubscription(doFetch, deps, row);
  if (!written) return failure("Could not update the subscription", 500);

  return {
    status: 200,
    body: {
      received: true,
      event: eventType,
      status: row.status,
      current_period_end: row.current_period_end,
    },
  };
}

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
