/**
 * stripe-webhook — Toby Plus subscription lifecycle, refunds/disputes, and
 * the legacy lifetime-pass license key.
 *
 * Subscription events keep the `subscriptions` row in sync; a full refund
 * or opened dispute writes a durable hold (stripe_billing_holds) that later
 * lifecycle events for that subscription cannot overwrite, and a full
 * refund cancels the Stripe subscription. A second active approved-price
 * subscription for a user who already has a different active subscription
 * is auto-cancelled and its paid charge refunded (original kept, durable
 * hold/log recorded, idempotent on replay/retry). Processed event ids are
 * recorded (stripe_webhook_events) for dedup/ordering. All decision logic
 * lives in ../_shared/webhook-handler.ts.
 *
 * Stripe webhook endpoint must subscribe to:
 *   checkout.session.completed, checkout.session.async_payment_succeeded,
 *   customer.subscription.created/updated/deleted,
 *   charge.refunded, charge.dispute.created, charge.dispute.closed
 *
 * Configuration (Supabase -> Edge Functions -> Secrets):
 *   STRIPE_WEBHOOK_SECRET   whsec_... from the Stripe webhook endpoint
 *   STRIPE_SECRET_KEY       required: re-reads subscription/charge/invoice
 *                           state, resolves disputes via their charge,
 *                           cancels the subscription on a full refund, and
 *                           cancels+refunds a duplicate subscription. The
 *                           key needs permission to cancel subscriptions
 *                           and create refunds.
 *   STRIPE_PRODUCT_ID       optional expected Toby Plus product id
 *   STRIPE_ALLOW_TEST_MODE_EVENTS
 *                           default unset/false: test-mode events are
 *                           ignored. Set "true" ONLY on the isolated test
 *                           Supabase project for test-mode E2E; NEVER in
 *                           production. Defence in depth: the flag is
 *                           honoured only when STRIPE_SECRET_KEY is a
 *                           test-mode key (sk_test_/rk_test_), so setting
 *                           it in production (live key) changes nothing.
 *   SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are injected automatically.
 *
 * verify_jwt = false on purpose: Stripe cannot present a Supabase JWT, so
 * authenticity comes from the Stripe-Signature HMAC instead. RLS on
 * `license_keys` stays deny-all; the service role is used only here.
 */

import { handleStripeWebhook } from "../_shared/webhook-handler.ts";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  // The raw body must be used verbatim: re-serialising the JSON changes the
  // bytes and the signature would no longer match.
  const rawBody = await request.text();
  const signatureHeader = request.headers.get("Stripe-Signature") ?? "";

  const result = await handleStripeWebhook(rawBody, signatureHeader, {
    supabaseUrl: Deno.env.get("SUPABASE_URL") ?? "",
    serviceRoleKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    webhookSecret: Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "",
    // Required in production: state is re-read from Stripe so
    // out-of-order/replayed events converge on current state, disputes
    // resolve via their charge, and full refunds cancel the subscription.
    // A failed re-read returns a retryable 500 instead of trusting a stale
    // payload.
    stripeSecretKey: Deno.env.get("STRIPE_SECRET_KEY") ?? undefined,
    expectedProductId: Deno.env.get("STRIPE_PRODUCT_ID") ?? null,
    // Default false (production-safe). Only the isolated test project sets
    // this to "true" so Stripe test-mode events can be exercised end to end.
    // The handler additionally requires a test-mode secret key, so this
    // flag alone cannot enable test events in production.
    allowTestModeEvents: Deno.env.get("STRIPE_ALLOW_TEST_MODE_EVENTS") === "true",
  });

  if (result.status >= 400) {
    console.error("stripe-webhook:", result.status, JSON.stringify(result.body));
  } else {
    console.log("stripe-webhook:", result.status, JSON.stringify(result.body));
  }

  return json(result.body, result.status);
});
