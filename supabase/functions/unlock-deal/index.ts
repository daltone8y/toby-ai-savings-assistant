import { createClient } from "npm:@supabase/supabase-js@2";
import { jsonResponse, resolveCors } from "../_shared/cors.ts";
import { fingerprint, getUnlockSecret, openJson, sealJson } from "../_shared/crypto.ts";
import { clientIp, consumeRateLimit } from "../_shared/rateLimit.ts";
import { readQuota } from "../_shared/quota.ts";

/**
 * unlock-deal — the only place a promo code is ever released.
 *
 * action: "license"  → validates a lifetime-pass license key and returns a
 *                      sealed, expiring unlock token.
 * action: "promo"    → exchanges an opaque promoRef (as returned by
 *                      search-deals) for the real promo code, but only with a
 *                      valid, unexpired unlock token.
 */

const PASS_TTL_MS = 30 * 24 * 60 * 60 * 1000;

interface UnlockRequest {
  action?: string;
  licenseKey?: string;
  promoRef?: string;
}

interface PassToken {
  kind?: string;
  exp?: number;
}

interface PromoPayload {
  c?: string;
  u?: string;
  exp?: number;
}

Deno.serve(async (req: Request) => {
  const cors = resolveCors(req);

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, cors);
  }

  const origin = req.headers.get("Origin");
  if (origin && !cors["Access-Control-Allow-Origin"]) {
    return jsonResponse({ error: "Origin not allowed." }, 403, cors);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse(
      { error: "Unlock is temporarily unavailable. Please try again later." },
      503,
      cors,
    );
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey);

  let body: UnlockRequest;
  try {
    body = (await req.json()) as UnlockRequest;
  } catch {
    return jsonResponse({ error: "Invalid request body." }, 400, cors);
  }

  const secret = await getUnlockSecret(supabase);
  if (!secret) {
    return jsonResponse(
      { error: "Unlock is temporarily unavailable. Please try again later." },
      503,
      cors,
    );
  }

  const ip = clientIp(req);

  if (body.action === "license") {
    const licenseKey = (body.licenseKey || "").trim();
    if (!licenseKey) {
      return jsonResponse({ error: "Enter your license key to continue." }, 400, cors);
    }
    if (licenseKey.length > 128) {
      return jsonResponse({ error: "That license key doesn't look right." }, 400, cors);
    }

    const bucket = `unlock:license:ip:${await fingerprint(ip)}`;
    const allowed = await consumeRateLimit(supabase, bucket, 8, 15 * 60);
    if (!allowed) {
      return jsonResponse(
        { error: "Too many attempts. Please wait a few minutes and try again." },
        429,
        cors,
      );
    }

    const { data: valid, error: licenseError } = await supabase.rpc("consume_license_key", {
      p_key: licenseKey,
    });

    if (licenseError) {
      console.error("license check failed", licenseError.message);
      return jsonResponse(
        { error: "Unlock is temporarily unavailable. Please try again later." },
        503,
        cors,
      );
    }

    if (valid !== true) {
      return jsonResponse(
        { error: "That license key isn't valid or has already been used up." },
        401,
        cors,
      );
    }

    const expiresAt = Date.now() + PASS_TTL_MS;
    const token = await sealJson(secret, { kind: "pass", exp: expiresAt });
    return jsonResponse({ token, expiresAt }, 200, cors);
  }

  if (body.action === "promo") {
    const promoRef = (body.promoRef || "").trim();
    if (!promoRef) {
      return jsonResponse({ error: "No deal was specified." }, 400, cors);
    }

    const rawToken = req.headers.get("X-Unlock-Token") || "";
    const pass = rawToken ? await openJson<PassToken>(secret, rawToken) : null;
    let legacyPassValid = Boolean(
      pass && pass.kind === "pass" && typeof pass.exp === "number" && pass.exp > Date.now()
    );

    // Toby Plus subscribers may reveal promo codes using their signed-in account.
    // Legacy lifetime keys remain supported for existing purchasers.
    const accessToken = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
    let subscriberValid = false;
    let freeSearchValid = false;
    let authenticatedUserId: string | null = null;
    if (accessToken) {
      const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
      if (anonKey) {
        const authClient = createClient(supabaseUrl, anonKey);
        const { data: userData, error: authError } = await authClient.auth.getUser(accessToken);
        if (!authError && userData.user) {
          authenticatedUserId = userData.user.id;
          const quota = await readQuota(supabase, userData.user.id);
          freeSearchValid = Boolean(
            quota && quota.plan === "free" && quota.used >= 1 && quota.used <= 5
          );
          const { data: plan, error: planError } = await supabase.rpc("effective_plan", { p_user_id: userData.user.id });
          subscriberValid = !planError && plan === "plus";
        }
      }
    }
    if (!legacyPassValid && !subscriberValid && !freeSearchValid) {
      return jsonResponse(
        { error: "Toby Plus is required to reveal promo codes. Please subscribe or use an existing lifetime license." },
        401,
        cors,
      );
    }

    const bucket = `unlock:promo:${await fingerprint(`${ip}:${authenticatedUserId || rawToken.slice(-24)}`)}`;
    const allowed = await consumeRateLimit(supabase, bucket, 120, 60 * 60);
    if (!allowed) {
      return jsonResponse(
        { error: "Too many requests. Please wait a moment and try again." },
        429,
        cors,
      );
    }

    const promo = await openJson<PromoPayload>(secret, promoRef);
    const promoCode = typeof promo?.c === "string" ? promo.c : "";
    if (freeSearchValid && promo?.u !== authenticatedUserId) {
      return jsonResponse(
        { error: "This free coupon belongs to a different account. Sign in with the account that made the search." },
        403,
        cors,
      );
    }
    if (!promoCode) {
      return jsonResponse({ error: "No promo code is available for this deal." }, 404, cors);
    }
    if (typeof promo?.exp === "number" && promo.exp <= Date.now()) {
      return jsonResponse(
        { error: "This promo code reference has expired. Run the search again." },
        410,
        cors,
      );
    }

    return jsonResponse({ promoCode }, 200, cors);
  }

  return jsonResponse({ error: "Unsupported action." }, 400, cors);
});
