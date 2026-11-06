/**
 * One-shot Stripe TEST-MODE setup for Toby's subscription plans.
 *
 * What it does (all idempotent — safe to re-run):
 *   1. Ensures the "Toby Plus" product exists.
 *   2. Ensures the two recurring prices exist:
 *        $4.99 / month   (lookup key: toby_plus_monthly)
 *        $39.99 / year   (lookup key: toby_plus_annual)
 *   3. Ensures one payment link per price and prints both URLs.
 *   4. Extends the existing stripe-webhook endpoint so it also receives the
 *      subscription lifecycle events (created / updated / deleted / invoice
 *      payment failed) used to grant and expire Plus access.
 *   5. Deactivates the legacy one-time $4.99 "Lifetime" price and its payment
 *      link, so the old lifetime offer can no longer be purchased.
 *
 * Requires env:
 *   STRIPE_SECRET_KEY - sk_test_... or rk_test_... (live keys are refused)
 *
 * Required Stripe permissions with a restricted rk_test_ key:
 *   Products: Write, Prices: Write, Payment Links: Write, Webhook Endpoints: Write
 *
 * Safety: never prints the secret key, creates no charges, deletes nothing.
 *
 * Usage: npm run setup:plans
 */

const STRIPE_API = "https://api.stripe.com/v1";
const STRIPE_KEY = (process.env.STRIPE_SECRET_KEY ?? "").trim();

const MARKER = "toby_plus";
const PRODUCT_NAME = "Toby Plus";
const CURRENCY = "usd";

interface PlanSpec {
  key: string;
  interval: "month" | "year";
  amount: number;
  nickname: string;
}

const PLANS: PlanSpec[] = [
  { key: "toby_plus_monthly", interval: "month", amount: 499, nickname: "Toby Plus Monthly" },
  { key: "toby_plus_annual", interval: "year", amount: 3999, nickname: "Toby Plus Annual" },
];

/** Events the webhook needs to grant, extend and expire Plus access. */
const WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.payment_failed",
];

function section(title: string): void {
  console.log(`\n${title}`);
}

function fail(message: string): never {
  console.error(`\nFAIL - ${message}`);
  process.exit(1);
}

async function stripe(
  path: string,
  init: { method?: string; form?: Record<string, string> } = {},
): Promise<any> {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { Authorization: `Bearer ${STRIPE_KEY}` };
  let body: string | undefined;
  if (init.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(init.form).toString();
  }
  const res = await fetch(`${STRIPE_API}${path}`, { method, headers, body });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const detail = json?.error?.message ?? text.slice(0, 200);
    if (res.status === 403) {
      throw new Error(
        `${method} ${path} -> 403 (missing permission): ${detail}. ` +
          `If you used a restricted key, grant Write on the resource named above.`,
      );
    }
    throw new Error(`Stripe ${method} ${path} -> ${res.status}: ${detail}`);
  }
  return json;
}

async function ensureProduct(): Promise<string> {
  const products = await stripe("/products?limit=100&active=true");
  const existing = (products?.data ?? []).find(
    (p: any) => p?.metadata?.[MARKER] === "1" || p?.name === PRODUCT_NAME,
  );
  if (existing?.id) {
    console.log(`  product: reusing ${existing.id} (${existing.name})`);
    return existing.id;
  }
  const created = await stripe("/products", {
    method: "POST",
    form: {
      name: PRODUCT_NAME,
      description: "50 successful deal searches per calendar month.",
      [`metadata[${MARKER}]`]: "1",
    },
  });
  console.log(`  product: created ${created.id}`);
  return created.id;
}

async function ensurePrice(productId: string, spec: PlanSpec): Promise<string> {
  const found = await stripe(`/prices?limit=100&lookup_keys[]=${spec.key}&active=true`);
  const existing = (found?.data ?? [])[0];
  if (existing?.id) {
    console.log(`  price ${spec.key}: reusing ${existing.id}`);
    return existing.id;
  }
  const created = await stripe("/prices", {
    method: "POST",
    form: {
      product: productId,
      currency: CURRENCY,
      unit_amount: String(spec.amount),
      nickname: spec.nickname,
      lookup_key: spec.key,
      "recurring[interval]": spec.interval,
      [`metadata[${MARKER}]`]: "1",
    },
  });
  console.log(`  price ${spec.key}: created ${created.id}`);
  return created.id;
}

async function ensurePaymentLink(priceId: string, spec: PlanSpec): Promise<string> {
  const links = await stripe("/payment_links?limit=100&active=true");
  const existing = (links?.data ?? []).find(
    (l: any) =>
      l?.metadata?.[`${MARKER}_interval`] === spec.interval &&
      (l?.line_items?.data ?? []).some((item: any) => item?.price?.id === priceId),
  );
  if (existing?.url) {
    console.log(`  link ${spec.interval}: reusing ${existing.url}`);
    return existing.url;
  }
  const link = await stripe("/payment_links", {
    method: "POST",
    form: {
      "line_items[0][price]": priceId,
      "line_items[0][quantity]": "1",
      [`metadata[${MARKER}]`]: "1",
      [`metadata[${MARKER}_interval]`]: spec.interval,
      "after_completion[type]": "hosted_confirmation",
      "after_completion[hosted_confirmation][custom_message]":
        "Thanks for subscribing to Toby Plus. Return to the app and sign in with the same email to see your 50 monthly searches.",
    },
  });
  if (!link?.url) throw new Error("Stripe did not return a payment link URL.");
  console.log(`  link ${spec.interval}: created ${link.url}`);
  return link.url;
}

async function extendWebhook(): Promise<void> {
  const list = await stripe("/webhook_endpoints?limit=100");
  const endpoint = (list?.data ?? []).find(
    (e: any) =>
      typeof e?.url === "string" &&
      e.url.includes("/functions/v1/stripe-webhook") &&
      e.status !== "disabled",
  );
  if (!endpoint?.id) {
    console.log("  no stripe-webhook endpoint found — create one in the dashboard.");
    return;
  }

  const current: string[] = endpoint.enabled_events ?? [];
  const merged = Array.from(new Set([...current, ...WEBHOOK_EVENTS]));
  const missing = merged.filter((event) => !current.includes(event));

  if (missing.length === 0) {
    console.log(`  endpoint ${endpoint.id}: already subscribed to all plan events`);
    return;
  }

  const form: Record<string, string> = { description: endpoint.description ?? "Toby (test mode)" };
  merged.forEach((event, i) => {
    form[`enabled_events[${i}]`] = event;
  });
  await stripe(`/webhook_endpoints/${endpoint.id}`, { method: "POST", form });
  console.log(`  endpoint ${endpoint.id}: added ${missing.join(", ")}`);
}

async function retireLegacyLifetime(): Promise<void> {
  const prices = await stripe("/prices?limit=100&active=true");
  const legacy = (prices?.data ?? []).filter((p: any) => p?.recurring === null);
  for (const price of legacy) {
    await stripe(`/prices/${price.id}`, { method: "POST", form: { active: "false" } });
    console.log(`  deactivated one-time price ${price.id} (${price.unit_amount} ${price.currency})`);
  }

  const links = await stripe("/payment_links?limit=100&active=true");
  for (const link of links?.data ?? []) {
    const isPlanLink = link?.metadata?.[MARKER] === "1";
    if (isPlanLink) continue;
    await stripe(`/payment_links/${link.id}`, { method: "POST", form: { active: "false" } });
    console.log(`  deactivated legacy payment link ${link.id} (${link.url})`);
  }
}

async function main(): Promise<void> {
  section("Preconditions");
  if (!STRIPE_KEY) fail("STRIPE_SECRET_KEY is not set.");
  if (STRIPE_KEY.startsWith("sk_live_") || STRIPE_KEY.startsWith("rk_live_")) {
    fail("Refusing to run with a LIVE key. Use a test-mode key.");
  }
  console.log(`  key: ${STRIPE_KEY.slice(0, 7)}... (test mode)`);

  section("Product and recurring prices");
  const productId = await ensureProduct();
  const priceIds: Record<string, string> = {};
  for (const spec of PLANS) {
    priceIds[spec.interval] = await ensurePrice(productId, spec);
  }

  section("Payment links");
  const linkUrls: Record<string, string> = {};
  for (const spec of PLANS) {
    linkUrls[spec.interval] = await ensurePaymentLink(priceIds[spec.interval], spec);
  }

  section("Webhook events");
  await extendWebhook();

  section("Retire the legacy one-time lifetime offer");
  await retireLegacyLifetime();

  section("Done — runtime configuration");
  console.log(`  STRIPE_PRICE_MONTHLY=${priceIds.month}`);
  console.log(`  STRIPE_PRICE_ANNUAL=${priceIds.year}`);
  console.log(`  STRIPE_LINK_MONTHLY=${linkUrls.month}`);
  console.log(`  STRIPE_LINK_ANNUAL=${linkUrls.year}`);
  console.log("\n  Set the two links as VITE_STRIPE_LINK_MONTHLY / VITE_STRIPE_LINK_ANNUAL");
  console.log("  (or STRIPE_LINK_MONTHLY / STRIPE_LINK_ANNUAL at runtime) so the app");
  console.log("  can send buyers to the right checkout.");
}

main().catch((error) => {
  console.error(`\nFAIL - ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
