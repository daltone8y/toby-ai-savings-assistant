import { createClient } from "npm:@supabase/supabase-js@2";
import { jsonResponse, resolveCors } from "../_shared/cors.ts";
import { checkoutIdempotencyKey, isBlockingSubscription } from "../_shared/billing.ts";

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

  const admin = createClient(supabaseUrl, serviceKey);
  const { data: profile, error: profileError } = await admin.from("profiles").select("first_name,last_name,city,state").eq("id", data.user.id).maybeSingle();
  if (profileError || !profile || !profile.first_name?.trim() || !profile.last_name?.trim() || !profile.city?.trim() || !profile.state?.trim()) {
    return jsonResponse({ error: "Complete your Toby profile before subscribing." }, 409, cors);
  }

  // Never create a second recurring subscription for an account that already
  // has paid access. The browser's paywall state is not an authorization check.
  const { data: existingSubscription, error: subscriptionError } = await admin
    .from("subscriptions")
    .select("plan,status,current_period_end,stripe_customer_id,stripe_subscription_id")
    .eq("user_id", data.user.id)
    .maybeSingle();
  if (subscriptionError) {
    console.error("Toby subscription lookup failed", subscriptionError.message);
    return jsonResponse({ error: "Subscription status is temporarily unavailable. Please try again." }, 503, cors);
  }

  const currentPeriodEnd = existingSubscription?.current_period_end
    ? Date.parse(existingSubscription.current_period_end)
    : null;
  // Block every status that means a subscription already exists — including
  // past_due/incomplete/unpaid/paused, which previously slipped through and
  // could create a duplicate. Those customers fix payment in the portal.
  if (isBlockingSubscription(existingSubscription?.status, currentPeriodEnd)) {
    return jsonResponse(
      { error: "A Toby Plus subscription already exists for this account. Use Manage subscription in Toby to update payment or cancel it before subscribing again." },
      409,
      cors,
    );
  }

  // Server-side Stripe lookup: the DB row can be stale or missing (e.g. the
  // webhook has not landed), so check Stripe itself before creating anything.
  // Reuse the known customer, or one found by email whose subscription is
  // tagged with this user id, instead of minting a new customer each time.
  const stripeHeaders = { Authorization: `Bearer ${stripeKey}` };
  let customerId = typeof existingSubscription?.stripe_customer_id === "string" &&
      existingSubscription.stripe_customer_id.startsWith("cus_")
    ? existingSubscription.stripe_customer_id
    : null;
  const candidateCustomers = new Set<string>(customerId ? [customerId] : []);
  if (data.user.email) {
    const searchUrl = new URL("https://api.stripe.com/v1/customers");
    searchUrl.searchParams.set("email", data.user.email);
    searchUrl.searchParams.set("limit", "10");
    const searchResponse = await fetch(searchUrl.toString(), { headers: stripeHeaders });
    if (!searchResponse.ok) {
      console.error("Toby Stripe customer lookup failed", searchResponse.status);
      return jsonResponse({ error: "Subscription status is temporarily unavailable. Please try again." }, 503, cors);
    }
    const found = await searchResponse.json().catch(() => ({}));
    for (const customer of Array.isArray(found?.data) ? found.data : []) {
      if (typeof customer?.id === "string") candidateCustomers.add(customer.id);
      if (!customerId && customer?.metadata?.user_id === data.user.id &&
          typeof customer?.id === "string") {
        customerId = customer.id;
      }
    }
  }
  for (const candidate of candidateCustomers) {
    const subsUrl = new URL("https://api.stripe.com/v1/subscriptions");
    subsUrl.searchParams.set("customer", candidate);
    subsUrl.searchParams.set("status", "all");
    subsUrl.searchParams.set("limit", "100");
    const subsResponse = await fetch(subsUrl.toString(), { headers: stripeHeaders });
    if (!subsResponse.ok) {
      console.error("Toby Stripe subscription lookup failed", subsResponse.status);
      return jsonResponse({ error: "Subscription status is temporarily unavailable. Please try again." }, 503, cors);
    }
    const subs = await subsResponse.json().catch(() => ({}));
    for (const sub of Array.isArray(subs?.data) ? subs.data : []) {
      const belongsToUser = candidate === customerId ||
        sub?.metadata?.user_id === data.user.id;
      if (!belongsToUser) continue;
      if (!customerId) customerId = candidate;
      const subEnd = typeof sub?.current_period_end === "number"
        ? sub.current_period_end * 1000
        : (typeof sub?.items?.data?.[0]?.current_period_end === "number"
          ? sub.items.data[0].current_period_end * 1000
          : null);
      if (isBlockingSubscription(sub?.status, subEnd)) {
        return jsonResponse(
          { error: "A Toby Plus subscription already exists for this account. Use Manage subscription in Toby to update payment or cancel it before subscribing again." },
          409,
          cors,
        );
      }
    }
  }

  // Resolve the exact approved recurring price in the current Stripe mode.
  // A stale or incorrectly priced lookup-key match must never be charged.
  const priceUrl = new URL("https://api.stripe.com/v1/prices");
  priceUrl.searchParams.append("lookup_keys[]", lookupKey);
  priceUrl.searchParams.set("active", "true");
  const priceResponse = await fetch(priceUrl.toString(), {
    headers: { Authorization: `Bearer ${stripeKey}` },
  });
  const pricePayload = await priceResponse.json().catch(() => ({}));
  const selectedPrice = Array.isArray(pricePayload?.data)
    ? pricePayload.data.find((price: Record<string, unknown>) =>
        price.active === true &&
        price.lookup_key === lookupKey &&
        price.unit_amount === expectedAmount &&
        price.currency === "usd" &&
        (price.recurring as Record<string, unknown> | undefined)?.interval === interval &&
        (price.recurring as Record<string, unknown> | undefined)?.interval_count === 1 &&
        (price.metadata as Record<string, unknown> | undefined)?.toby_plus === "1"
      )
    : null;

  if (!priceResponse.ok || !selectedPrice?.id) {
    console.error(`Toby Plus ${interval} Stripe price is missing or invalid`, priceResponse.status);
    return jsonResponse({ error: `Toby Plus ${interval === "year" ? "$59.99 annual" : "$7.99 monthly"} checkout is not configured yet. Please try again later.` }, 503, cors);
  }

  const idempotencyKey = checkoutIdempotencyKey(data.user.id, interval);
  const deterministicSuffix = idempotencyKey.replace(/[^a-z]/g, "").slice(-8).padEnd(8, "x");

  const form = new URLSearchParams();
  form.set("mode", "subscription");
  form.set("integration_identifier", `toby_web_checkout_${deterministicSuffix}`);
  form.set("success_url", `${appUrl}/?billing=success`);
  form.set("cancel_url", `${appUrl}/?billing=cancelled`);
  form.set("client_reference_id", data.user.id);
  if (customerId) {
    form.set("customer", customerId);
  } else {
    form.set("customer_email", data.user.email || "");
  }
  form.set("line_items[0][price]", String(selectedPrice.id));
  form.set("line_items[0][quantity]", "1");
  form.set("metadata[user_id]", data.user.id);
  form.set("metadata[billing_interval]", interval);
  form.set("subscription_data[metadata][user_id]", data.user.id);
  form.set("subscription_data[metadata][billing_interval]", interval);
  // Promotion codes stay off: a dashboard promo must not undercut the
  // approved $7.99/$59.99 price (the webhook also rejects other amounts).
  form.set("allow_promotion_codes", "false");

  const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${stripeKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Idempotency-Key": idempotencyKey,
    },
    body: form,
  });
  const checkout = await response.json().catch(() => ({}));
  if (!response.ok || typeof checkout.url !== "string") {
    console.error("Stripe checkout creation failed", response.status, checkout?.error?.type || "unknown");
    return jsonResponse({ error: "Stripe could not start checkout. Please try again later." }, 502, cors);
  }
  return jsonResponse({ url: checkout.url }, 200, cors);
});
