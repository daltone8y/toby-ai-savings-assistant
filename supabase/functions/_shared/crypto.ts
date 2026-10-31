/**
 * Server-side crypto for the paid actions.
 *
 * Both edge functions share one symmetric secret, looked up (and lazily
 * provisioned) from the `api_secrets` table — the same place the Tavily key
 * lives — or from the UNLOCK_SECRET env var when set. Payloads are sealed with
 * AES-GCM, so a promo code embedded in a `promoRef` cannot be read by the
 * client: it can only be opened by an edge function holding the secret.
 */

import type { SupabaseClientLike } from "./supabase.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// No explicit return annotation: inference keeps the result ArrayBuffer-backed,
// which is what WebCrypto's BufferSource parameters accept.
export function base64UrlDecode(value: string) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function aesKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(secret));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function sealJson(secret: string, payload: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(secret);
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(JSON.stringify(payload)),
  );
  return `${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(cipher))}`;
}

export async function openJson<T>(secret: string, sealed: string): Promise<T | null> {
  const parts = sealed.split(".");
  if (parts.length !== 2) return null;
  try {
    const key = await aesKey(secret);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64UrlDecode(parts[0]) },
      key,
      base64UrlDecode(parts[1]),
    );
    return JSON.parse(decoder.decode(plain)) as T;
  } catch {
    return null;
  }
}

/** Short, stable, non-reversible fingerprint used for rate-limit buckets. */
export async function fingerprint(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return base64UrlEncode(new Uint8Array(digest)).slice(0, 32);
}

interface SecretRow {
  api_key: string;
}

/**
 * Only the secret-table calls this helper makes. Narrowing the parameter keeps
 * the assignability check against the real Supabase client shallow enough for
 * TypeScript to complete (a wider structural type trips TS2589).
 */
export interface SecretStore {
  from(table: string): {
    select(columns: string): {
      eq(
        column: string,
        value: string,
      ): {
        maybeSingle<T>(): PromiseLike<{ data: T | null; error: { message: string } | null }>;
      };
    };
    insert(row: Record<string, unknown>): PromiseLike<{ error: { message: string } | null }>;
  };
}

export async function getUnlockSecret(
  supabase: SecretStore,
): Promise<string | null> {
  const fromEnv = Deno.env.get("UNLOCK_SECRET");
  if (fromEnv && fromEnv.length >= 24) return fromEnv;

  const { data } = await supabase
    .from("api_secrets")
    .select("api_key")
    .eq("service", "unlock_secret")
    .maybeSingle<SecretRow>();

  if (data?.api_key && data.api_key.length >= 24) return data.api_key;

  const generated = base64UrlEncode(crypto.getRandomValues(new Uint8Array(48)));
  const { error } = await supabase
    .from("api_secrets")
    .insert({ service: "unlock_secret", api_key: generated });

  if (!error) return generated;

  // Another invocation may have inserted it concurrently.
  const { data: retry } = await supabase
    .from("api_secrets")
    .select("api_key")
    .eq("service", "unlock_secret")
    .maybeSingle<SecretRow>();

  return retry?.api_key ?? null;
}
