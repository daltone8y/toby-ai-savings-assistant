/**
 * stripe-webhook — issues a lifetime-pass license key when a checkout is paid.
 *
 * This is the missing half of the paywall: a payment previously produced no key
 * at all. Stripe now calls this endpoint after checkout, we verify the
 * signature, and exactly one row is inserted into `license_keys` per session.
 *
 * Configuration (Supabase -> Edge Functions -> Secrets):
 *   STRIPE_WEBHOOK_SECRET   whsec_... from the Stripe webhook endpoint
 *   SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are injected automatically.
 *
 * verify_jwt = false on purpose: Stripe cannot present a Supabase JWT, so
 * authenticity comes from the Stripe-Signature HMAC instead. RLS on
 * `license_keys` stays deny-all; the service role is used only here.
 *
 * All decision logic lives in ../_shared/webhook-handler.ts so it can be
 * exercised locally without a live database.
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
    // Optional: when set, subscription state is re-read from Stripe so
    // out-of-order/replayed events converge on current state.
    stripeSecretKey: Deno.env.get("STRIPE_SECRET_KEY") ?? undefined,
    expectedProductId: Deno.env.get("STRIPE_PRODUCT_ID") ?? null,
  });

  if (result.status >= 400) {
    console.error("stripe-webhook:", result.status, JSON.stringify(result.body));
  } else {
    console.log("stripe-webhook:", result.status, JSON.stringify(result.body));
  }

  return json(result.body, result.status);
});
