-- Keep backend-only Toby data inaccessible to browser roles.
revoke all privileges on table
  public.api_secrets,
  public.daily_usage,
  public.free_trial_usage,
  public.geocode_cache,
  public.license_keys,
  public.rate_limits,
  public.search_cache
from anon, authenticated;

-- Remove broad default grants from user-facing tables, then restore only
-- the operations protected by the existing per-user RLS policies.
revoke all privileges on table
  public.profiles,
  public.search_usage,
  public.subscriptions
from anon, authenticated;

grant select, insert, update on table public.profiles to authenticated;
grant select on table public.search_usage, public.subscriptions to authenticated;
