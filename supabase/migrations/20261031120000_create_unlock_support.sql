/*
# Unlock support tables (license keys + rate limiting)

1. New Tables
- `license_keys` — the lifetime-pass keys sold through the payment link.
  - `license_key` (text, primary key)
  - `label` (text — who the key was issued to, for support)
  - `active` (boolean, default true — lets a key be revoked)
  - `max_redemptions` (integer, default 25 — one key can activate a few devices)
  - `redemption_count` (integer, default 0)
  - `last_redeemed_at` (timestamptz)
  - `created_at` (timestamptz, default now())
- `rate_limits` — one row per caller bucket, used by the edge functions.
  - `limit_key` (text, primary key)
  - `window_start` (timestamptz, default now())
  - `count` (integer, default 0)

2. Functions
- `consume_rate_limit(p_key, p_max, p_window_seconds)` — atomically increments
  the bucket, resetting it when the window has elapsed, and returns whether the
  caller is still allowed.
- `consume_license_key(p_key)` — atomically redeems a license key and returns
  whether it was valid. Doing the check and the increment in one statement means
  a key cannot be double-spent by concurrent requests.

3. Security
- RLS is enabled on both tables and NO policies are created, so the anon and
  authenticated roles cannot read or write them. Only edge functions using the
  service role (which bypasses RLS) can touch them.
- EXECUTE on both functions is revoked from `public`, `anon` and `authenticated`
  so the counters cannot be manipulated from the browser.
*/

CREATE TABLE IF NOT EXISTS public.license_keys (
  license_key text PRIMARY KEY,
  label text,
  active boolean NOT NULL DEFAULT true,
  max_redemptions integer NOT NULL DEFAULT 25,
  redemption_count integer NOT NULL DEFAULT 0,
  last_redeemed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.rate_limits (
  limit_key text PRIMARY KEY,
  window_start timestamptz NOT NULL DEFAULT now(),
  count integer NOT NULL DEFAULT 0
);

ALTER TABLE public.license_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS rate_limits_window_start_idx
  ON public.rate_limits (window_start);

CREATE OR REPLACE FUNCTION public.consume_rate_limit(
  p_key text,
  p_max integer,
  p_window_seconds integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
  v_now timestamptz := now();
BEGIN
  IF p_key IS NULL OR length(p_key) = 0 OR p_max IS NULL OR p_window_seconds IS NULL THEN
    RETURN true;
  END IF;

  INSERT INTO public.rate_limits (limit_key, window_start, count)
  VALUES (p_key, v_now, 1)
  ON CONFLICT (limit_key) DO UPDATE
    SET count = CASE
          WHEN public.rate_limits.window_start < v_now - make_interval(secs => p_window_seconds)
            THEN 1
          ELSE public.rate_limits.count + 1
        END,
        window_start = CASE
          WHEN public.rate_limits.window_start < v_now - make_interval(secs => p_window_seconds)
            THEN v_now
          ELSE public.rate_limits.window_start
        END
  RETURNING count INTO v_count;

  RETURN v_count <= p_max;
END;
$$;

CREATE OR REPLACE FUNCTION public.consume_license_key(p_key text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF p_key IS NULL OR length(p_key) = 0 THEN
    RETURN false;
  END IF;

  UPDATE public.license_keys
     SET redemption_count = redemption_count + 1,
         last_redeemed_at = now()
   WHERE license_key = p_key
     AND active = true
     AND redemption_count < max_redemptions
  RETURNING true INTO v_ok;

  RETURN coalesce(v_ok, false);
END;
$$;

REVOKE ALL ON FUNCTION public.consume_rate_limit(text, integer, integer)
  FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.consume_license_key(text)
  FROM public, anon, authenticated;
