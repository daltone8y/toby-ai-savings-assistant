import { createClient } from "npm:@supabase/supabase-js@2";
import { jsonResponse, resolveCors } from "../_shared/cors.ts";
import { fingerprint, getUnlockSecret, openJson, sealJson } from "../_shared/crypto.ts";
import { clientIp, consumeRateLimit } from "../_shared/rateLimit.ts";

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
  f?: boolean;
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

  // Bound the request before parsing so oversized public requests cannot
  // consume unbounded memory in this endpoint.
  const contentLength = Number(req.headers.get("content-length") || "0");
  if (contentLength > 8192) {
    return jsonResponse({ error: "Request is too large." }, 413, cors);
  }
  let rawBody: string;
  try {
    const reader = req.body?.getReader();
    if (!reader) return jsonResponse({ error: "Invalid request body." }, 400, cors);
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > 8192) {
        await reader.cancel();
        return jsonResponse({ error: "Request is too large." }, 413, cors);
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    rawBody = new TextDecoder().decode(bytes);
  } catch {
    return jsonResponse({ error: "Invalid request body." }, 400, cors);
  }

  let body: UnlockRequest;
  try {
    body = JSON.parse(rawBody) as UnlockRequest;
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
    // A genuine sealed reference is short. Reject oversized attacker input
    // before any cryptographic work.
    if (promoRef.length > 2048) {
      return jsonResponse({ error: "That deal reference is invalid." }, 400, cors);
    }

    const rawToken = req.headers.get("X-Unlock-Token") || "";
    if (rawToken.length > 2048) {
      return jsonResponse({ error: "That unlock token is invalid." }, 400, cors);
    }

    // Validate the caller's identity before attempting to decrypt a promo
    // reference. The browser's public anon key is not a signed-in user.
    const accessToken = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
    let authenticatedUserId: string | null = null;
    let subscriberValid = false;
    if (accessToken) {
      const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
      if (anonKey) {
        const authClient = createClient(supabaseUrl, anonKey);
        const { data: userData, error: authError } = await authClient.auth.getUser(accessToken);
        if (!authError && userData.user) {
          authenticatedUserId = userData.user.id;
          const { data: plan, error: planError } = await supabase.rpc("effective_plan", { p_user_id: userData.user.id });
          subscriberValid = !planError && plan === "plus";
        }
      }
    }

    // Apply a per-user (or per-IP for lifetime-pass-only users) limit before
    // decrypting either attacker-supplied token.
    const bucketIdentity = authenticatedUserId || rawToken.slice(-24) || "anonymous";
    const bucket = `unlock:promo:${await fingerprint(`${ip}:${bucketIdentity}`)}`;
    const allowed = await consumeRateLimit(supabase, bucket, 120, 60 * 60);
    if (!allowed) {
      return jsonResponse(
        { error: "Too many requests. Please wait a moment and try again." },
        429,
        cors,
      );
    }

    const pass = rawToken ? await openJson<PassToken>(secret, rawToken) : null;
    const legacyPassValid = Boolean(
      pass && pass.kind === "pass" && typeof pass.exp === "number" && pass.exp > Date.now()
    );

    // A caller without a valid account session or a lifetime pass must never
    // reach promo-reference decryption.
    if (!authenticatedUserId && !legacyPassValid) {
      return jsonResponse(
        { error: "Sign in to reveal a coupon from your Toby search." },
        401,
        cors,
      );
    }

    const promo = await openJson<PromoPayload>(secret, promoRef);
    if (!promo || (typeof promo.exp === "number" && promo.exp <= Date.now())) {
      return jsonResponse(
        { error: "This promo code reference is invalid or has expired. Run the search again." },
        410,
        cors,
      );
    }

    // New references carry an explicit first-five-search flag. Older signed
    // references already contain the owner ID; keep those valid for that same
    // account during their short expiry window rather than stranding coupons
    // created immediately before this deployment.
    const freeSearchValid = Boolean(
      authenticatedUserId &&
      promo.u === authenticatedUserId &&
      (promo.f === true || promo.f === undefined)
    );
    if (!legacyPassValid && !subscriberValid && !freeSearchValid) {
      return jsonResponse(
        { error: "Toby Plus is required to reveal promo codes. Please subscribe or use an existing lifetime license." },
        401,
        cors,
      );
    }

    const promoCode = typeof promo.c === "string" ? promo.c : "";
    if (!promoCode) {
      return jsonResponse({ error: "No promo code is available for this deal." }, 404, cors);
    }

    return jsonResponse({ promoCode }, 200, cors);
  }

  return jsonResponse({ error: "Unsupported action." }, 400, cors);
});
