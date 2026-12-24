/**
 * One-shot Stripe TEST-MODE setup for Toby's subscription plans.
 *
 * What it does (all idempotent — safe to re-run):
 *   1. Ensures the "Toby Plus" product exists.
 *   2. Ensures the $7.99/month (lookup key toby_plus_monthly) and
 *      $59.99/year (lookup key toby_plus_annual) Toby Plus recurring
 *      prices exist. Free is 10 searches with no expiry; Plus is
 *      50 searches/month.
 *   3. Extends the existing stripe-webhook endpoint with every event the
 *      handler acts on, including charge.refunded and charge.dispute.*.
 *
 * This script does not create payment links or deactivate existing prices or
 * links. Checkout resolves prices by lookup key server-side; there is no
 * STRIPE_PRICE_MONTHLY price-ID secret to copy. Live-mode setup is a
 * deliberate dashboard task after test-mode E2E passes — this script
 * refuses live keys.
 *
 * Requires env:
 *   STRIPE_SECRET_KEY - sk_test_... or rk_test_... (live keys are refused)
 *
 * Required Stripe permissions with a restricted rk_test_ key:
 *   Products: Write, Prices: Write, Webhook Endpoints: Write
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
  {
    key: "toby_plus_monthly",
    interval: "month",
    amount: 799,
    nickname: "Toby Plus Monthly",
  },
  {
    key: "toby_plus_annual",
    interval: "year",
    amount: 5999,
    nickname: "Toby Plus Annual",
  },
];

/** Events the webhook needs to grant, extend and expire Plus access. */
const WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "charge.refunded",
  "charge.dispute.created",
  "charge.dispute.closed",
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
  const existingPrices = found?.data ?? [];
  const matching = existingPrices.find(
    (price: any) => price?.unit_amount === spec.amount &&
      price?.recurring?.interval === spec.interval &&
      price?.recurring?.interval_count === 1 &&
      price?.product === productId &&
      price?.metadata?.[MARKER] === "1",
  );
  if (matching?.id) {
    console.log(`  price ${spec.key}: reusing matching ${matching.id}`);
    return matching.id;
  }

  // If the lookup key currently points at an older price, transfer the key
  // to the new price. Existing subscribers keep their original price; only
  // future checkouts use the new amount.
  const form: Record<string, string> = {
    product: productId,
    currency: CURRENCY,
    unit_amount: String(spec.amount),
    nickname: spec.nickname,
    "recurring[interval]": spec.interval,
    [`metadata[${MARKER}]`]: "1",
  };
  if (existingPrices.length > 0) form.transfer_lookup_key = "true";
  else form.lookup_key = spec.key;

  const created = await stripe("/prices", { method: "POST", form });
  console.log(`  price ${spec.key}: created ${created.id}`);
  return created.id;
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

async function main(): Promise<void> {
  section("Preconditions");
  if (!STRIPE_KEY) fail("STRIPE_SECRET_KEY is not set.");
  if (STRIPE_KEY.startsWith("sk_live_") || STRIPE_KEY.startsWith("rk_live_")) {
    fail("Refusing to run with a LIVE key. Use a test-mode key.");
  }
  if (!/^(sk|rk)_test_/.test(STRIPE_KEY)) {
    fail("STRIPE_SECRET_KEY must be a Stripe test-mode key.");
  }
  console.log(`  key: ${STRIPE_KEY.slice(0, 7)}... (test mode)`);

  section("Toby Plus monthly and annual recurring prices");
  const productId = await ensureProduct();
  const priceIds = await Promise.all(PLANS.map((plan) => ensurePrice(productId, plan)));

  section("Webhook events");
  await extendWebhook();

  section("Done — runtime configuration");
  console.log(`  product: ${productId} (optional STRIPE_PRODUCT_ID secret)`);
  PLANS.forEach((plan, i) => {
    console.log(`  price lookup_key=${plan.key} id=${priceIds[i]} amount=${plan.amount} interval=${plan.interval}`);
  });
  console.log("  Checkout resolves the approved prices by lookup key (toby_plus_monthly / toby_plus_annual); no price-ID secret is required.");
  console.log("  Existing unrelated Stripe prices and payment links were left untouched.");
}

main().catch((error) => {
  console.error(`\nFAIL - ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
