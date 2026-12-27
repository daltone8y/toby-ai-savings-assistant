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
 *
 * Reliability / refund rules (Stripe fixes 1+3+4):
 *   - A full refund or opened dispute writes a durable row in
 *     `stripe_billing_holds` keyed to that Stripe subscription. Later
 *     `customer.subscription.updated`/`deleted` events for the SAME
 *     subscription cannot restore Plus while the hold is active; a genuinely
 *     new subscription (different id, e.g. resubscribe) is not held.
 *   - A full refund also cancels the Stripe subscription so it cannot renew
 *     and re-grant Plus. A dispute closed as lost cancels too; a dispute
 *     closed as won releases the dispute hold and re-reads the subscription.
 *   - Real Stripe dispute objects carry `charge`/`payment_intent`, NOT
 *     `customer`. Disputes (and refunds) are resolved charge -> invoice ->
 *     subscription/customer (Basil+: charge -> payment_intent ->
 *     invoice_payments -> invoice, since charge.invoice was removed), with linkage checked against the stored row so
 *     a charge for an old subscription cannot downgrade a newer one.
 *   - Every processed event id is recorded in `stripe_webhook_events`
 *     AFTER successful processing: exact replays are deduped, and the
 *     per-subscription `event_created` watermark makes stale subscription
 *     events no-ops. A 500 is never recorded, so Stripe's retry reprocesses.
 *   - Stripe re-read failures and database READ failures are retryable 500s,
 *     never a silent fallback to a stale payload or a 200 "unmatched" that
 *     would permanently lose a grant/removal.
 *   - past_due keeps Plus only inside the paid period (card-retry grace);
 *     stored plan (billing.ts) and DB effective_plan() implement the same
 *     rule.
 *   - Test-mode events are ignored unless `allowTestModeEvents` is set
 *     (STRIPE_ALLOW_TEST_MODE_EVENTS=true, test project only, default off)
 *     AND the configured Stripe secret key is itself a test-mode key
 *     (sk_test_/rk_test_). Production holds a live key, so the flag alone
 *     can never let a test event write to production.
 *   - Duplicate-subscription safeguard: a second active/trialing
 *     approved-price subscription for a user who already has a different
 *     active/trialing subscription is auto-cancelled in Stripe and its paid
 *     charge refunded in full (reason=duplicate); the original subscription
 *     and its local row are kept untouched. A durable refund hold for the
 *     duplicate is written BEFORE any Stripe mutation, so a retry after a
 *     cancel/refund/DB failure completes the remaining steps idempotently
 *     (already-cancelled / already-refunded are detected from Stripe state,
 *     and the refund carries a deterministic idempotency key) instead of
 *     double-refunding or losing the refund. Any Stripe/DB failure is a
 *     retryable 500 with the event unrecorded. If the incoming subscription
 *     is OLDER than the stored one (out-of-order delivery), the stored newer
 *     subscription is the duplicate that is cancelled/refunded and the
 *     older original is kept.
 */

import { generateLicenseKey, isPaidSession, verifyStripeSignature } from "./stripe.ts";
import {
  APPROVED_PLUS_AMOUNT_CENTS,
  entitlementPlan,
  isBlockingSubscription,
  isFullRefund,
  validatePlusItems,
} from "./billing.ts";

/**
 * True only for Stripe test-mode secret/restricted keys. This is the
 * environment gate for test events: the isolated test project is
 * configured with a test key, production with a live key, so requiring
 * this prefix makes STRIPE_ALLOW_TEST_MODE_EVENTS inert in production
 * even if it is set there by mistake. Missing/unknown keys fail closed.
 */
export function isTestModeStripeKey(key: string | null | undefined): boolean {
  return typeof key === "string" && /^(?:sk|rk)_test_/.test(key.trim());
}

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

export const CHARGE_EVENTS: ReadonlySet<string> = new Set([
  "charge.refunded",
  "charge.dispute.created",
  "charge.dispute.closed",
]);

const MAX_KEY_ATTEMPTS = 5;
const MAX_REDEMPTIONS = 25;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface WebhookDeps {
  supabaseUrl: string;
  serviceRoleKey: string;
  webhookSecret: string;
  /**
   * Stripe secret key. Required in production: subscription/charge/invoice
   * state is re-read from Stripe instead of trusting the event payload, a
   * full refund cancels the Stripe subscription, and disputes are resolved
   * via their charge. A failed re-read is a retryable 500, never a silent
   * fallback. Never logged.
   */
  stripeSecretKey?: string;
  /** Optional expected Stripe product id for Toby Plus prices. */
  expectedProductId?: string | null;
  /**
   * Allow non-livemode (test) events to be processed. Default false so a
   * test event can never write to production. Set ONLY on the isolated test
   * project (STRIPE_ALLOW_TEST_MODE_EVENTS=true) for test-mode E2E. Even
   * when set, test events are processed only if `stripeSecretKey` is a
   * test-mode key (sk_test_/rk_test_): a production deployment holding a
   * live key keeps rejecting them if the flag is set by mistake.
   */
  allowTestModeEvents?: boolean;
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
  /** Internal linkage recorded in stripe_webhook_events; never sent out. */
  record?: {
    stripeSubscriptionId?: string | null;
    stripeCustomerId?: string | null;
    stripeObjectId?: string | null;
  };
}

interface EventContext {
  id: string | null;
  type: string;
  created: number | null;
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

/** A failure Stripe should retry: 500, and the event is NOT recorded. */
class RetryableError extends Error {}

function failure(message: string, status: number): WebhookResult {
  return { status, body: { error: message } };
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Stripe linkage fields are either an id string or an expanded object. */
function idOf(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  if (value && typeof value === "object") {
    return str((value as { id?: unknown }).id);
  }
  return null;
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

// ------------------------------------------------------------ DB access
// Every read/write failure throws RetryableError. Acking a transient DB or
// Stripe failure with 200 permanently loses the grant/removal it carried.

function dbHeaders(deps: WebhookDeps): Record<string, string> {
  return {
    apikey: deps.serviceRoleKey,
    Authorization: `Bearer ${deps.serviceRoleKey}`,
    Accept: "application/json",
  };
}

async function dbGet(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  path: string,
): Promise<Array<Record<string, unknown>>> {
  let response: Response;
  try {
    response = await doFetch(`${deps.supabaseUrl}/rest/v1/${path}`, {
      headers: dbHeaders(deps),
    });
  } catch {
    throw new RetryableError("database read failed");
  }
  if (!response.ok) throw new RetryableError(`database read failed (${response.status})`);
  const rows = await response.json().catch(() => null);
  if (!Array.isArray(rows)) throw new RetryableError("database read returned non-array");
  return rows as Array<Record<string, unknown>>;
}

async function dbWrite(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  path: string,
  method: "POST" | "PATCH",
  body: unknown,
): Promise<void> {
  let response: Response;
  try {
    response = await doFetch(`${deps.supabaseUrl}/rest/v1/${path}`, {
      method,
      headers: {
        ...dbHeaders(deps),
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new RetryableError("database write failed");
  }
  if (!response.ok) throw new RetryableError(`database write failed (${response.status})`);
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
  const rows = await dbGet(
    doFetch,
    deps,
    `subscriptions?select=${ROW_SELECT}&${filter}&limit=1`,
  );
  const row = rows[0] as unknown as ExistingRow | undefined;
  return row?.user_id ? row : null;
}

async function upsertSubscription(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  row: SubscriptionRow,
): Promise<void> {
  await dbWrite(doFetch, deps, "subscriptions?on_conflict=user_id", "POST", [
    { ...row, updated_at: new Date(deps.nowMs ?? Date.now()).toISOString() },
  ]);
}

// --------------------------------------------------------- billing holds

interface BillingHold {
  user_id: string;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  stripe_charge_id: string | null;
  stripe_dispute_id: string | null;
  reason: "refund" | "dispute";
  status: "active" | "released";
  event_id: string | null;
  event_created: number | null;
  amount_cents: number | null;
  currency: string | null;
}

async function fetchActiveHold(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  subscriptionId: string,
): Promise<BillingHold | null> {
  const rows = await dbGet(
    doFetch,
    deps,
    `stripe_billing_holds?select=*&stripe_subscription_id=eq.${
      encodeURIComponent(subscriptionId)
    }&status=eq.active&order=created_at.asc&limit=1`,
  );
  return (rows[0] as unknown as BillingHold | undefined) ?? null;
}

async function upsertHold(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  hold: BillingHold,
): Promise<void> {
  // on_conflict=event_id: a retried delivery re-upserts the same hold.
  await dbWrite(doFetch, deps, "stripe_billing_holds?on_conflict=event_id", "POST", [
    { ...hold, updated_at: new Date(deps.nowMs ?? Date.now()).toISOString() },
  ]);
}

async function releaseDisputeHolds(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  disputeId: string,
): Promise<void> {
  await dbWrite(
    doFetch,
    deps,
    `stripe_billing_holds?stripe_dispute_id=eq.${
      encodeURIComponent(disputeId)
    }&status=eq.active`,
    "PATCH",
    {
      status: "released",
      released_at: new Date(deps.nowMs ?? Date.now()).toISOString(),
      release_reason: "dispute_won",
      updated_at: new Date(deps.nowMs ?? Date.now()).toISOString(),
    },
  );
}

// ------------------------------------------------------------ Stripe API

async function stripeGet(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  path: string,
  stripeVersion?: string,
): Promise<Record<string, unknown>> {
  if (!deps.stripeSecretKey) {
    throw new RetryableError("stripe secret key not configured");
  }
  let response: Response;
  try {
    response = await doFetch(`https://api.stripe.com/v1/${path}`, {
      headers: {
        Authorization: `Bearer ${deps.stripeSecretKey}`,
        ...(stripeVersion ? { "Stripe-Version": stripeVersion } : {}),
      },
    });
  } catch {
    throw new RetryableError("stripe retrieve failed");
  }
  if (!response.ok) {
    throw new RetryableError(`stripe retrieve failed (${response.status})`);
  }
  const body = await response.json().catch(() => null);
  if (!body || typeof body !== "object") {
    throw new RetryableError("stripe retrieve returned invalid JSON");
  }
  return body as Record<string, unknown>;
}

/** Cancel immediately (not at period end). Already-gone is success. */
async function cancelStripeSubscription(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  subscriptionId: string,
): Promise<void> {
  if (!deps.stripeSecretKey) {
    throw new RetryableError("stripe secret key not configured");
  }
  let response: Response;
  try {
    response = await doFetch(
      `https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${deps.stripeSecretKey}` },
      },
    );
  } catch {
    throw new RetryableError("stripe subscription cancel failed");
  }
  if (response.ok || response.status === 404) return;
  throw new RetryableError(`stripe subscription cancel failed (${response.status})`);
}

// ------------------------------------------- duplicate-subscription safeguard

/** Active-equivalent: a live subscription that entitles / will bill. */
function isActiveLike(status: unknown): boolean {
  const s = typeof status === "string" ? status.toLowerCase() : "";
  return s === "active" || s === "trialing";
}

interface DuplicateCharge {
  chargeId: string | null;
  paymentIntentId: string | null;
  invoiceId: string | null;
  /** Charge amount in cents (0 when nothing was paid). */
  amountCents: number;
  amountRefundedCents: number;
  currency: string | null;
  paid: boolean;
}

async function chargeDetails(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  chargeId: string,
  expectedCustomerId: string | null,
  expectedInvoiceId: string | null,
): Promise<DuplicateCharge> {
  const charge = await stripeGet(doFetch, deps, `charges/${encodeURIComponent(chargeId)}`);
  if (str(charge.id) !== chargeId) {
    throw new RetryableError("stripe retrieve returned a different charge");
  }
  const customerId = idOf(charge.customer);
  if (expectedCustomerId && customerId && customerId !== expectedCustomerId) {
    throw new RetryableError("duplicate charge customer mismatch");
  }
  const invoiceId = idOf(charge.invoice);
  if (expectedInvoiceId && invoiceId && invoiceId !== expectedInvoiceId) {
    throw new RetryableError("duplicate charge invoice mismatch");
  }
  const amount = typeof charge.amount === "number" ? charge.amount : 0;
  const refunded = typeof charge.amount_refunded === "number" ? charge.amount_refunded : 0;
  return {
    chargeId,
    paymentIntentId: idOf(charge.payment_intent),
    invoiceId: expectedInvoiceId ?? invoiceId,
    amountCents: amount,
    amountRefundedCents: refunded,
    currency: str(charge.currency),
    paid: amount > 0,
  };
}

/** Charge / PaymentIntent ids carried by an invoice (old and new shapes). */
function invoicePaymentIds(
  invoice: Record<string, unknown>,
): { chargeId: string | null; paymentIntentId: string | null } {
  let chargeId = idOf(invoice.charge);
  let paymentIntentId = idOf(invoice.payment_intent);
  const payments = invoice.payments as { data?: Array<Record<string, unknown>> } | undefined;
  for (const entry of payments?.data ?? []) {
    const payment = (entry.payment ?? entry) as Record<string, unknown>;
    chargeId ??= idOf(payment.charge);
    paymentIntentId ??= idOf(payment.payment_intent);
  }
  return { chargeId, paymentIntentId };
}

/**
 * Resolve the paid charge behind the duplicate subscription's latest
 * invoice: subscription -> latest_invoice -> charge (or PaymentIntent ->
 * latest_charge). A paid invoice whose charge cannot be resolved is a
 * retryable failure, never a silent cancel-without-refund. An unpaid
 * invoice (nothing captured) resolves as paid=false: cancel only.
 */
async function resolveDuplicateCharge(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  target: StripeSubscriptionLike,
  targetId: string,
): Promise<DuplicateCharge> {
  const targetCustomerId = idOf(target.customer);
  let invoice: Record<string, unknown> | null = null;
  const latestInvoice = target.latest_invoice;
  const latestInvoiceId = idOf(latestInvoice);
  if (latestInvoice && typeof latestInvoice === "object") {
    invoice = latestInvoice as Record<string, unknown>;
  } else if (latestInvoiceId) {
    invoice = await stripeGet(
      doFetch,
      deps,
      `invoices/${encodeURIComponent(latestInvoiceId)}`,
    );
    if (str(invoice.id) !== latestInvoiceId) {
      throw new RetryableError("stripe retrieve returned a different invoice");
    }
  } else {
    // No latest_invoice on the subscription object: list its invoices and
    // take the newest paid one, if any.
    const list = await stripeGet(
      doFetch,
      deps,
      `invoices?subscription=${encodeURIComponent(targetId)}&limit=5`,
    );
    const data = Array.isArray(list.data) ? list.data as Array<Record<string, unknown>> : [];
    invoice = data.find((inv) =>
      inv.status === "paid" ||
      (typeof inv.amount_paid === "number" && inv.amount_paid > 0)
    ) ?? data[0] ?? null;
  }

  if (!invoice) {
    return {
      chargeId: null, paymentIntentId: null, invoiceId: null,
      amountCents: 0, amountRefundedCents: 0, currency: null, paid: false,
    };
  }
  const invoiceId = str(invoice.id);
  const invoiceSubscriptionId = subscriptionOfInvoice(invoice);
  if (invoiceSubscriptionId && invoiceSubscriptionId !== targetId) {
    throw new RetryableError("duplicate invoice subscription mismatch");
  }
  const invoiceCustomerId = idOf(invoice.customer);
  if (targetCustomerId && invoiceCustomerId && invoiceCustomerId !== targetCustomerId) {
    throw new RetryableError("duplicate invoice customer mismatch");
  }
  const amountPaid = typeof invoice.amount_paid === "number" ? invoice.amount_paid : 0;
  const { chargeId, paymentIntentId } = invoicePaymentIds(invoice);

  if (chargeId) {
    return chargeDetails(doFetch, deps, chargeId, targetCustomerId, invoiceId);
  }
  if (paymentIntentId) {
    const intent = await stripeGet(
      doFetch,
      deps,
      `payment_intents/${encodeURIComponent(paymentIntentId)}?expand[]=latest_charge`,
    );
    if (str(intent.id) !== paymentIntentId) {
      throw new RetryableError("stripe retrieve returned a different payment intent");
    }
    const latestCharge = intent.latest_charge;
    const latestChargeId = idOf(latestCharge);
    if (latestChargeId) {
      return chargeDetails(doFetch, deps, latestChargeId, targetCustomerId, invoiceId);
    }
    if (intent.status === "succeeded" || amountPaid > 0 || invoice.status === "paid") {
      // Paid, but no charge object to inspect: refund by PaymentIntent.
      // The deterministic idempotency key prevents a double refund.
      const amount = typeof intent.amount_received === "number"
        ? intent.amount_received
        : (typeof intent.amount === "number" ? intent.amount : amountPaid);
      return {
        chargeId: null, paymentIntentId, invoiceId,
        amountCents: amount, amountRefundedCents: 0,
        currency: str(intent.currency) ?? str(invoice.currency), paid: amount > 0,
      };
    }
    return {
      chargeId: null, paymentIntentId, invoiceId,
      amountCents: 0, amountRefundedCents: 0,
      currency: str(invoice.currency), paid: false,
    };
  }
  if (amountPaid > 0 || invoice.status === "paid") {
    throw new RetryableError("duplicate invoice charge unresolved");
  }
  return {
    chargeId: null, paymentIntentId: null, invoiceId,
    amountCents: 0, amountRefundedCents: 0,
    currency: str(invoice.currency), paid: false,
  };
}

/**
 * Refund the duplicate's remaining paid amount in full. Deterministic
 * idempotency key per duplicate+charge+amount, so concurrent or retried
 * deliveries cannot double-refund. Already-fully-refunded is success.
 * Returns cents refunded by this call.
 */
async function refundDuplicateCharge(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  args: {
    userId: string;
    keptSubscriptionId: string;
    duplicateSubscriptionId: string;
    charge: DuplicateCharge;
  },
): Promise<number> {
  const remaining = args.charge.amountCents - args.charge.amountRefundedCents;
  if (!args.charge.paid || remaining <= 0) return 0;
  if (!deps.stripeSecretKey) {
    throw new RetryableError("stripe secret key not configured");
  }
  const form = new URLSearchParams();
  if (args.charge.chargeId) form.set("charge", args.charge.chargeId);
  else if (args.charge.paymentIntentId) form.set("payment_intent", args.charge.paymentIntentId);
  else throw new RetryableError("duplicate invoice charge unresolved");
  form.set("amount", String(remaining));
  form.set("reason", "duplicate");
  form.set("metadata[toby_duplicate_subscription]", args.duplicateSubscriptionId);
  form.set("metadata[toby_kept_subscription]", args.keptSubscriptionId);
  form.set("metadata[user_id]", args.userId);

  let response: Response;
  try {
    response = await doFetch("https://api.stripe.com/v1/refunds", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deps.stripeSecretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "Idempotency-Key":
          `toby-duplicate-refund-${args.duplicateSubscriptionId}-${
            args.charge.chargeId ?? args.charge.paymentIntentId
          }-${remaining}`,
      },
      body: form.toString(),
    });
  } catch {
    throw new RetryableError("stripe duplicate refund failed");
  }
  if (response.ok) {
    const body = await response.json().catch(() => null) as
      | { amount?: unknown }
      | null;
    return typeof body?.amount === "number" ? body.amount : remaining;
  }
  const text = await response.text().catch(() => "");
  if (response.status === 400 && text.includes("already_refunded")) return 0;
  throw new RetryableError(`stripe duplicate refund failed (${response.status})`);
}

/** Record the resolved charge/amount on the duplicate's active hold(s). */
async function updateDuplicateHold(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  duplicateSubscriptionId: string,
  charge: DuplicateCharge,
  totalRefundedCents: number,
): Promise<void> {
  await dbWrite(
    doFetch,
    deps,
    `stripe_billing_holds?stripe_subscription_id=eq.${
      encodeURIComponent(duplicateSubscriptionId)
    }&status=eq.active`,
    "PATCH",
    {
      stripe_charge_id: charge.chargeId,
      amount_cents: totalRefundedCents,
      currency: charge.currency ?? "usd",
      updated_at: new Date(deps.nowMs ?? Date.now()).toISOString(),
    },
  );
}

interface DuplicateParty {
  object: StripeSubscriptionLike;
  described: SubscriptionRow;
  interval: "month" | "year";
}

/**
 * Cancel + refund the duplicate, keep the original.
 *
 * Order is deliberate for retry safety: durable hold first (log + blocks
 * the duplicate ever granting Plus), then Stripe cancel, then resolve and
 * refund the paid charge, then -- only when the keeper is the incoming
 * subscription -- write the keeper row. Every failure throws
 * RetryableError, so the event returns 500 unrecorded and Stripe retries;
 * the retry re-enters via the pending hold and skips steps Stripe state
 * shows are already done (cancelled / fully refunded).
 */
async function remediateDuplicateSubscription(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  ctx: EventContext,
  args: {
    userId: string;
    keeper: DuplicateParty;
    duplicate: DuplicateParty;
    keeperIsIncoming: boolean;
    record: WebhookResult["record"];
  },
): Promise<WebhookResult> {
  const keptId = args.keeper.described.stripe_subscription_id as string;
  const duplicateId = args.duplicate.described.stripe_subscription_id as string;

  const existingHold = await fetchActiveHold(doFetch, deps, duplicateId);
  if (!existingHold) {
    await upsertHold(doFetch, deps, {
      user_id: args.userId,
      stripe_customer_id: args.duplicate.described.stripe_customer_id,
      stripe_subscription_id: duplicateId,
      stripe_charge_id: null,
      stripe_dispute_id: null,
      reason: "refund",
      status: "active",
      event_id: ctx.id,
      event_created: ctx.created,
      amount_cents: APPROVED_PLUS_AMOUNT_CENTS[args.duplicate.interval],
      currency: "usd",
    });
  }

  const duplicateStatus = typeof args.duplicate.object.status === "string"
    ? args.duplicate.object.status.toLowerCase()
    : "";
  if (duplicateStatus !== "canceled" && duplicateStatus !== "cancelled" &&
      duplicateStatus !== "incomplete_expired") {
    await cancelStripeSubscription(doFetch, deps, duplicateId);
  }

  const charge = await resolveDuplicateCharge(
    doFetch,
    deps,
    args.duplicate.object,
    duplicateId,
  );
  await updateDuplicateHold(
    doFetch,
    deps,
    duplicateId,
    charge,
    charge.amountRefundedCents,
  );
  const refundedNow = await refundDuplicateCharge(doFetch, deps, {
    userId: args.userId,
    keptSubscriptionId: keptId,
    duplicateSubscriptionId: duplicateId,
    charge,
  });
  const totalRefunded = charge.amountRefundedCents + refundedNow;
  if (refundedNow > 0) {
    await updateDuplicateHold(doFetch, deps, duplicateId, charge, totalRefunded);
  }

  if (args.keeperIsIncoming) {
    const periodEndMs = args.keeper.described.current_period_end
      ? Date.parse(args.keeper.described.current_period_end)
      : null;
    await upsertSubscription(doFetch, deps, {
      ...args.keeper.described,
      user_id: args.userId,
      billing_interval: args.keeper.interval,
      plan: entitlementPlan(
        args.keeper.described.status,
        periodEndMs,
        deps.nowMs ?? Date.now(),
      ),
    });
  }

  console.error("stripe-webhook: duplicate subscription cancelled and refunded", {
    user_id: args.userId,
    kept_subscription: keptId,
    duplicate_subscription: duplicateId,
    charge: charge.chargeId,
    refunded_cents: refundedNow,
    total_refunded_cents: totalRefunded,
  });
  return {
    status: 200,
    body: {
      received: true,
      action: "duplicate_subscription_cancelled_refunded",
      kept_subscription: keptId,
      cancelled_subscription: duplicateId,
      refunded_cents: refundedNow,
      total_refunded_cents: totalRefunded,
    },
    record: args.record,
  };
}

// ------------------------------------------------------- subscription sync

interface StripeSubscriptionLike {
  id?: unknown;
  customer?: unknown;
  status?: unknown;
  created?: unknown;
  latest_invoice?: unknown;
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
    stripe_customer_id: idOf(object.customer),
    stripe_subscription_id: subscriptionId,
    // Stripe's newer API versions put the billing period on each item;
    // retain the legacy subscription-level field as a compatibility fallback.
    current_period_end: toIso(item?.current_period_end ?? object.current_period_end),
    cancel_at_period_end: object.cancel_at_period_end === true,
  };
}

/**
 * Re-read the subscription from Stripe so a delayed/replayed older event
 * cannot overwrite newer state. When a key is configured a failed re-read
 * is a retryable 500 — falling back to the stale signed payload is how a
 * replayed "active" re-granted Plus after a refund, and a stale
 * "incomplete" stripped a paying user. Without a key the signed payload is
 * used (local checks only; production must configure the key).
 */
async function freshSubscription(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  subscriptionId: string,
  fallback: StripeSubscriptionLike,
): Promise<StripeSubscriptionLike> {
  if (!deps.stripeSecretKey) return fallback;
  const fresh = await stripeGet(
    doFetch,
    deps,
    `subscriptions/${encodeURIComponent(subscriptionId)}?expand[]=items.data.price.product`,
  ) as StripeSubscriptionLike;
  if (str(fresh.id) !== subscriptionId) {
    throw new RetryableError("stripe retrieve returned a different subscription");
  }
  return fresh;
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
  return {
    status: 200,
    body: { received: true, awaiting: "subscription_lifecycle_event", subscription: subscriptionId, user_id: userId },
    record: { stripeSubscriptionId: subscriptionId, stripeCustomerId: idOf(session.customer) },
  };
}

/** Handles customer.subscription.created / updated / deleted. */
async function handleSubscriptionEvent(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  ctx: EventContext,
  eventType: string,
  payload: StripeSubscriptionLike,
): Promise<WebhookResult> {
  const payloadId = str(payload.id);
  if (!payloadId) return failure("Subscription object has no id", 400);

  const object = await freshSubscription(doFetch, deps, payloadId, payload);
  const described = describeSubscription(object);
  if (!described?.stripe_subscription_id) return failure("Subscription object has no id", 400);
  const subscriptionId = described.stripe_subscription_id;
  const record = {
    stripeSubscriptionId: subscriptionId,
    stripeCustomerId: described.stripe_customer_id,
    stripeObjectId: subscriptionId,
  };

  // Linkage: the stored row for this subscription is authoritative for who
  // owns it. Checkout metadata must agree with it; a mismatch is never
  // resolved by overwriting the other user's row.
  const metadataUser = asUuid(object.metadata?.user_id) ?? asUuid(payload.metadata?.user_id);
  const bySubscription = await fetchExistingRow(
    doFetch,
    deps,
    `stripe_subscription_id=eq.${encodeURIComponent(subscriptionId)}`,
  );
  if (bySubscription && metadataUser && bySubscription.user_id !== metadataUser) {
    console.error("stripe-webhook: subscription linkage mismatch", {
      subscription: subscriptionId,
    });
    return { status: 200, body: { received: true, ignored: "linkage_mismatch" }, record };
  }

  let existing = bySubscription;
  let userId = bySubscription?.user_id ?? metadataUser;
  if (!existing && userId) {
    existing = await fetchExistingRow(doFetch, deps, `user_id=eq.${encodeURIComponent(userId)}`);
  }
  if (!userId && described.stripe_customer_id) {
    existing = await fetchExistingRow(
      doFetch,
      deps,
      `stripe_customer_id=eq.${encodeURIComponent(described.stripe_customer_id)}`,
    );
    userId = existing?.user_id ?? null;
  }

  if (!userId) {
    console.error("stripe-webhook: no local user for subscription", {
      event: eventType,
      subscription: subscriptionId,
      customer: described.stripe_customer_id,
    });
    return { status: 200, body: { received: true, ignored: "unmatched_subscription" }, record };
  }

  if (existing?.stripe_subscription_id === subscriptionId &&
      existing.stripe_customer_id && described.stripe_customer_id &&
      existing.stripe_customer_id !== described.stripe_customer_id) {
    console.error("stripe-webhook: subscription customer mismatch", {
      subscription: subscriptionId,
    });
    return { status: 200, body: { received: true, ignored: "linkage_mismatch" }, record };
  }

  // Duplicate-subscription guard: a second subscription must not overwrite
  // the row of a first subscription that is still blocking/entitling. A
  // refunded/disputed first subscription is NOT blocking, so resubscribing
  // with a new subscription id after a refund is allowed through here.
  //
  // Auto-cancel+refund safeguard: when BOTH subscriptions are
  // active/trialing and the incoming one is at an approved Plus price, the
  // duplicate (newest; the incoming one unless out-of-order delivery made
  // the stored one newer) is cancelled in Stripe and its paid charge
  // refunded, keeping the original. A pending refund hold for either side
  // re-enters remediation on retry even after the duplicate is cancelled.
  // Anything else (unapproved price, original past_due/incomplete/unpaid/
  // paused, duplicate not active with no pending hold) keeps the previous
  // behaviour: ignore the duplicate, never swap the row, never refund --
  // those need a human, not an automatic refund of a possibly-legitimate
  // replacement subscription.
  if (existing?.stripe_subscription_id &&
      existing.stripe_subscription_id !== subscriptionId) {
    const existingEnd = existing.current_period_end
      ? Date.parse(existing.current_period_end)
      : null;
    if (isBlockingSubscription(existing.status, existingEnd, deps.nowMs ?? Date.now())) {
      const incomingVerdict = validatePlusItems(object.items?.data, {
        expectedProductId: deps.expectedProductId ?? null,
      });
      const ignoreDuplicate = (): WebhookResult => {
        console.error("stripe-webhook: duplicate subscription ignored", {
          user_id: userId,
          existing_subscription: existing?.stripe_subscription_id,
          duplicate_subscription: subscriptionId,
        });
        return {
          status: 200,
          body: { received: true, ignored: "duplicate_subscription" },
          record,
        };
      };
      if (!incomingVerdict.ok || !incomingVerdict.interval ||
          !isActiveLike(existing.status)) {
        return ignoreDuplicate();
      }
      const incomingHold = isActiveLike(described.status)
        ? null
        : await fetchActiveHold(doFetch, deps, subscriptionId);
      if (!isActiveLike(described.status) && !incomingHold) {
        return ignoreDuplicate();
      }
      if (!deps.stripeSecretKey) {
        // Cancelling/refunding is impossible without the key; acking would
        // permanently lose the remediation, so this is retryable.
        throw new RetryableError("stripe secret key not configured");
      }
      // Re-read the stored subscription: the local row may be stale (the
      // original already cancelled in Stripe, its deleted event not yet
      // processed), in which case the incoming subscription is a legitimate
      // resubscribe, not a duplicate to refund.
      let original: StripeSubscriptionLike | null = null;
      try {
        original = await freshSubscription(
          doFetch,
          deps,
          existing.stripe_subscription_id,
          { id: existing.stripe_subscription_id },
        );
      } catch (error) {
        if (error instanceof RetryableError && error.message.includes("(404)")) {
          original = null; // gone in Stripe: fall through as resubscribe
        } else {
          throw error;
        }
      }
      if (original) {
        const originalDescribed = describeSubscription(original);
        const existingHold = await fetchActiveHold(
          doFetch,
          deps,
          existing.stripe_subscription_id,
        );
        if (!originalDescribed?.stripe_subscription_id) return ignoreDuplicate();
        if (!isActiveLike(originalDescribed.status) && !incomingHold && !existingHold) {
          const originalStatus = originalDescribed.status.toLowerCase();
          if (originalStatus === "canceled" || originalStatus === "cancelled" ||
              originalStatus === "incomplete_expired") {
            // Stale stored row; fall through to normal handling below,
            // which stores the incoming subscription as the resubscribe.
          } else {
            return ignoreDuplicate();
          }
        } else {
          const originalVerdict = validatePlusItems(original.items?.data, {
            expectedProductId: deps.expectedProductId ?? null,
          });
          if (!originalVerdict.ok || !originalVerdict.interval) {
            return ignoreDuplicate();
          }
          const incomingParty: DuplicateParty = {
            object,
            described,
            interval: incomingVerdict.interval,
          };
          const originalParty: DuplicateParty = {
            object: original,
            described: originalDescribed,
            interval: originalVerdict.interval,
          };
          // Which side is the duplicate? A pending hold names it. Otherwise
          // the newest by Stripe `created` is the duplicate and the older
          // original is kept, whichever arrived first. Equal/missing
          // timestamps keep the stored subscription (first seen).
          const incomingCreated = typeof object.created === "number"
            ? object.created
            : null;
          const originalCreated = typeof original.created === "number"
            ? original.created
            : null;
          const duplicateIsIncoming = incomingHold
            ? true
            : existingHold
            ? false
            : !(incomingCreated !== null && originalCreated !== null &&
              incomingCreated < originalCreated);
          return remediateDuplicateSubscription(doFetch, deps, ctx, {
            userId,
            keeper: duplicateIsIncoming ? originalParty : incomingParty,
            duplicate: duplicateIsIncoming ? incomingParty : originalParty,
            keeperIsIncoming: !duplicateIsIncoming,
            record,
          });
        }
      }
    }
  }

  // Durable refund/dispute hold: this exact subscription can never regain
  // Plus from a lifecycle event, however new. Keep the row free with the
  // paid-through date cleared (covers refund -> updated AND refund ->
  // deleted with a future period end).
  const hold = await fetchActiveHold(doFetch, deps, subscriptionId);
  if (hold) {
    const held: SubscriptionRow = {
      ...described,
      user_id: userId,
      plan: "free",
      status: hold.reason === "refund" ? "refunded" : "disputed",
      price_id: existing?.price_id ?? described.price_id,
      billing_interval: intervalOf(existing?.billing_interval) ?? described.billing_interval,
      current_period_end: null,
      cancel_at_period_end: false,
    };
    await upsertSubscription(doFetch, deps, held);
    return {
      status: 200,
      body: { received: true, event: eventType, plan: "free", ignored: "billing_hold", hold: hold.reason },
      record,
    };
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
      subscription: subscriptionId,
      reason: verdict.reason,
    });
    if (existing?.stripe_subscription_id !== subscriptionId) {
      return {
        status: 200,
        body: { received: true, ignored: "unapproved_price", reason: verdict.reason },
        record,
      };
    }
    await upsertSubscription(doFetch, deps, {
      ...described,
      user_id: userId,
      plan: "free",
      status,
      current_period_end: null,
    });
    return {
      status: 200,
      body: { received: true, event: eventType, plan: "free", reason: verdict.reason },
      record,
    };
  }

  // On deletion Stripe still sends current_period_end; keep it so access
  // lasts until the end of the paid period. Non-entitling statuses
  // (incomplete/unpaid/paused/...) and past_due beyond the paid period are
  // stored as plan=free so a future current_period_end alone cannot grant
  // Plus in effective_plan().
  const row: SubscriptionRow = {
    ...described,
    user_id: userId,
    billing_interval: verdict.interval,
    plan: entitlementPlan(status, periodEndMs, deps.nowMs ?? Date.now()),
    status,
  };

  await upsertSubscription(doFetch, deps, row);

  return {
    status: 200,
    body: {
      received: true,
      event: eventType,
      plan: row.plan,
      status: row.status,
      current_period_end: row.current_period_end,
    },
    record,
  };
}

// ------------------------------------------------------- refunds/disputes

/** Subscription id carried by an invoice object (old and new API shapes). */
function subscriptionOfInvoice(invoice: Record<string, unknown>): string | null {
  const direct = idOf(invoice.subscription);
  if (direct) return direct;
  const parent = invoice.parent as
    | { subscription_details?: { subscription?: unknown } }
    | undefined;
  return idOf(parent?.subscription_details?.subscription);
}

/**
 * Refunds and disputes.
 *
 * Resolution is charge -> invoice -> subscription/customer (on Basil+
 * via payment_intent -> invoice_payments, charge.invoice having been
 * removed), re-read from
 * Stripe when a key is configured (a real dispute object has no `customer`
 * field at all, which is why the old customer-keyed handler never fired).
 * Linkage is verified against the stored row: a charge belonging to a
 * different (e.g. previous, refunded) subscription never downgrades the
 * row of a newer subscription, and a charge with no subscription linkage
 * (one-time payment) never ends Plus.
 *
 * Full refund: durable hold + Plus ended immediately + Stripe subscription
 * cancelled so it cannot renew. Partial refund: ignored. Dispute opened:
 * durable hold + Plus suspended (no cancel; it may be won). Dispute won:
 * hold released and the subscription re-read from Stripe. Dispute lost:
 * hold kept, Plus ended, subscription cancelled.
 */
async function handleChargeEvent(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  ctx: EventContext,
  object: Record<string, unknown>,
): Promise<WebhookResult> {
  const eventType = ctx.type;
  const isDispute = eventType.startsWith("charge.dispute.");
  const disputeId = isDispute ? str(object.id) : null;
  const chargeId = isDispute ? idOf(object.charge) : str(object.id);
  if (!chargeId) {
    return { status: 200, body: { received: true, ignored: "charge_without_id" } };
  }

  // A partial refund needs no Stripe round-trip to ignore. Everything else
  // (full refund, any dispute) needs the key to resolve linkage and, for a
  // full refund, to cancel the subscription; without it this is a retryable
  // configuration failure, not a 200 that loses the removal.
  if (!isDispute && !isFullRefund(object) && !deps.stripeSecretKey) {
    return {
      status: 200,
      body: { received: true, ignored: "partial_refund" },
      record: { stripeObjectId: chargeId },
    };
  }
  if (!deps.stripeSecretKey) {
    throw new RetryableError("stripe secret key not configured");
  }

  const charge = await stripeGet(
    doFetch,
    deps,
    `charges/${encodeURIComponent(chargeId)}`,
  );
  if (str(charge.id) !== chargeId) {
    throw new RetryableError("stripe retrieve returned a different charge");
  }

  if (!isDispute && !isFullRefund(charge)) {
    return {
      status: 200,
      body: { received: true, ignored: "partial_refund" },
      record: { stripeObjectId: chargeId, stripeCustomerId: idOf(charge.customer) },
    };
  }

  const customerId = idOf(charge.customer);
  let subscriptionId: string | null = null;
  const invoiceValue = charge.invoice;
  let invoiceId = idOf(invoiceValue);
  if (invoiceValue && typeof invoiceValue === "object") {
    subscriptionId = subscriptionOfInvoice(invoiceValue as Record<string, unknown>);
  }
  if (!invoiceId) {
    // Stripe API 2025-03-31.basil removed `invoice` from Charge and
    // PaymentIntent; the charge<->invoice link now lives on the
    // InvoicePayment object. Resolve charge -> payment_intent (or the
    // charge itself) -> invoice_payments -> invoice. Pin the Basil
    // version for this lookup so it works whatever the account's
    // default API version is. A lookup failure is retryable (500,
    // event unrecorded), never a silent charge_without_subscription.
    const paymentIntentId = idOf(charge.payment_intent) ??
      (isDispute ? idOf(object.payment_intent) : null);
    const lookups: Array<{ type: string; key: string; value: string }> = [];
    if (paymentIntentId) {
      lookups.push({ type: "payment_intent", key: "payment_intent", value: paymentIntentId });
    }
    lookups.push({ type: "charge", key: "charge", value: chargeId });
    for (const lookup of lookups) {
      const list = await stripeGet(
        doFetch,
        deps,
        `invoice_payments?payment[type]=${lookup.type}` +
          `&payment[${lookup.key}]=${encodeURIComponent(lookup.value)}&limit=10`,
        "2025-03-31.basil",
      );
      const data = Array.isArray(list.data)
        ? list.data as Array<Record<string, unknown>>
        : [];
      const match = data.find((entry) => {
        const payment = (entry.payment ?? {}) as Record<string, unknown>;
        return idOf(payment[lookup.key]) === lookup.value &&
          entry.status !== "canceled";
      });
      if (match) {
        invoiceId = idOf(match.invoice);
        if (invoiceId) break;
      }
    }
  }
  if (!subscriptionId && invoiceId) {
    const invoice = await stripeGet(
      doFetch,
      deps,
      `invoices/${encodeURIComponent(invoiceId)}`,
    );
    if (str(invoice.id) !== invoiceId) {
      throw new RetryableError("stripe retrieve returned a different invoice");
    }
    subscriptionId = subscriptionOfInvoice(invoice);
  }

  const record = {
    stripeSubscriptionId: subscriptionId,
    stripeCustomerId: customerId,
    stripeObjectId: disputeId ?? chargeId,
  };

  if (!subscriptionId) {
    // No invoice/subscription linkage: a one-time or unrelated charge must
    // not end a subscription's Plus.
    return { status: 200, body: { received: true, ignored: "charge_without_subscription" }, record };
  }

  const bySubscription = await fetchExistingRow(
    doFetch,
    deps,
    `stripe_subscription_id=eq.${encodeURIComponent(subscriptionId)}`,
  );
  let existing = bySubscription;
  if (!existing && customerId) {
    existing = await fetchExistingRow(
      doFetch,
      deps,
      `stripe_customer_id=eq.${encodeURIComponent(customerId)}`,
    );
  }
  if (!existing) {
    return { status: 200, body: { received: true, ignored: "unmatched_charge" }, record };
  }
  // The charge belongs to a different subscription than the stored row
  // (classic case: duplicate refund replay after the user resubscribed).
  if (existing.stripe_subscription_id &&
      existing.stripe_subscription_id !== subscriptionId) {
    return {
      status: 200,
      body: { received: true, ignored: "charge_for_other_subscription" },
      record,
    };
  }
  if (customerId && existing.stripe_customer_id &&
      existing.stripe_customer_id !== customerId) {
    return { status: 200, body: { received: true, ignored: "linkage_mismatch" }, record };
  }

  const amountCents = typeof object.amount === "number"
    ? object.amount
    : (typeof charge.amount === "number" ? charge.amount : null);
  const currency = str(object.currency) ?? str(charge.currency);

  const downgrade = async (status: string): Promise<void> => {
    await upsertSubscription(doFetch, deps, {
      user_id: existing.user_id,
      plan: "free",
      status,
      price_id: existing.price_id,
      billing_interval: intervalOf(existing.billing_interval),
      stripe_customer_id: existing.stripe_customer_id ?? customerId,
      stripe_subscription_id: subscriptionId,
      current_period_end: null,
      cancel_at_period_end: false,
    });
  };

  if (eventType === "charge.dispute.closed") {
    if (object.status === "won") {
      if (disputeId) await releaseDisputeHolds(doFetch, deps, disputeId);
      // A remaining refund hold on this subscription still blocks Plus;
      // handleSubscriptionEvent enforces that. Otherwise converge on
      // Stripe's current subscription state.
      const result = await handleSubscriptionEvent(
        doFetch,
        deps,
        ctx,
        "customer.subscription.updated",
        { id: subscriptionId, metadata: { user_id: existing.user_id } },
      );
      return { ...result, record };
    }
    if (object.status === "lost") {
      await upsertHold(doFetch, deps, {
        user_id: existing.user_id,
        stripe_customer_id: customerId ?? existing.stripe_customer_id,
        stripe_subscription_id: subscriptionId,
        stripe_charge_id: chargeId,
        stripe_dispute_id: disputeId,
        reason: "dispute",
        status: "active",
        event_id: ctx.id,
        event_created: ctx.created,
        amount_cents: amountCents,
        currency,
      });
      await downgrade("dispute_lost");
      await cancelStripeSubscription(doFetch, deps, subscriptionId);
      return { status: 200, body: { received: true, event: eventType, plan: "free" }, record };
    }
    return { status: 200, body: { received: true, ignored: "dispute_closed_unresolved" }, record };
  }

  const isRefund = eventType === "charge.refunded";
  // Hold first, then downgrade, then cancel: if the cancel call fails the
  // event returns 500 unrecorded and Stripe retries; the hold already
  // blocks any re-grant in the meantime and the retry is idempotent.
  await upsertHold(doFetch, deps, {
    user_id: existing.user_id,
    stripe_customer_id: customerId ?? existing.stripe_customer_id,
    stripe_subscription_id: subscriptionId,
    stripe_charge_id: chargeId,
    stripe_dispute_id: disputeId,
    reason: isRefund ? "refund" : "dispute",
    status: "active",
    event_id: ctx.id,
    event_created: ctx.created,
    amount_cents: amountCents,
    currency,
  });
  await downgrade(isRefund ? "refunded" : "disputed");
  if (isRefund) {
    await cancelStripeSubscription(doFetch, deps, subscriptionId);
  }
  return {
    status: 200,
    body: {
      received: true,
      event: eventType,
      plan: "free",
      status: isRefund ? "refunded" : "disputed",
    },
    record,
  };
}

// ------------------------------------------------------------ entry point

/**
 * Dedup + ordering watermark, checked before dispatch.
 * Returns a 200 result when the event is an exact replay or stale.
 * DB read failure throws RetryableError (500): never ack blind.
 */
async function dedupOrStale(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  ctx: EventContext,
  object: Record<string, unknown>,
): Promise<WebhookResult | null> {
  if (ctx.id) {
    const seen = await dbGet(
      doFetch,
      deps,
      `stripe_webhook_events?select=event_id&event_id=eq.${
        encodeURIComponent(ctx.id)
      }&limit=1`,
    );
    if (seen.length > 0) {
      return { status: 200, body: { received: true, ignored: "duplicate_event" } };
    }
  }

  if (ctx.created === null) return null;

  // Subscription events: an event older than the newest already processed
  // for that subscription is stale. Equal timestamps are allowed through
  // (created+updated routinely share a second; the Stripe re-read and the
  // billing hold decide the outcome).
  if (SUBSCRIPTION_EVENTS.has(ctx.type)) {
    const subscriptionId = str(object.id);
    if (!subscriptionId) return null;
    const rows = await dbGet(
      doFetch,
      deps,
      `stripe_webhook_events?select=event_created&stripe_subscription_id=eq.${
        encodeURIComponent(subscriptionId)
      }&order=event_created.desc&limit=1`,
    );
    const watermark = rows[0]?.event_created;
    if (typeof watermark === "number" && ctx.created < watermark) {
      return {
        status: 200,
        body: { received: true, ignored: "stale_event" },
        record: { stripeSubscriptionId: subscriptionId, stripeObjectId: subscriptionId },
      };
    }
  }

  // Dispute events for the same dispute object: a late-arriving
  // dispute.created must not re-suspend after dispute.closed (won) with a
  // newer timestamp was already processed.
  if (ctx.type.startsWith("charge.dispute.")) {
    const disputeId = str(object.id);
    if (!disputeId) return null;
    const rows = await dbGet(
      doFetch,
      deps,
      `stripe_webhook_events?select=event_created&stripe_object_id=eq.${
        encodeURIComponent(disputeId)
      }&order=event_created.desc&limit=1`,
    );
    const watermark = rows[0]?.event_created;
    if (typeof watermark === "number" && ctx.created < watermark) {
      return {
        status: 200,
        body: { received: true, ignored: "stale_event" },
        record: { stripeObjectId: disputeId },
      };
    }
  }

  return null;
}

async function recordEvent(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  ctx: EventContext,
  result: WebhookResult,
): Promise<void> {
  if (!ctx.id) return;
  await dbWrite(doFetch, deps, "stripe_webhook_events?on_conflict=event_id", "POST", [{
    event_id: ctx.id,
    event_type: ctx.type,
    event_created: ctx.created,
    stripe_subscription_id: result.record?.stripeSubscriptionId ?? null,
    stripe_customer_id: result.record?.stripeCustomerId ?? null,
    stripe_object_id: result.record?.stripeObjectId ?? null,
    outcome: typeof result.body.action === "string"
      ? result.body.action
      : typeof result.body.ignored === "string"
      ? result.body.ignored
      : (typeof result.body.plan === "string" ? `plan_${result.body.plan}` : "processed"),
  }]);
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

  // A validly signed Stripe TEST event must never create or change a row in
  // the production Supabase project. Acknowledge it after signature
  // verification so Stripe does not retry it. The isolated test project may
  // opt in with STRIPE_ALLOW_TEST_MODE_EVENTS=true (default off everywhere),
  // but the flag is honoured only alongside a test-mode secret key: if the
  // flag is ever set in production by mistake, the live key there still
  // makes every test event a no-op.
  const testEventsAllowed = deps.allowTestModeEvents === true &&
    isTestModeStripeKey(deps.stripeSecretKey);
  if (event.livemode !== true && !testEventsAllowed) {
    return { status: 200, body: { received: true, ignored: "test_mode_event" } };
  }

  const ctx: EventContext = {
    id: str(event.id),
    type: typeof event.type === "string" ? event.type : "",
    created: typeof event.created === "number" && Number.isFinite(event.created)
      ? event.created
      : null,
  };
  const data = event.data as { object?: Record<string, unknown> } | undefined;
  const object = data?.object ?? {};

  try {
    const shortCircuit = await dedupOrStale(doFetch, deps, ctx, object);
    if (shortCircuit) {
      // Record stale events (they advance nothing; watermark is a max) but
      // not exact duplicates (already recorded).
      if (shortCircuit.body.ignored !== "duplicate_event") {
        await recordEvent(doFetch, deps, ctx, shortCircuit);
      }
      return shortCircuit;
    }

    let result: WebhookResult;
    if (SUBSCRIPTION_EVENTS.has(ctx.type)) {
      result = await handleSubscriptionEvent(
        doFetch,
        deps,
        ctx,
        ctx.type,
        object as StripeSubscriptionLike,
      );
    } else if (CHARGE_EVENTS.has(ctx.type)) {
      result = await handleChargeEvent(doFetch, deps, ctx, object);
    } else if (!ISSUE_EVENTS.has(ctx.type)) {
      // Acknowledge everything else so Stripe stops resending it.
      result = { status: 200, body: { received: true, ignored: ctx.type } };
    } else {
      result = await handleCheckoutEvent(doFetch, deps, object);
    }

    // Record only after successful processing. A 500 above (thrown
    // RetryableError) leaves no record, so Stripe's retry reprocesses
    // instead of being deduped away. If recording itself fails, that is
    // also a 500: the retry re-runs idempotently and records then.
    if (result.status < 400) {
      await recordEvent(doFetch, deps, ctx, result);
    }
    return result;
  } catch (error) {
    if (error instanceof RetryableError) {
      console.error("stripe-webhook: retryable failure", {
        event: ctx.type,
        event_id: ctx.id,
        reason: error.message,
      });
      return { status: 500, body: { error: "Retryable webhook failure", retryable: true } };
    }
    throw error;
  }
}

async function handleCheckoutEvent(
  doFetch: typeof fetch,
  deps: WebhookDeps,
  session: Record<string, unknown>,
): Promise<WebhookResult> {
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

    let response: Response;
    try {
      response = await doFetch(`${deps.supabaseUrl}/rest/v1/license_keys`, {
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
    } catch {
      throw new RetryableError("license key insert failed");
    }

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
    throw new RetryableError("license key insert failed");
  }

  return failure("Could not allocate a unique license key", 500);
}
