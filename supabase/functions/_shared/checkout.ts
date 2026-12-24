/**
 * Toby Plus checkout orchestration, deliberately free of `Deno.serve` and of
 * Supabase client calls so local stateful checks can exercise the exact code
 * the edge function runs, with a fake atomic claim and a fake Stripe.
 *
 * Duplicate-subscription defence, in order:
 *   1. Claim a per-user reservation lease atomically BEFORE any Stripe call
 *      (public.claim_checkout_reservation). Concurrent month+year attempts
 *      cannot both win; the loser gets 409, or the winner's still-open
 *      session URL for a same-interval retry.
 *   2. Under the claim, re-check Stripe for a blocking subscription and for
 *      any already-open Checkout Session on the customer.
 *   3. Resolve or explicitly create the Stripe customer under the claim
 *      (never customer_email, which can mint duplicate customers).
 *   4. Create the session with an idempotency key derived from the
 *      reservation id (interval-independent) and expires_at aligned to the
 *      lease expiry, so an abandoned session dies exactly when the lease
 *      frees the user to start a different checkout.
 *
 * Approved offer (do not change without Eddie's say-so):
 *   Free: 10 searches, no expiry. Plus: $7.99/month or $59.99/year,
 *   50 searches/month. Lookup keys toby_plus_monthly / toby_plus_annual.
 */

import { isBlockingSubscription, type BillingInterval } from "./billing.ts";

export const CHECKOUT_LEASE_SECONDS = 35 * 60;
/** Stripe requires expires_at at least 30 minutes after session creation. */
const MIN_SESSION_LIFETIME_MS = 32 * 60 * 1000;

export interface CheckoutReservation {
  reservationId: string;
  billingInterval: BillingInterval;
  status: string;
  stripeCustomerId: string | null;
  stripeSessionId: string | null;
  expiresAtMs: number;
}

export interface ClaimResult {
  claimed: boolean;
  reservation: CheckoutReservation;
}

export interface CheckoutDeps {
  userId: string;
  email: string | null;
  interval: BillingInterval;
  appUrl: string;
  stripeKey: string;
  lookupKey: string;
  expectedAmountCents: number;
  /** Customer id already stored on the user's subscriptions row, if any. */
  knownCustomerId: string | null;
  /** Atomic claim; null means the claim store was unavailable. */
  claim: () => Promise<ClaimResult | null>;
  /** Delete the lease, only if it is still this reservation. */
  release: (reservationId: string) => Promise<void>;
  /** Best-effort persistence of the resolved customer under the lease. */
  recordCustomer: (reservationId: string, customerId: string) => Promise<void>;
  /** Best-effort persistence of the created session under the lease. */
  recordSession: (
    reservationId: string,
    sessionId: string,
    customerId: string,
  ) => Promise<void>;
  /** Extend our own lease; false means we no longer hold it. */
  extendLease: (reservationId: string, expiresAtMs: number) => Promise<boolean>;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
  logError?: (message: string, detail?: unknown) => void;
}

export interface CheckoutResult {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Idempotency key for session creation, derived from the reservation only.
 * Month and year attempts for one user share the single lease, so they can
 * never mint two sessions; a retry of the winning attempt replays safely.
 */
export function reservationIdempotencyKey(reservationId: string): string {
  return `toby-checkout-${reservationId}`;
}

/** One explicit customer per Toby user, replay-safe across retries. */
export function customerIdempotencyKey(userId: string): string {
  return `toby-customer-${userId}`;
}

const ALREADY_SUBSCRIBED =
  "A Toby Plus subscription already exists for this account. Use Manage subscription in Toby to update payment or cancel it before subscribing again.";
const CHECKOUT_IN_PROGRESS =
  "A Toby Plus checkout is already in progress for this account. Finish or abandon that checkout and try again in a few minutes; starting a second one could create two subscriptions.";
const UNAVAILABLE =
  "Subscription status is temporarily unavailable. Please try again.";

export async function createTobyCheckout(
  deps: CheckoutDeps,
): Promise<CheckoutResult> {
  const doFetch = deps.fetchImpl ?? fetch;
  const now = deps.nowMs ?? Date.now;
  const logError = deps.logError ?? (() => {});
  const stripeHeaders = { Authorization: `Bearer ${deps.stripeKey}` };

  // At most two claim attempts: the second only after releasing a lease
  // whose Stripe session turned out to be already expired.
  for (let attempt = 0; attempt < 2; attempt++) {
    const claim = await deps.claim().catch(() => null);
    if (!claim) return { status: 503, body: { error: UNAVAILABLE } };

    if (!claim.claimed) {
      const existing = claim.reservation;
      if (existing.billingInterval !== deps.interval) {
        return { status: 409, body: { error: CHECKOUT_IN_PROGRESS } };
      }
      if (existing.status === "session_created" && existing.stripeSessionId) {
        const session = await retrieveSession(
          doFetch,
          stripeHeaders,
          existing.stripeSessionId,
        );
        if (session?.status === "open" && typeof session.url === "string") {
          // Same-interval retry: hand back the one open session.
          return { status: 200, body: { url: session.url } };
        }
        if (session?.status === "complete") {
          return { status: 409, body: { error: ALREADY_SUBSCRIBED } };
        }
        if (session?.status === "expired") {
          await deps.release(existing.reservationId).catch(() => {});
          continue;
        }
      }
      return { status: 409, body: { error: CHECKOUT_IN_PROGRESS } };
    }

    const reservation = claim.reservation;
    const release = async () => {
      await deps.release(reservation.reservationId).catch(() => {});
    };
    // Definitive failure before any session could exist: free the user to
    // retry immediately instead of waiting out the lease.
    const failAndRelease = async (
      status: number,
      error: string,
    ): Promise<CheckoutResult> => {
      await release();
      return { status, body: { error } };
    };

    // --- Resolve candidate customers (known id, then email search). -------
    let customerId = deps.knownCustomerId;
    const candidateCustomers = new Set<string>(customerId ? [customerId] : []);
    if (deps.email) {
      const searchUrl = new URL("https://api.stripe.com/v1/customers");
      searchUrl.searchParams.set("email", deps.email);
      searchUrl.searchParams.set("limit", "10");
      let searchResponse: Response;
      try {
        searchResponse = await doFetch(searchUrl.toString(), {
          headers: stripeHeaders,
        });
      } catch {
        return failAndRelease(503, UNAVAILABLE);
      }
      if (!searchResponse.ok) {
        logError("Toby Stripe customer lookup failed", searchResponse.status);
        return failAndRelease(503, UNAVAILABLE);
      }
      const found = await searchResponse.json().catch(() => ({}));
      for (const customer of Array.isArray(found?.data) ? found.data : []) {
        if (typeof customer?.id === "string") candidateCustomers.add(customer.id);
        if (
          !customerId && customer?.metadata?.user_id === deps.userId &&
          typeof customer?.id === "string"
        ) {
          customerId = customer.id;
        }
      }
    }

    // --- Blocking subscription check against Stripe itself. ---------------
    for (const candidate of candidateCustomers) {
      const subsUrl = new URL("https://api.stripe.com/v1/subscriptions");
      subsUrl.searchParams.set("customer", candidate);
      subsUrl.searchParams.set("status", "all");
      subsUrl.searchParams.set("limit", "100");
      let subsResponse: Response;
      try {
        subsResponse = await doFetch(subsUrl.toString(), {
          headers: stripeHeaders,
        });
      } catch {
        return failAndRelease(503, UNAVAILABLE);
      }
      if (!subsResponse.ok) {
        logError("Toby Stripe subscription lookup failed", subsResponse.status);
        return failAndRelease(503, UNAVAILABLE);
      }
      const subs = await subsResponse.json().catch(() => ({}));
      for (const sub of Array.isArray(subs?.data) ? subs.data : []) {
        const belongsToUser = candidate === customerId ||
          sub?.metadata?.user_id === deps.userId;
        if (!belongsToUser) continue;
        if (!customerId) customerId = candidate;
        const subEnd = typeof sub?.current_period_end === "number"
          ? sub.current_period_end * 1000
          : (typeof sub?.items?.data?.[0]?.current_period_end === "number"
            ? sub.items.data[0].current_period_end * 1000
            : null);
        if (isBlockingSubscription(sub?.status, subEnd, now())) {
          return failAndRelease(409, ALREADY_SUBSCRIBED);
        }
      }
    }

    // --- Already-open Checkout Session on the customer. -------------------
    // Covers sessions created before reservations existed (no expires_at,
    // open up to 24h): never stack a second payable session on top.
    if (customerId) {
      const openUrl = new URL("https://api.stripe.com/v1/checkout/sessions");
      openUrl.searchParams.set("customer", customerId);
      openUrl.searchParams.set("status", "open");
      openUrl.searchParams.set("limit", "10");
      let openResponse: Response;
      try {
        openResponse = await doFetch(openUrl.toString(), {
          headers: stripeHeaders,
        });
      } catch {
        return failAndRelease(503, UNAVAILABLE);
      }
      if (!openResponse.ok) {
        logError("Toby Stripe open-session lookup failed", openResponse.status);
        return failAndRelease(503, UNAVAILABLE);
      }
      const open = await openResponse.json().catch(() => ({}));
      for (const session of Array.isArray(open?.data) ? open.data : []) {
        if (session?.mode !== "subscription") continue;
        const ours = session?.client_reference_id === deps.userId ||
          session?.metadata?.user_id === deps.userId ||
          candidateCustomers.has(customerId);
        if (!ours) continue;
        const sessionInterval = session?.metadata?.billing_interval;
        const sessionExpiresMs = typeof session?.expires_at === "number"
          ? session.expires_at * 1000
          : null;
        // Adopt a same-interval open session only if it dies no later than
        // our lease; otherwise it must remain the blocker until it expires.
        if (
          sessionInterval === deps.interval &&
          typeof session?.url === "string" &&
          typeof session?.id === "string" &&
          sessionExpiresMs !== null &&
          sessionExpiresMs <= reservation.expiresAtMs
        ) {
          await deps
            .recordSession(reservation.reservationId, session.id, customerId)
            .catch(() => {});
          return { status: 200, body: { url: session.url } };
        }
        return failAndRelease(409, CHECKOUT_IN_PROGRESS);
      }
    }

    // --- Resolve the exact approved recurring price. ----------------------
    const priceUrl = new URL("https://api.stripe.com/v1/prices");
    priceUrl.searchParams.append("lookup_keys[]", deps.lookupKey);
    priceUrl.searchParams.set("active", "true");
    let priceResponse: Response;
    try {
      priceResponse = await doFetch(priceUrl.toString(), {
        headers: stripeHeaders,
      });
    } catch {
      return failAndRelease(503, UNAVAILABLE);
    }
    const pricePayload = await priceResponse.json().catch(() => ({}));
    const selectedPrice = Array.isArray(pricePayload?.data)
      ? pricePayload.data.find((price: Record<string, unknown>) =>
        price.active === true &&
        price.lookup_key === deps.lookupKey &&
        price.unit_amount === deps.expectedAmountCents &&
        price.currency === "usd" &&
        (price.recurring as Record<string, unknown> | undefined)?.interval ===
          deps.interval &&
        (price.recurring as Record<string, unknown> | undefined)
            ?.interval_count === 1 &&
        (price.metadata as Record<string, unknown> | undefined)?.toby_plus ===
          "1"
      )
      : null;
    if (!priceResponse.ok || !selectedPrice?.id) {
      logError(
        `Toby Plus ${deps.interval} Stripe price is missing or invalid`,
        priceResponse.status,
      );
      return failAndRelease(
        503,
        `Toby Plus ${deps.interval === "year" ? "$59.99 annual" : "$7.99 monthly"} checkout is not configured yet. Please try again later.`,
      );
    }

    // --- Explicit customer under the claim (never customer_email). --------
    if (!customerId) {
      const customerForm = new URLSearchParams();
      if (deps.email) customerForm.set("email", deps.email);
      customerForm.set("metadata[user_id]", deps.userId);
      customerForm.set("description", "Toby Plus subscriber");
      let customerResponse: Response;
      try {
        customerResponse = await doFetch("https://api.stripe.com/v1/customers", {
          method: "POST",
          headers: {
            ...stripeHeaders,
            "Content-Type": "application/x-www-form-urlencoded",
            "Idempotency-Key": customerIdempotencyKey(deps.userId),
          },
          body: customerForm,
        });
      } catch {
        // A customer may exist now, but no session does; the next attempt
        // finds it by email + metadata, so releasing is safe.
        return failAndRelease(502, "Stripe could not start checkout. Please try again later.");
      }
      const customer = await customerResponse.json().catch(() => ({}));
      if (!customerResponse.ok || typeof customer?.id !== "string") {
        logError("Stripe customer creation failed", customerResponse.status);
        return failAndRelease(502, "Stripe could not start checkout. Please try again later.");
      }
      customerId = customer.id;
    }
    await deps
      .recordCustomer(reservation.reservationId, customerId)
      .catch((error) => logError("Toby checkout customer record failed", error));

    // --- Align session expiry to the lease. -------------------------------
    let expiresAtMs = reservation.expiresAtMs;
    if (expiresAtMs - now() < MIN_SESSION_LIFETIME_MS) {
      expiresAtMs = now() + CHECKOUT_LEASE_SECONDS * 1000;
      const extended = await deps
        .extendLease(reservation.reservationId, expiresAtMs)
        .catch(() => false);
      if (!extended) {
        return { status: 409, body: { error: CHECKOUT_IN_PROGRESS } };
      }
    }

    const idempotencyKey = reservationIdempotencyKey(reservation.reservationId);
    const deterministicSuffix = reservation.reservationId
      .replace(/[^a-z]/g, "")
      .slice(-8)
      .padEnd(8, "x");

    const form = new URLSearchParams();
    form.set("mode", "subscription");
    form.set("integration_identifier", `toby_web_checkout_${deterministicSuffix}`);
    form.set("success_url", `${deps.appUrl}/?billing=success`);
    form.set("cancel_url", `${deps.appUrl}/?billing=cancelled`);
    form.set("client_reference_id", deps.userId);
    form.set("customer", customerId);
    form.set("expires_at", String(Math.floor(expiresAtMs / 1000)));
    form.set("line_items[0][price]", String(selectedPrice.id));
    form.set("line_items[0][quantity]", "1");
    form.set("metadata[user_id]", deps.userId);
    form.set("metadata[billing_interval]", deps.interval);
    form.set("metadata[reservation_id]", reservation.reservationId);
    form.set("subscription_data[metadata][user_id]", deps.userId);
    form.set("subscription_data[metadata][billing_interval]", deps.interval);
    form.set("subscription_data[metadata][reservation_id]", reservation.reservationId);
    // Promotion codes stay off: a dashboard promo must not undercut the
    // approved $7.99/$59.99 price (the webhook also rejects other amounts).
    form.set("allow_promotion_codes", "false");

    let response: Response;
    try {
      response = await doFetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: {
          ...stripeHeaders,
          "Content-Type": "application/x-www-form-urlencoded",
          "Idempotency-Key": idempotencyKey,
        },
        body: form,
      });
    } catch {
      // Ambiguous: the session may exist. Keep the lease; it and the
      // session expire together, then a fresh checkout is safe.
      logError("Stripe checkout creation outcome unknown; lease kept");
      return {
        status: 502,
        body: { error: "Stripe could not start checkout. Please try again later." },
      };
    }
    const checkout = await response.json().catch(() => ({}));
    if (!response.ok || typeof checkout.url !== "string" || typeof checkout.id !== "string") {
      logError(
        "Stripe checkout creation failed",
        `${response.status} ${checkout?.error?.type || "unknown"}`,
      );
      if (response.status >= 500) {
        // Ambiguous server-side failure: keep the lease as above.
        return {
          status: 502,
          body: { error: "Stripe could not start checkout. Please try again later." },
        };
      }
      return failAndRelease(502, "Stripe could not start checkout. Please try again later.");
    }

    await deps
      .recordSession(reservation.reservationId, checkout.id, customerId)
      .catch((error) => logError("Toby checkout session record failed", error));
    return { status: 200, body: { url: checkout.url } };
  }

  return { status: 409, body: { error: CHECKOUT_IN_PROGRESS } };
}

async function retrieveSession(
  doFetch: typeof fetch,
  headers: Record<string, string>,
  sessionId: string,
): Promise<Record<string, unknown> | null> {
  try {
    const response = await doFetch(
      `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
      { headers },
    );
    if (!response.ok) return null;
    return await response.json().catch(() => null);
  } catch {
    return null;
  }
}
