import { createClient } from "npm:@supabase/supabase-js@2";
const PRODUCTION_ORIGINS = [
  "https://toby-ai-savings-assistant.pages.dev",
  "https://tobydiggsdeals.com",
  "https://www.tobydiggsdeals.com",
];
function resolveCors(req: Request): Record<string, string> {
  const configured = (Deno.env.get("ALLOWED_ORIGINS") || "").split(",").map((v) => v.trim().replace(/\/+$/, "")).filter(Boolean);
  const allowed = new Set([...PRODUCTION_ORIGINS, ...configured, "http://localhost:5173", "http://localhost:4173"]);
  const origin = (req.headers.get("Origin") || "").replace(/\/+$/, "");
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
  if (origin && allowed.has(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}
function jsonResponse(body: unknown, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

Deno.serve(async (req: Request) => {
  const cors = resolveCors(req);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405, cors);

  const origin = req.headers.get("Origin");
  if (origin && !cors["Access-Control-Allow-Origin"]) {
    return jsonResponse({ error: "Origin not allowed." }, 403, cors);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const stripeKey = Deno.env.get("STRIPE_SECRET_KEY") || "";
  const appUrl = (Deno.env.get("TOBY_APP_URL") || "").replace(/\/+$/, "");
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();

  if (!supabaseUrl || !anonKey || !serviceKey || !stripeKey || !appUrl) {
    return jsonResponse({ error: "Subscription management is not configured yet." }, 503, cors);
  }
  if (!token) return jsonResponse({ error: "Please sign in before managing your subscription." }, 401, cors);

  const authClient = createClient(supabaseUrl, anonKey);
  const { data: auth, error: authError } = await authClient.auth.getUser(token);
  if (authError || !auth.user) {
    return jsonResponse({ error: "Your session expired. Please sign in again." }, 401, cors);
  }

  const admin = createClient(supabaseUrl, serviceKey);
  const { data: subscription, error: subscriptionError } = await admin
    .from("subscriptions")
    .select("plan,status,stripe_customer_id,current_period_end")
    .eq("user_id", auth.user.id)
    .maybeSingle();

  if (subscriptionError) {
    console.error("Toby customer portal subscription lookup failed", subscriptionError.message);
    return jsonResponse({ error: "Subscription details are temporarily unavailable. Please try again." }, 503, cors);
  }

  const status = String(subscription?.status || "").toLowerCase();
  const periodEnd = subscription?.current_period_end
    ? Date.parse(subscription.current_period_end)
    : Number.NaN;
  const hasCurrentAccess =
    ["active", "trialing", "past_due"].includes(status) ||
    (status === "canceled" && Number.isFinite(periodEnd) && periodEnd > Date.now());
  if (
    subscription?.plan !== "plus" ||
    !hasCurrentAccess ||
    typeof subscription?.stripe_customer_id !== "string" ||
    !subscription.stripe_customer_id.startsWith("cus_")
  ) {
    return jsonResponse({ error: "No active Toby Plus subscription was found for this account." }, 404, cors);
  }

  const form = new URLSearchParams();
  form.set("customer", subscription.stripe_customer_id);
  form.set("return_url", `${appUrl}/`);
  const response = await fetch("https://api.stripe.com/v1/billing_portal/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${stripeKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form,
  });
  const portal = await response.json().catch(() => ({}));
  if (!response.ok || typeof portal?.url !== "string" || !portal.url.startsWith("https://billing.stripe.com/")) {
    console.error("Stripe customer portal session creation failed", response.status, portal?.error?.type || "unknown");
    return jsonResponse({ error: "Stripe could not open subscription management. Please try again later." }, 502, cors);
  }

  return jsonResponse({ url: portal.url }, 200, cors);
});
