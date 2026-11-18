import { createClient } from "npm:@supabase/supabase-js@2";
import { jsonResponse, resolveCors } from "../_shared/cors.ts";

Deno.serve(async (req: Request) => {
  const cors = resolveCors(req);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405, cors);

  const origin = req.headers.get("Origin");
  if (origin && !cors["Access-Control-Allow-Origin"]) return jsonResponse({ error: "Origin not allowed." }, 403, cors);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const stripeKey = Deno.env.get("STRIPE_SECRET_KEY") || "";
  const monthlyPriceId = Deno.env.get("STRIPE_PRICE_MONTHLY") || "";
  const annualPriceId = Deno.env.get("STRIPE_PRICE_ANNUAL") || "";
  const appUrl = (Deno.env.get("TOBY_APP_URL") || "").replace(/\/+$/, "");
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();

  if (!supabaseUrl || !anonKey || !serviceKey || !stripeKey || !monthlyPriceId || !annualPriceId || !appUrl) {
    return jsonResponse({ error: "Toby Plus checkout is not fully configured yet." }, 503, cors);
  }
  let requestedInterval: "month" | "year" = "year";
  try {
    const body = await req.json();
    if (body?.interval === "month" || body?.interval === "year") requestedInterval = body.interval;
  } catch {
    // Default to the promoted annual offer for older app versions.
  }
  const priceId = requestedInterval === "year" ? annualPriceId : monthlyPriceId;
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
    .select("plan,status,current_period_end")
    .eq("user_id", data.user.id)
    .maybeSingle();
  if (subscriptionError) {
    console.error("Toby subscription lookup failed", subscriptionError.message);
    return jsonResponse({ error: "Subscription status is temporarily unavailable. Please try again." }, 503, cors);
  }

  const currentPeriodEnd = existingSubscription?.current_period_end
    ? Date.parse(existingSubscription.current_period_end)
    : Number.NaN;
  const status = (existingSubscription?.status || "").toLowerCase();
  const alreadyHasPaidAccess =
    existingSubscription?.plan === "plus" &&
    ["active", "trialing", "canceled"].includes(status) &&
    Number.isFinite(currentPeriodEnd) &&
    currentPeriodEnd > Date.now();

  if (alreadyHasPaidAccess) {
    return jsonResponse(
      { error: "Your Toby Plus subscription is already active. Refresh Toby to see your monthly search allowance." },
      409,
      cors,
    );
  }

  const form = new URLSearchParams();
  form.set("mode", "subscription");
  form.set("success_url", `${appUrl}/?billing=success`);
  form.set("cancel_url", `${appUrl}/?billing=cancelled`);
  form.set("client_reference_id", data.user.id);
  form.set("customer_email", data.user.email || "");
  form.set("line_items[0][price]", priceId);
  form.set("line_items[0][quantity]", "1");
  form.set("metadata[user_id]", data.user.id);
  form.set("metadata[billing_interval]", requestedInterval);
  form.set("metadata[annual_promo]", requestedInterval === "year" ? "true" : "false");
  form.set("subscription_data[metadata][user_id]", data.user.id);
  form.set("subscription_data[metadata][billing_interval]", requestedInterval);
  form.set("subscription_data[metadata][annual_promo]", requestedInterval === "year" ? "true" : "false");
  form.set("allow_promotion_codes", "true");

  const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: { Authorization: `Bearer ${stripeKey}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
  });
  const checkout = await response.json().catch(() => ({}));
  if (!response.ok || typeof checkout.url !== "string") {
    console.error("Stripe checkout creation failed", response.status, checkout?.error?.type || "unknown");
    return jsonResponse({ error: "Stripe could not start checkout. Please try again later." }, 502, cors);
  }
  return jsonResponse({ url: checkout.url }, 200, cors);
});
