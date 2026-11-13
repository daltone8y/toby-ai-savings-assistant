// supabase/functions/_shared/stripe.ts
var encoder = new TextEncoder();
var LICENSE_KEY_PREFIX = "TOBY-";
var KEY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
var KEY_GROUPS = [4, 4, 4];
function generateLicenseKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const groups = [];
  let cursor = 0;
  for (const size of KEY_GROUPS) {
    let group = "";
    for (let i = 0; i < size; i++) {
      group += KEY_ALPHABET[bytes[cursor] % KEY_ALPHABET.length];
      cursor += 1;
    }
    groups.push(group);
  }
  return `${LICENSE_KEY_PREFIX}${groups.join("-")}`;
}
function parseStripeSignatureHeader(header) {
  if (!header) return null;
  let timestamp = 0;
  const signatures = [];
  for (const part of header.split(",")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (name === "t") {
      const parsed = Number.parseInt(value, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) return null;
      timestamp = parsed;
    } else if (name === "v1" && value) {
      signatures.push(value);
    }
  }
  if (!timestamp || signatures.length === 0) return null;
  return { timestamp, signatures };
}
async function hmacSha256Hex(secret, payload) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) {
    difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return difference === 0;
}
async function verifyStripeSignature(rawBody, header, secret, toleranceSeconds = 300, nowMs = Date.now()) {
  if (!secret) return { ok: false, reason: "missing_webhook_secret" };
  const parsed = parseStripeSignatureHeader(header);
  if (!parsed) return { ok: false, reason: "malformed_signature_header" };
  const ageSeconds = Math.abs(nowMs / 1e3 - parsed.timestamp);
  if (ageSeconds > toleranceSeconds) {
    return { ok: false, reason: "timestamp_outside_tolerance" };
  }
  const expected = await hmacSha256Hex(
    secret,
    `${parsed.timestamp}.${rawBody}`
  );
  for (const candidate of parsed.signatures) {
    if (timingSafeEqual(expected, candidate.toLowerCase())) return { ok: true };
  }
  return { ok: false, reason: "no_matching_v1_signature" };
}
function isPaidSession(paymentStatus) {
  return paymentStatus === "paid" || paymentStatus === "no_payment_required";
}

// supabase/functions/_shared/webhook-handler.ts
var ISSUE_EVENTS = /* @__PURE__ */ new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded"
]);
var MAX_KEY_ATTEMPTS = 5;
var MAX_REDEMPTIONS = 25;
function failure(message, status) {
  return { status, body: { error: message } };
}
async function handleStripeWebhook(rawBody, signatureHeader, deps) {
  const doFetch = deps.fetchImpl ?? fetch;
  if (!deps.supabaseUrl || !deps.serviceRoleKey) {
    return failure("Webhook is not configured", 500);
  }
  const verdict = await verifyStripeSignature(
    rawBody,
    signatureHeader,
    deps.webhookSecret,
    300,
    deps.nowMs ?? Date.now()
  );
  if (!verdict.ok) {
    return {
      status: 400,
      body: { error: "Invalid signature", reason: verdict.reason }
    };
  }
  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return failure("Invalid JSON", 400);
  }
  const eventType = typeof event.type === "string" ? event.type : "";
  if (!ISSUE_EVENTS.has(eventType)) {
    return { status: 200, body: { received: true, ignored: eventType } };
  }
  const data = event.data;
  const session = data?.object ?? {};
  if (!isPaidSession(session.payment_status)) {
    return {
      status: 200,
      body: { received: true, ignored: "unpaid", payment_status: session.payment_status ?? null }
    };
  }
  const sessionId = typeof session.id === "string" ? session.id : "";
  if (!sessionId) return failure("Checkout session has no id", 400);
  const customerDetails = session.customer_details;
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
        Prefer: "return=minimal"
      },
      body: JSON.stringify([
        {
          license_key: licenseKey,
          label: email ? `stripe:${email}` : "stripe",
          email,
          stripe_session_id: sessionId,
          active: true,
          max_redemptions: MAX_REDEMPTIONS
        }
      ])
    });
    if (response.ok) {
      return { status: 200, body: { received: true, issued: true, already_issued: false } };
    }
    const text = await response.text().catch(() => "");
    if (response.status === 409) {
      if (text.includes("stripe_session_id")) {
        return { status: 200, body: { received: true, issued: false, already_issued: true } };
      }
      continue;
    }
    return failure("Could not issue a license key", 500);
  }
  return failure("Could not allocate a unique license key", 500);
}

// supabase/functions/stripe-webhook/index.ts
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}
Deno.serve(async (request) => {
  if (request.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }
  const rawBody = await request.text();
  const signatureHeader = request.headers.get("Stripe-Signature") ?? "";
  const result = await handleStripeWebhook(rawBody, signatureHeader, {
    supabaseUrl: Deno.env.get("SUPABASE_URL") ?? "",
    serviceRoleKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    webhookSecret: Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? ""
  });
  if (result.status >= 400) {
    console.error("stripe-webhook:", result.status, JSON.stringify(result.body));
  } else {
    console.log("stripe-webhook:", result.status, JSON.stringify(result.body));
  }
  return json(result.body, result.status);
});
