// supabase/functions/claim-license/index.ts
var SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
var SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
var RATE_LIMIT_MAX = 20;
var RATE_LIMIT_WINDOW_SECONDS = 60;
var SESSION_ID_PATTERN = /^cs_(test|live)_[A-Za-z0-9]{8,200}$/;
var CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS }
  });
}
function clientIp(request) {
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  const first = forwarded.split(",")[0]?.trim();
  return first || request.headers.get("x-real-ip") || "unknown";
}
async function ipFingerprint(ip) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
  return [...new Uint8Array(digest)].slice(0, 16).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function withinRateLimit(ip) {
  const bucket = `claim-license:${await ipFingerprint(ip)}`;
  const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/consume_rate_limit`, {
    method: "POST",
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      p_key: bucket,
      p_max: RATE_LIMIT_MAX,
      p_window_seconds: RATE_LIMIT_WINDOW_SECONDS
    })
  });
  if (!response.ok) {
    console.error("claim-license: rate limit check failed", response.status, await response.text());
    return true;
  }
  const allowed = await response.json();
  return allowed === true;
}
Deno.serve(async (request) => {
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
  let payload;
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
  if (!await withinRateLimit(clientIp(request))) {
    return json({ error: "Too many attempts. Please wait a minute and try again." }, 429);
  }
  const query = new URLSearchParams({
    stripe_session_id: `eq.${sessionId}`,
    active: "eq.true",
    select: "license_key",
    limit: "1"
  });
  const response = await fetch(`${SUPABASE_URL}/rest/v1/license_keys?${query}`, {
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SERVICE_ROLE_KEY}`
    }
  });
  if (!response.ok) {
    console.error("claim-license: lookup failed", response.status, await response.text());
    return json({ error: "Could not look up that purchase" }, 500);
  }
  const rows = await response.json();
  const licenseKey = rows[0]?.license_key;
  if (!licenseKey) {
    return json(
      {
        error: "We couldn't find a license for that checkout yet. If you just paid, wait a few seconds and refresh \u2014 otherwise contact support with your receipt."
      },
      404
    );
  }
  return json({ licenseKey });
});
