-- Remove the short-lived annual bonus-search implementation.
-- Toby Plus annual and monthly both receive 50 successful searches per
-- calendar month. The trial-aware quota RPCs are defined by the later
-- 20261119030000_add_seven_day_ten_search_trial.sql migration and remain intact.
drop trigger if exists subscriptions_set_annual_promo_expiry on public.subscriptions;
drop function if exists public.set_annual_promo_expiry();
drop function if exists public.toby_monthly_search_limit(uuid);
alter table public.subscriptions
  drop column if exists annual_promo_expires_at;
