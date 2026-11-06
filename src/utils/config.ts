/**
 * Runtime configuration.
 *
 * Vite inlines `import.meta.env.*` at build time, so a static image can never
 * pick up values that only exist as runtime environment variables. The
 * deployed container writes `/config.js` (which sets `window.__TOBY_CONFIG__`)
 * before the web server starts, so read that first and fall back to the
 * build-time values used during local development.
 */

export interface TobyRuntimeConfig {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  stripePaymentLink?: string;
}

declare global {
  interface Window {
    __TOBY_CONFIG__?: TobyRuntimeConfig;
  }
}

function runtimeConfig(): TobyRuntimeConfig {
  if (typeof window === 'undefined') return {};
  const config = window.__TOBY_CONFIG__;
  return config && typeof config === 'object' ? config : {};
}

function pick(runtimeValue: unknown, buildValue: unknown): string {
  if (typeof runtimeValue === 'string' && runtimeValue.trim()) return runtimeValue.trim();
  if (typeof buildValue === 'string' && buildValue.trim()) return buildValue.trim();
  return '';
}

/** Supabase project URL, without a trailing slash. */
export function getSupabaseUrl(): string {
  return pick(runtimeConfig().supabaseUrl, import.meta.env.VITE_SUPABASE_URL).replace(/\/+$/, '');
}

/** Supabase anon (public) key — safe to ship to browsers. */
export function getSupabaseAnonKey(): string {
  return pick(runtimeConfig().supabaseAnonKey, import.meta.env.VITE_SUPABASE_ANON_KEY);
}

/** Stripe payment link for the lifetime pass. */
export function getStripePaymentLink(): string {
  return pick(runtimeConfig().stripePaymentLink, import.meta.env.VITE_STRIPE_PAYMENT_LINK);
}

/** True when the deployment has enough configuration to reach the backend. */
export function hasBackendConfig(): boolean {
  return Boolean(getSupabaseUrl() && getSupabaseAnonKey());
}
