import { createClient } from "npm:@supabase/supabase-js@2";
import { jsonResponse, resolveCors } from "../_shared/cors.ts";
import { isBlockingSubscription } from "../_shared/billing.ts";
import {
  CHECKOUT_LEASE_SECONDS,
  createTobyCheckout,
  type ClaimResult,
} from "../_shared/checkout.ts";

Deno.serve(async (req: Request) => {
  const cors = resolveCors(req);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405, cors);

  const origin = req.headers.get("Origin");
  if (origin && !cors["Access-Control-Allow-Origin"]) return jsonResponse({ error: "Origin not allowed." }, 403, cors);

  const requestBody = await req.json().catch(() => ({}));
  const requestedInterval = requestBody?.interval;
  if (requestedInterval !== undefined && requestedInterval !== "month" && requestedInterval !== "year") {
    return jsonResponse({ error: "Choose monthly or annual billing." }, 400, cors);
  }
  const interval = requestedInterval === "year" ? "year" : "month";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const stripeKey = Deno.env.get("STRIPE_SECRET_KEY") || "";
  const monthlyLookupKey = (Deno.env.get("STRIPE_PRICE_MONTHLY_LOOKUP_KEY") || Deno.env.get("STRIPE_PRICE_LOOKUP_KEY") || "toby_plus_monthly").trim();
  const annualLookupKey = (Deno.env.get("STRIPE_PRICE_ANNUAL_LOOKUP_KEY") || "toby_plus_annual").trim();
  const lookupKey = interval === "year" ? annualLookupKey : monthlyLookupKey;
  const expectedAmount = interval === "year" ? 5999 : 799;
  const appUrl = (Deno.env.get("TOBY_APP_URL") || "").replace(/\/+$/, "");
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();

  if (!supabaseUrl || !anonKey || !serviceKey || !stripeKey || !lookupKey || !appUrl) {
    return jsonResponse({ error: "Toby Plus checkout is not configured yet." }, 503, cors);
  }
  if (!token) return jsonResponse({ error: "Please sign in before subscribing." }, 401, cors);

  const authClient = createClient(supabaseUrl, anonKey);
  const { data, error } = await authClient.auth.getUser(token);
  if (error || !data.user) return jsonResponse({ error: "Your session expired. Please sign in again." }, 401, cors);
  const userId = data.user.id;

  const admin = createClient(supabaseUrl, serviceKey);
  const { data: profile, error: profileError } = await admin.from("profiles").select("first_name,last_name,city,state").eq("id", userId).maybeSingle();
  if (profileError || !profile || !profile.first_name?.trim() || !profile.last_name?.trim() || !profile.city?.trim() || !profile.state?.trim()) {
    return jsonResponse({ error: "Complete your Toby profile before subscribing." }, 409, cors);
  }

  // Never create a second recurring subscription for an account that already
  // has paid access. The browser's paywall state is not an authorization check.
  const { data: existingSubscription, error: subscriptionError } = await admin
    .from("subscriptions")
    .select("plan,status,current_period_end,stripe_customer_id,stripe_subscription_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (subscriptionError) {
    console.error("Toby subscription lookup failed", subscriptionError.message);
    return jsonResponse({ error: "Subscription status is temporarily unavailable. Please try again." }, 503, cors);
  }

  const currentPeriodEnd = existingSubscription?.current_period_end
    ? Date.parse(existingSubscription.current_period_end)
    : null;
  // Block every status that means a subscription already exists — including
  // past_due/incomplete/unpaid/paused. Those customers fix payment in the portal.
  if (isBlockingSubscription(existingSubscription?.status, currentPeriodEnd)) {
    return jsonResponse(
      { error: "A Toby Plus subscription already exists for this account. Use Manage subscription in Toby to update payment or cancel it before subscribing again." },
      409,
      cors,
    );
  }

  const knownCustomerId = typeof existingSubscription?.stripe_customer_id === "string" &&
      existingSubscription.stripe_customer_id.startsWith("cus_")
    ? existingSubscription.stripe_customer_id
    : null;

  // From here the shared orchestration claims the per-user reservation lease
  // atomically before any Stripe call, so concurrent monthly+annual (or
  // abandoned-session-then-annual) attempts cannot both create a payable
  // session. See _shared/checkout.ts and the checkout_reservations migration.
  const result = await createTobyCheckout({
    userId,
    email: data.user.email ?? null,
    interval,
    appUrl,
    stripeKey,
    lookupKey,
    expectedAmountCents: expectedAmount,
    knownCustomerId,
    claim: async (): Promise<ClaimResult | null> => {
      const { data: rows, error: claimError } = await admin.rpc(
        "claim_checkout_reservation",
        {
          p_user_id: userId,
          p_billing_interval: interval,
          p_lease_seconds: CHECKOUT_LEASE_SECONDS,
        },
      );
      const row = Array.isArray(rows) ? rows[0] : null;
      if (claimError || !row?.reservation_id) {
        console.error("Toby checkout reservation claim failed", claimError?.message);
        return null;
      }
      return {
        claimed: row.claimed === true,
        reservation: {
          reservationId: row.reservation_id,
          billingInterval: row.billing_interval === "year" ? "year" : "month",
          status: typeof row.status === "string" ? row.status : "claimed",
          stripeCustomerId: row.stripe_customer_id ?? null,
          stripeSessionId: row.stripe_session_id ?? null,
          expiresAtMs: Date.parse(row.expires_at),
        },
      };
    },
    release: async (reservationId) => {
      await admin
        .from("checkout_reservations")
        .delete()
        .eq("user_id", userId)
        .eq("reservation_id", reservationId);
    },
    recordCustomer: async (reservationId, customerId) => {
      await admin
        .from("checkout_reservations")
        .update({ stripe_customer_id: customerId, updated_at: new Date().toISOString() })
        .eq("user_id", userId)
        .eq("reservation_id", reservationId);
      // Persist the customer on the subscriptions row (customer id only;
      // plan/status are the webhook's to write) so the portal and later
      // checkouts reuse this one customer instead of minting another.
      const { error: persistError } = await admin
        .from("subscriptions")
        .upsert(
          { user_id: userId, stripe_customer_id: customerId },
          { onConflict: "user_id" },
        );
      if (persistError) throw new Error(persistError.message);
    },
    recordSession: async (reservationId, sessionId, customerId) => {
      const { error: recordError } = await admin
        .from("checkout_reservations")
        .update({
          status: "session_created",
          stripe_session_id: sessionId,
          stripe_customer_id: customerId,
          updated_at: new Date().toISOString(),
        })
        .eq("user_id", userId)
        .eq("reservation_id", reservationId);
      if (recordError) throw new Error(recordError.message);
    },
    extendLease: async (reservationId, expiresAtMs) => {
      const { data: updated, error: extendError } = await admin
        .from("checkout_reservations")
        .update({
          expires_at: new Date(expiresAtMs).toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("user_id", userId)
        .eq("reservation_id", reservationId)
        .select("reservation_id");
      return !extendError && Array.isArray(updated) && updated.length === 1;
    },
    logError: (message, detail) => console.error(message, detail ?? ""),
  });

  return jsonResponse(result.body, result.status, cors);
});
