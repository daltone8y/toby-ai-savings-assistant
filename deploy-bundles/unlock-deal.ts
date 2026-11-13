// supabase/functions/unlock-deal/index.ts
import { createClient } from "npm:@supabase/supabase-js@2";

// supabase/functions/_shared/cors.ts
var DEV_ORIGINS = [
  "http://localhost:5173",
  "http://localhost:4173",
  "http://localhost:3000",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:4173",
  "http://127.0.0.1:3000"
];
function allowedOrigins() {
  const configured = (Deno.env.get("ALLOWED_ORIGINS") || "").split(",").map((value) => value.trim().replace(/\/+$/, "")).filter(Boolean);
  const production = ["https://toby-ai-savings-assistant.pages.dev"];
  return [.../* @__PURE__ */ new Set([...production, ...configured, ...DEV_ORIGINS])];
}
function resolveCors(req) {
  const origin = (req.headers.get("Origin") || "").replace(/\/+$/, "");
  const headers = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey, X-Unlock-Token",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin"
  };
  if (origin && allowedOrigins().includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}
function jsonResponse(body, status, cors) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}

// supabase/functions/_shared/crypto.ts
var encoder = new TextEncoder();
var decoder = new TextDecoder();
function base64UrlEncode(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function base64UrlDecode(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
async function aesKey(secret) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(secret));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt"
  ]);
}
async function sealJson(secret, payload) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(secret);
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(JSON.stringify(payload))
  );
  return `${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(cipher))}`;
}
async function openJson(secret, sealed) {
  const parts = sealed.split(".");
  if (parts.length !== 2) return null;
  try {
    const key = await aesKey(secret);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64UrlDecode(parts[0]) },
      key,
      base64UrlDecode(parts[1])
    );
    return JSON.parse(decoder.decode(plain));
  } catch {
    return null;
  }
}
async function fingerprint(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return base64UrlEncode(new Uint8Array(digest)).slice(0, 32);
}
async function getUnlockSecret(supabase) {
  const fromEnv = Deno.env.get("UNLOCK_SECRET");
  if (fromEnv && fromEnv.length >= 24) return fromEnv;
  const { data } = await supabase.from("api_secrets").select("api_key").eq("service", "unlock_secret").maybeSingle();
  if (data?.api_key && data.api_key.length >= 24) return data.api_key;
  const generated = base64UrlEncode(crypto.getRandomValues(new Uint8Array(48)));
  const { error } = await supabase.from("api_secrets").insert({ service: "unlock_secret", api_key: generated });
  if (!error) return generated;
  const { data: retry } = await supabase.from("api_secrets").select("api_key").eq("service", "unlock_secret").maybeSingle();
  return retry?.api_key ?? null;
}

// supabase/functions/_shared/rateLimit.ts
function clientIp(req) {
  const forwarded = req.headers.get("x-forwarded-for") || "";
  const first = forwarded.split(",")[0].trim();
  return first || req.headers.get("cf-connecting-ip") || "unknown";
}
async function consumeRateLimit(supabase, limitKey, maxCount, windowSeconds) {
  const { data, error } = await supabase.rpc("consume_rate_limit", {
    p_key: limitKey,
    p_max: maxCount,
    p_window_seconds: windowSeconds
  });
  if (error) {
    console.error("rate limit check failed", error.message);
    return true;
  }
  return data !== false;
}

// supabase/functions/unlock-deal/index.ts
var PASS_TTL_MS = 30 * 24 * 60 * 60 * 1e3;
Deno.serve(async (req) => {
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
      cors
    );
  }
  const supabase = createClient(supabaseUrl, serviceRoleKey);
  let body;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "Invalid request body." }, 400, cors);
  }
  const secret = await getUnlockSecret(supabase);
  if (!secret) {
    return jsonResponse(
      { error: "Unlock is temporarily unavailable. Please try again later." },
      503,
      cors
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
        cors
      );
    }
    const { data: valid, error: licenseError } = await supabase.rpc("consume_license_key", {
      p_key: licenseKey
    });
    if (licenseError) {
      console.error("license check failed", licenseError.message);
      return jsonResponse(
        { error: "Unlock is temporarily unavailable. Please try again later." },
        503,
        cors
      );
    }
    if (valid !== true) {
      return jsonResponse(
        { error: "That license key isn't valid or has already been used up." },
        401,
        cors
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
    const pass = rawToken ? await openJson(secret, rawToken) : null;
    const legacyPassValid = Boolean(
      pass && pass.kind === "pass" && typeof pass.exp === "number" && pass.exp > Date.now()
    );
    const accessToken = (req.headers.get("Authorization") || "").replace(/^Bearer\\s+/i, "").trim();
    let subscriberValid = false;
    if (accessToken) {
      const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
      if (anonKey) {
        const authClient = createClient(supabaseUrl, anonKey);
        const { data: userData, error: authError } = await authClient.auth.getUser(accessToken);
        if (!authError && userData.user) {
          const { data: plan, error: planError } = await supabase.rpc("effective_plan", { p_user_id: userData.user.id });
          subscriberValid = !planError && plan === "plus";
        }
      }
    }
    if (!legacyPassValid && !subscriberValid) {
      return jsonResponse(
        { error: "Toby Plus is required to reveal promo codes. Please subscribe or use an existing lifetime license." },
        401,
        cors
      );
    }
    const bucket = `unlock:promo:${await fingerprint(`${ip}:${rawToken.slice(-24)}`)}`;
    const allowed = await consumeRateLimit(supabase, bucket, 120, 60 * 60);
    if (!allowed) {
      return jsonResponse(
        { error: "Too many requests. Please wait a moment and try again." },
        429,
        cors
      );
    }
    const promo = await openJson(secret, promoRef);
    const promoCode = typeof promo?.c === "string" ? promo.c : "";
    if (!promoCode) {
      return jsonResponse({ error: "No promo code is available for this deal." }, 404, cors);
    }
    if (typeof promo?.exp === "number" && promo.exp <= Date.now()) {
      return jsonResponse(
        { error: "This promo code reference has expired. Run the search again." },
        410,
        cors
      );
    }
    return jsonResponse({ promoCode }, 200, cors);
  }
  return jsonResponse({ error: "Unsupported action." }, 400, cors);
});
