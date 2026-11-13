/**
 * claim-license — hands a buyer the key issued for their checkout session.
 *
 * The Stripe webhook writes the key; the buyer's browser comes back from Stripe
 * with `?session_id=cs_test_...` and swaps it for the key here.
 *
 * Why this is safe without a login: a Stripe checkout session id is a long
 * random secret known only to the buyer and Stripe, it is single-purpose, and
 * the key it unlocks is capped at `max_redemptions`. The lookup is still rate
 * limited so session ids cannot be enumerated at speed.
 *
 * verify_jwt = false because the returning buyer has no session yet; abuse is
 * bounded by the rate limit rather than by a JWT.
 */

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const RATE_LIMIT_MAX = 20;
const RATE_LIMIT_WINDOW_SECONDS = 60;

/** Stripe checkout session ids: cs_test_... / cs_live_... */
const SESSION_ID_PATTERN = /^cs_(test|live)_[A-Za-z0-9]{8,200}$/;

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  const first = forwarded.split(",")[0]?.trim();
  return first || request.headers.get("x-real-ip") || "unknown";
}

/** Hashes the IP so raw addresses are never stored in the rate_limits table. */
async function ipFingerprint(ip: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
  return [...new Uint8Array(digest)]
    .slice(0, 16)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function withinRateLimit(ip: string): Promise<boolean> {
  const bucket = `claim-license:${await ipFingerprint(ip)}`;

  const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/consume_rate_limit`, {
    method: "POST",
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      p_key: bucket,
      p_max: RATE_LIMIT_MAX,
      p_window_seconds: RATE_LIMIT_WINDOW_SECONDS,
    }),
  });

  if (!response.ok) {
    // Fail open on infrastructure problems, but log loudly: a broken limiter
    // must not lock paying customers out of the key they just bought.
    console.error("claim-license: rate limit check failed", response.status, await response.text());
    return true;
  }

  const allowed = await response.json();
  return allowed === true;
}

Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    console.error("claim-license: missing SUPABASE_URL or service role key");
    return json({ error: "License claiming is not configured" }, 500);
  }

  let payload: { sessionId?: unknown; session_id?: unknown };
  try {
    payload = await request.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const raw = payload.sessionId ?? payload.session_id;
  const sessionId = typeof raw === "string" ? raw.trim() : "";

  if (!SESSION_ID_PATTERN.test(sessionId)) {
    return json({ error: "Invalid checkout session id" }, 400);
  }

  if (!(await withinRateLimit(clientIp(request)))) {
    return json({ error: "Too many attempts. Please wait a minute and try again." }, 429);
  }

  const query = new URLSearchParams({
    stripe_session_id: `eq.${sessionId}`,
    active: "eq.true",
    select: "license_key",
    limit: "1",
  });

  const response = await fetch(`${SUPABASE_URL}/rest/v1/license_keys?${query}`, {
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
    },
  });

  if (!response.ok) {
    console.error("claim-license: lookup failed", response.status, await response.text());
    return json({ error: "Could not look up that purchase" }, 500);
  }

  const rows = (await response.json()) as Array<{ license_key?: string }>;
  const licenseKey = rows[0]?.license_key;

  if (!licenseKey) {
    // Most likely the webhook has not been delivered yet, or the payment failed.
    return json(
      {
        error:
          "We couldn't find a license for that checkout yet. If you just paid, wait a few seconds and refresh — otherwise contact support with your receipt.",
      },
      404,
    );
  }

  return json({ licenseKey });
});
