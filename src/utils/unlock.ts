/**
 * Client-side entitlement helper.
 *
 * The lifetime pass is backed by a license key. `unlock-deal` validates the key
 * and returns a short-lived HMAC token; that token — and only that token — can
 * be exchanged for a promo code. Nothing secret is ever stored or evaluated in
 * the browser bundle.
 */

import { getSupabaseAnonKey, getSupabaseUrl } from '@/utils/config';
import { getSupabaseClient } from '@/utils/supabase';
import { UnlockApiError } from '@/utils/unlock-errors';

const TOKEN_KEY = 'toby_unlock_token';
const EXPIRES_KEY = 'toby_unlock_expires';

export interface UnlockToken {
  token: string;
  expiresAt: number;
}

function supabaseUrl(): string {
  const url = getSupabaseUrl();
  if (!url) {
    throw new Error(
      'The unlock service is not configured on this deployment. The Supabase URL and anon key are missing from the runtime configuration.',
    );
  }
  return url;
}

function anonKey(): string {
  const key = getSupabaseAnonKey();
  if (!key) {
    throw new Error(
      'The unlock service is not configured on this deployment. The Supabase public anon key is missing from the runtime configuration.',
    );
  }
  return key;
}

function requestHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const key = anonKey();
  return {
    'Content-Type': 'application/json',
    apikey: key,
    Authorization: `Bearer ${key}`,
    ...extra,
  };
}

async function callUnlockFunction(body: unknown, extraHeaders: Record<string, string> = {}) {
  const response = await fetch(`${supabaseUrl()}/functions/v1/unlock-deal`, {
    method: 'POST',
    headers: requestHeaders(extraHeaders),
    body: JSON.stringify(body),
  });

  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;

  if (!response.ok) {
    throw new UnlockApiError(
      response.status,
      typeof payload.error === 'string' ? payload.error : 'Could not complete the request.',
    );
  }
  return payload;
}

export function readUnlockToken(): UnlockToken | null {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    const expiresAt = Number(localStorage.getItem(EXPIRES_KEY) ?? 0);
    if (!token || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      clearUnlockToken();
      return null;
    }
    return { token, expiresAt };
  } catch {
    return null;
  }
}

export function hasActivePass(): boolean {
  return readUnlockToken() !== null;
}

export function saveUnlockToken(token: string, expiresAt: number): void {
  try {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(EXPIRES_KEY, String(expiresAt));
  } catch {
    // Private browsing / storage disabled — the pass simply won't persist.
  }
}

export function clearUnlockToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(EXPIRES_KEY);
  } catch {
    // ignore
  }
}

/** Exchanges a license key for an unlock token and persists it. */
export async function redeemLicenseKey(licenseKey: string): Promise<UnlockToken> {
  const trimmed = licenseKey.trim();
  if (!trimmed) throw new Error('Enter your license key to continue.');

  const payload = await callUnlockFunction({ action: 'license', licenseKey: trimmed });
  const token = typeof payload.token === 'string' ? payload.token : '';
  const expiresAt = typeof payload.expiresAt === 'number' ? payload.expiresAt : 0;

  if (!token || !expiresAt) {
    throw new Error('The unlock service returned an unexpected response.');
  }

  saveUnlockToken(token, expiresAt);
  return { token, expiresAt };
}

/**
 * Fetches the license key issued for a paid Stripe checkout session.
 *
 * The buyer returns from Stripe with `?session_id=cs_...`; our `stripe-webhook`
 * function has already written the key for that session, so this simply collects
 * it. `claim-license` is rate limited server-side and the key it returns is
 * capped at a small number of redemptions.
 */
export async function claimLicenseForSession(sessionId: string): Promise<string> {
  const key = anonKey();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: key,
    Authorization: `Bearer ${key}`,
  };

  const response = await fetch(`${supabaseUrl()}/functions/v1/claim-license`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ sessionId }),
  });

  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;

  if (!response.ok) {
    throw new Error(
      typeof payload.error === 'string'
        ? payload.error
        : 'We could not retrieve your license key. Please try again.',
    );
  }

  const licenseKey = typeof payload.licenseKey === 'string' ? payload.licenseKey : '';
  if (!licenseKey) throw new Error('The unlock service returned an unexpected response.');

  return licenseKey;
}

/** Exchanges an opaque promo reference for the actual promo code. */
export async function fetchPromoCode(promoRef: string): Promise<string> {
  const stored = readUnlockToken();
  const client = getSupabaseClient();
  const { data } = client ? await client.auth.getSession() : { data: { session: null } };
  const accessToken = data.session?.access_token;
  if (!stored && !accessToken) {
    throw new Error('Sign in and subscribe to Toby Plus to reveal promo codes.');
  }

  const headers: Record<string, string> = {};
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (stored) headers['X-Unlock-Token'] = stored.token;
  const payload = await callUnlockFunction({ action: 'promo', promoRef }, headers);
  const code = typeof payload.promoCode === 'string' ? payload.promoCode : '';
  if (!code) throw new Error('No promo code is available for this deal.');
  return code;
}
