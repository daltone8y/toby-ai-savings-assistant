/**
 * stripe-webhook — issues a lifetime-pass license key when a checkout is paid.
 *
 * This is the missing half of the paywall: previously a payment produced no key
 * at all. Now Stripe calls this endpoint after checkout, we verify the signature,
 * and we insert exactly one row into `license_keys` per checkout session.
 *
 * Configuration (Supabase -> Edge Functions -> Secrets):
 *   STRIPE_WEBHOOK_SECRET   whsec_... from the Stripe webhook endpoint
 *   SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are injected automatically.
 *
 * This endpoint is intentionally unauthenticated at the JWT layer
 * (verify_jwt = false): Stripe cannot present a Supabase JWT. Authenticity comes
 * from the Stripe-Signature HMAC instead. Keep it that way — the RLS on
 * `license_keys` stays deny-all, and the service role is only used here.
 */

import { generateLicenseKey, isPaidSession, verifyStripeSignature } from "../_shared/stripe.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const WEBHOOK_SECRET = Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "";

/** Sessions that have actually been paid for. */
const ISSUE_EVENTS = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
]);

const MAX_KEY_ATTEMPTS = 5;
const MAX_REDEMPTIONS = 25;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface InsertOutcome {
  ok: boolean;
  alreadyIssued: boolean;
  keyCollision: boolean;
  detail: string;
}

/** Inserts one key. Distinguishes "this session already had a key" from a rare key collision. */
async function insertLicense(
  licenseKey: string,
  sessionId: string,
  email: string | null,
): Promise<InsertOutcome> {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/license_keys`, {
    method: "POST",
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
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
    return { ok: true, alreadyIssued: false, keyCollision: false, detail: "" };
  }

  const text = await response.text();

  if (response.status === 409) {
    // Unique violation. Two possible constraints: the session id (we already
    // issued this checkout — treat as success, Stripe retries webhooks) or the
    // generated key (astronomically rare — just try another key).
    if (text.includes("stripe_session_id")) {
      return { ok: true, alreadyIssued: true, keyCollision: false, detail: text };
    }
    return { ok: false, alreadyIssued: false, keyCollision: true, detail: text };
  }

  return { ok: false, alreadyIssued: false, keyCollision: false, detail: text };
}

Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    console.error("stripe-webhook: missing SUPABASE_URL or service role key");
    return json({ error: "Webhook is not configured" }, 500);
  }

  // The raw body must be used verbatim: re-serialising JSON changes the bytes
  // and the signature would no longer match.
  const rawBody = await request.text();
  const signatureHeader = request.headers.get("Stripe-Signature") ?? "";

  const verdict = await verifyStripeSignature(rawBody, signatureHeader, WEBHOOK_SECRET);
  if (!verdict.ok) {
    console.error("stripe-webhook: signature rejected:", verdict.reason);
    // 400 (not 401/500): a request we can never verify should not be retried.
    return json({ error: "Invalid signature", reason: verdict.reason }, 400);
  }

  let event: Record<string, unknown>;
  try {
    event = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const eventType = typeof event.type === "string" ? event.type : "";

  if (!ISSUE_EVENTS.has(eventType)) {
    // Acknowledge everything else so Stripe stops sending it.
    return json({ received: true, ignored: eventType }, 200);
  }

  const data = event.data as { object?: Record<string, unknown> } | undefined;
  const session = data?.object ?? {};

  if (!isPaidSession(session.payment_status)) {
    // e.g. checkout.session.completed with payment_status "unpaid" for delayed
    // payment methods. The async_payment_succeeded event issues the key later.
    return json({ received: true, ignored: "unpaid", payment_status: session.payment_status }, 200);
  }

  const sessionId = typeof session.id === "string" ? session.id : "";
  if (!sessionId) {
    return json({ error: "Checkout session has no id" }, 400);
  }

  const customerDetails = session.customer_details as { email?: unknown } | undefined;
  const rawEmail = customerDetails?.email ?? session.customer_email;
  const email = typeof rawEmail === "string" && rawEmail.length <= 320 ? rawEmail : null;

  for (let attempt = 0; attempt < MAX_KEY_ATTEMPTS; attempt++) {
    const outcome = await insertLicense(generateLicenseKey(), sessionId, email);

    if (outcome.ok) {
      console.log(
        `stripe-webhook: ${outcome.alreadyIssued ? "already issued" : "issued"} key for ${sessionId}`,
      );
      return json(
        { received: true, issued: !outcome.alreadyIssued, already_issued: outcome.alreadyIssued },
        200,
      );
    }

    if (!outcome.keyCollision) {
      // Real failure (permissions, missing column, network). Return 500 so
      // Stripe retries and the buyer still gets a key once this is fixed.
      console.error("stripe-webhook: insert failed", outcome.detail);
      return json({ error: "Could not issue a license key" }, 500);
    }

    console.warn("stripe-webhook: key collision, retrying", outcome.detail);
  }

  console.error("stripe-webhook: exhausted key attempts for", sessionId);
  return json({ error: "Could not allocate a unique license key" }, 500);
});
