/**
 * Stripe helpers for the license issuer.
 *
 * Deliberately dependency-free: Stripe's `stripe-node` SDK is not used here so
 * the webhook has no third-party surface and can be verified offline. Everything
 * below relies on Web Crypto only, which is available in Deno (edge runtime) and
 * in Node 18+, so the same code can be exercised by a local check.
 *
 * Signature scheme (Stripe docs): the `Stripe-Signature` header carries
 * `t=<unix seconds>` and one or more `v1=<hex hmac>`, where the signed payload
 * is `${t}.${rawRequestBody}` and the key is the endpoint's signing secret.
 */

const encoder = new TextEncoder();

/** Prefix shown in the UI placeholder: TOBY-XXXX-XXXX-XXXX */
export const LICENSE_KEY_PREFIX = "TOBY-";

/**
 * Crockford-style alphabet with the easily-confused characters removed
 * (no I, O, 0 or 1) so a key can be read off a receipt and typed by hand.
 * Exactly 32 symbols, and 256 % 32 === 0, so `byte % 32` is unbiased.
 */
const KEY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const KEY_GROUPS = [4, 4, 4] as const;

/** 12 symbols = ~60 bits of entropy, ample for a one-time-pass identifier. */
export function generateLicenseKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const groups: string[] = [];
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

export interface ParsedSignature {
  timestamp: number;
  signatures: string[];
}

/** Splits `t=...,v1=...,v1=...` without throwing on junk. */
export function parseStripeSignatureHeader(
  header: string,
): ParsedSignature | null {
  if (!header) return null;

  let timestamp = 0;
  const signatures: string[] = [];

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

export async function hmacSha256Hex(
  secret: string,
  payload: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return [...new Uint8Array(mac)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** Constant-time string comparison so signature checks do not leak timing. */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) {
    difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return difference === 0;
}

export interface SignatureResult {
  ok: boolean;
  reason?: string;
}

/**
 * Verifies a Stripe webhook signature.
 *
 * `toleranceSeconds` bounds replay: an event whose timestamp is further than
 * this from now (past *or* future) is rejected.
 */
export async function verifyStripeSignature(
  rawBody: string,
  header: string,
  secret: string,
  toleranceSeconds = 300,
  nowMs: number = Date.now(),
): Promise<SignatureResult> {
  if (!secret) return { ok: false, reason: "missing_webhook_secret" };

  const parsed = parseStripeSignatureHeader(header);
  if (!parsed) return { ok: false, reason: "malformed_signature_header" };

  const ageSeconds = Math.abs(nowMs / 1000 - parsed.timestamp);
  if (ageSeconds > toleranceSeconds) {
    return { ok: false, reason: "timestamp_outside_tolerance" };
  }

  const expected = await hmacSha256Hex(
    secret,
    `${parsed.timestamp}.${rawBody}`,
  );

  for (const candidate of parsed.signatures) {
    if (timingSafeEqual(expected, candidate.toLowerCase())) return { ok: true };
  }

  return { ok: false, reason: "no_matching_v1_signature" };
}

/** True when a checkout session represents money actually captured. */
export function isPaidSession(paymentStatus: unknown): boolean {
  return paymentStatus === "paid" || paymentStatus === "no_payment_required";
}
