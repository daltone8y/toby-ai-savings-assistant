/**
 * Core Stripe webhook logic, deliberately free of `Deno.serve`.
 *
 * `index.ts` is a thin wrapper around `handleStripeWebhook`, which keeps the
 * decision logic pure and lets a local Node script exercise the real code path
 * (valid signature -> row inserted into license_keys) with a stubbed fetch
 * instead of a live database.
 */

import { generateLicenseKey, isPaidSession, verifyStripeSignature } from "./stripe.ts";

/** Events after which money has actually been captured. */
export const ISSUE_EVENTS: ReadonlySet<string> = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
]);

const MAX_KEY_ATTEMPTS = 5;
const MAX_REDEMPTIONS = 25;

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

function failure(message: string, status: number): WebhookResult {
  return { status, body: { error: message } };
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

  const eventType = typeof event.type === "string" ? event.type : "";

  if (!ISSUE_EVENTS.has(eventType)) {
    // Acknowledge everything else so Stripe stops resending it.
    return { status: 200, body: { received: true, ignored: eventType } };
  }

  const data = event.data as { object?: Record<string, unknown> } | undefined;
  const session = data?.object ?? {};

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
