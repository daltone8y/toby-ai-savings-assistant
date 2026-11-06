/**
 * One-shot Stripe TEST-MODE setup for Toby's paid unlock.
 *
 * What it does (all idempotent):
 *   1. Creates a webhook endpoint pointing at the Supabase stripe-webhook function.
 *   2. Reads back the endpoint's signing secret (whsec_...).
 *   3. Stores that secret in Supabase as STRIPE_WEBHOOK_SECRET.
 *   4. Creates a test-mode $4.99 payment link and prints its URL.
 *
 * Requires env:
 *   STRIPE_SECRET_KEY     - sk_test_... (full secret key) OR rk_test_...
 *                           (restricted key). Live keys are refused.
 *   SUPABASE_ACCESS_TOKEN - already present in this workspace
 *
 * Required Stripe permissions (only when using a restricted rk_test_ key):
 *   Webhook Endpoints : Write   (list + create the endpoint)
 *   Products          : Write   (create the test product)
 *   Prices            : Write   (create the test price)
 *   Payment Links     : Write   (create the checkout link)
 *   Checkout Sessions : Read    (optional, later verification)
 *   Account           : Read    (optional, skipped gracefully if absent)
 *
 * Safety:
 *   - Refuses to run with a live key (sk_live_ / rk_live_).
 *   - Never prints the secret key or the signing secret; both are masked.
 *   - Creates no charges and touches no customer data.
 *
 * Usage: npm run setup:stripe
 */

const STRIPE_API = "https://api.stripe.com/v1";
const MGMT_API = "https://api.supabase.com/v1";

const STRIPE_KEY = (process.env.STRIPE_SECRET_KEY ?? "").trim();
const SUPABASE_TOKEN = (process.env.SUPABASE_ACCESS_TOKEN ?? "").trim();
const PROJECT_REF = (process.env.SUPABASE_PROJECT_REF ?? "szjuduffzxjakntewbyx").trim();

const WEBHOOK_URL = `https://${PROJECT_REF}.supabase.co/functions/v1/stripe-webhook`;
const EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
];

const AMOUNT_CENTS = 499;
const CURRENCY = "usd";
const MARKER = "toby_test_unlock";
const PRODUCT_NAME = "Toby Deal Finder - Test Unlock";

function mask(value: string): string {
  if (value.length <= 12) return "***";
  return `${value.slice(0, 7)}...${value.slice(-4)}`;
}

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
  const headers: Record<string, string> = {
    Authorization: `Bearer ${STRIPE_KEY}`,
  };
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

async function supabaseSecret(name: string, value: string): Promise<void> {
  const url = `${MGMT_API}/projects/${PROJECT_REF}/secrets`;
  const headers = {
    Authorization: `Bearer ${SUPABASE_TOKEN}`,
    "Content-Type": "application/json",
  };

  // Bulk create; if the secret already exists the API may 400,
  // so fall back to an update call.
  let res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify([{ name, value }]),
  });
  if (res.ok) return;

  const firstStatus = res.status;
  res = await fetch(url, {
    method: "PATCH",
    headers,
    body: JSON.stringify([{ name, value }]),
  });
  if (res.ok) return;

  const text = await res.text();
  throw new Error(
    `Supabase secret update failed (${firstStatus}, then ${res.status}): ${text.slice(0, 200)}`,
  );
}

async function ensureWebhookEndpoint(): Promise<{ secret: string; reused: boolean }> {
  const list = await stripe("/webhook_endpoints?limit=100");
  const existing = (list?.data ?? []).find(
    (e: any) => e?.url === WEBHOOK_URL && e?.status !== "disabled",
  );

  if (existing?.secret) {
    return { secret: existing.secret, reused: true };
  }

  const form: Record<string, string> = {
    url: WEBHOOK_URL,
    description: "Toby paid unlock (test mode)",
    [`metadata[${MARKER}]`]: "1",
  };
  EVENTS.forEach((event, i) => {
    form[`enabled_events[${i}]`] = event;
  });

  const created = await stripe("/webhook_endpoints", { method: "POST", form });
  if (!created?.secret) {
    throw new Error(
      "Stripe created the endpoint but returned no signing secret; open the endpoint once in the dashboard and copy the secret.",
    );
  }
  return { secret: created.secret, reused: false };
}

async function ensurePaymentLink(): Promise<{ url: string; reused: boolean }> {
  const links = await stripe("/payment_links?limit=100");
  const existing = (links?.data ?? []).find(
    (l: any) => l?.metadata?.[MARKER] === "1" && l?.active !== false,
  );
  if (existing?.url) {
    return { url: existing.url, reused: true };
  }

  const product = await stripe("/products", {
    method: "POST",
    form: {
      name: PRODUCT_NAME,
      [`metadata[${MARKER}]`]: "1",
    },
  });

  const price = await stripe("/prices", {
    method: "POST",
    form: {
      product: product.id,
      currency: CURRENCY,
      unit_amount: String(AMOUNT_CENTS),
    },
  });

  const link = await stripe("/payment_links", {
    method: "POST",
    form: {
      "line_items[0][price]": price.id,
      "line_items[0][quantity]": "1",
      [`metadata[${MARKER}]`]: "1",
    },
  });

  if (!link?.url) {
    throw new Error("Stripe did not return a payment link URL.");
  }
  return { url: link.url, reused: false };
}

async function main(): Promise<void> {
  section("Preconditions");

  if (!STRIPE_KEY) {
    fail(
      "STRIPE_SECRET_KEY is not set. Add it in AppJet Settings -> Environment Variables (name: STRIPE_SECRET_KEY). Either the full test secret key (sk_test_...) or a restricted test key (rk_test_...) works. Never paste it into chat.",
    );
  }
  if (/^(sk|rk)_live_/.test(STRIPE_KEY)) {
    fail(
      "Refusing to run: STRIPE_SECRET_KEY is a LIVE key. This setup is test-mode only. Use a key that starts with sk_test_ or rk_test_.",
    );
  }
  if (!/^(sk|rk)_test_/.test(STRIPE_KEY)) {
    fail(
      `STRIPE_SECRET_KEY is not a Stripe test key (expected sk_test_... or rk_test_...). Got ${mask(STRIPE_KEY)}.`,
    );
  }
  if (!SUPABASE_TOKEN) {
    fail("SUPABASE_ACCESS_TOKEN is missing from this workspace; cannot store the signing secret.");
  }

  const restricted = STRIPE_KEY.startsWith("rk_test_");
  console.log(
    `  Stripe key        : ${mask(STRIPE_KEY)} (test mode, ${restricted ? "restricted" : "full secret"})`,
  );
  console.log(`  Webhook target    : ${WEBHOOK_URL}`);
  console.log(`  Supabase project  : ${PROJECT_REF}`);

  section("Verifying the Stripe key");
  try {
    const account = await stripe("/account");
    console.log(`  Account           : ${account?.id ?? "unknown"}`);
    console.log(`  Charges enabled   : ${account?.charges_enabled ? "yes" : "no"}`);
  } catch (err) {
    // Restricted keys may omit Account:Read - that is fine for this setup.
    console.log(
      `  Account lookup    : skipped (${err instanceof Error ? err.message : String(err)})`,
    );
    console.log("  Continuing; Account:Read is optional for this script.");
  }

  section("Webhook endpoint");
  const hook = await ensureWebhookEndpoint();
  console.log(`  Endpoint          : ${hook.reused ? "reused existing" : "created"}`);
  console.log(`  Signing secret    : ${mask(hook.secret)}`);
  console.log(`  Events            : ${EVENTS.join(", ")}`);

  section("Storing signing secret in Supabase");
  await supabaseSecret("STRIPE_WEBHOOK_SECRET", hook.secret);
  console.log("  STRIPE_WEBHOOK_SECRET set on project", PROJECT_REF);

  section("Test-mode payment link");
  const link = await ensurePaymentLink();
  console.log(`  Link              : ${link.reused ? "reused existing" : "created"}`);
  console.log(`  URL               : ${link.url}`);
  console.log(`  Amount            : $${(AMOUNT_CENTS / 100).toFixed(2)} ${CURRENCY.toUpperCase()} one-time`);

  section("Done");
  console.log("  Next: set VITE_STRIPE_PAYMENT_LINK to the URL above, then pay");
  console.log("  with test card 4242 4242 4242 4242 (any future expiry, any CVC).");
}

main().catch((err) => {
  fail(err instanceof Error ? err.message : String(err));
});
