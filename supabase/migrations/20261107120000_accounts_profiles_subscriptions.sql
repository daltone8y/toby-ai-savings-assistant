-- ---------------------------------------------------------------------------
-- Toby accounts, profiles, subscription plans and monthly search allowances.
--
-- ADDITIVE ONLY. This migration never alters or deletes existing objects, so
-- api_secrets, license_keys, rate_limits and any existing user data survive.
--
-- Plans (enforced server-side):
--   free -> 5 successful searches per calendar month (UTC month boundary)
--   plus -> 50 successful searches per calendar month, monthly AND annual price
--
-- A search is only charged when it succeeds. The edge function reserves one
-- unit before calling the search API and releases it again if the search
-- fails, so technical errors never consume an allowance.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 1. Profiles
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  first_name text not null default '',
  last_name text not null default '',
  city text not null default '',
  state text not null default '',
  -- Optional: never required to register or to search.
  street_address text,
  zip_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on column public.profiles.street_address is
  'Optional private address line. Never returned to other users and never included in deal results.';
comment on column public.profiles.zip_code is
  'Optional ZIP code used only to improve the accuracy of local searches and distances.';

alter table public.profiles enable row level security;

drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own"
  on public.profiles for select
  to authenticated
  using (auth.uid() = id);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own"
  on public.profiles for insert
  to authenticated
  with check (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

create or replace function public.touch_profiles_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists profiles_touch_updated_at on public.profiles;
create trigger profiles_touch_updated_at
  before update on public.profiles
  for each row execute function public.touch_profiles_updated_at();

-- ---------------------------------------------------------------------------
-- 2. Subscriptions (written only by the Stripe webhook, read by the server)
-- ---------------------------------------------------------------------------
create table if not exists public.subscriptions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  plan text not null default 'free' check (plan in ('free', 'plus')),
  status text not null default 'inactive',
  price_id text,
  billing_interval text check (billing_interval in ('month', 'year')),
  stripe_customer_id text,
  stripe_subscription_id text,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  updated_at timestamptz not null default now()
);

-- A pre-existing legacy subscriptions table may not have these newer Stripe columns.
alter table public.subscriptions
  add column if not exists stripe_customer_id text,
  add column if not exists stripe_subscription_id text;

create index if not exists subscriptions_stripe_customer_idx
  on public.subscriptions (stripe_customer_id);
create index if not exists subscriptions_stripe_subscription_idx
  on public.subscriptions (stripe_subscription_id);

alter table public.subscriptions enable row level security;

-- Read-only for the owning user; writes happen with the service role only.
drop policy if exists "subscriptions_select_own" on public.subscriptions;
create policy "subscriptions_select_own"
  on public.subscriptions for select
  to authenticated
  using (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- 3. Monthly search usage
-- ---------------------------------------------------------------------------
create table if not exists public.search_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  period_start date not null,
  used integer not null default 0 check (used >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, period_start)
);

alter table public.search_usage enable row level security;
-- No policies: only the service role (edge functions) may read or write it.

-- ---------------------------------------------------------------------------
-- 4. Geocode cache (keeps distance lookups cheap and repeatable)
-- ---------------------------------------------------------------------------
create table if not exists public.geocode_cache (
  query text primary key,
  latitude double precision not null,
  longitude double precision not null,
  resolved_at timestamptz not null default now()
);

alter table public.geocode_cache enable row level security;
-- No policies: server-side only.

-- ---------------------------------------------------------------------------
-- 5. Plan + quota helpers
-- ---------------------------------------------------------------------------
create or replace function public.current_period_start()
returns date
language sql
stable
as $$
  select date_trunc('month', (now() at time zone 'utc'))::date;
$$;

create or replace function public.plan_search_limit(p_plan text)
returns integer
language sql
immutable
as $$
  select case when p_plan = 'plus' then 50 else 5 end;
$$;

-- The plan actually in force right now. A cancelled Plus subscription keeps
-- access until current_period_end, then falls back to free.
create or replace function public.effective_plan(p_user_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  s public.subscriptions;
begin
  select * into s from public.subscriptions where user_id = p_user_id;
  if s is null then
    return 'free';
  end if;

  if s.plan = 'plus' then
    if s.status in ('active', 'trialing', 'past_due') then
      return 'plus';
    end if;
    if s.current_period_end is not null and s.current_period_end > now() then
      return 'plus';
    end if;
  end if;

  return 'free';
end;
$$;

create or replace function public.get_search_quota(p_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_plan text;
  v_limit integer;
  v_period date;
  v_used integer;
begin
  v_plan := public.effective_plan(p_user_id);
  v_limit := public.plan_search_limit(v_plan);
  v_period := public.current_period_start();

  select coalesce(used, 0) into v_used
    from public.search_usage
   where user_id = p_user_id and period_start = v_period;
  v_used := coalesce(v_used, 0);

  return jsonb_build_object(
    'plan', v_plan,
    'limit', v_limit,
    'used', v_used,
    'remaining', greatest(v_limit - v_used, 0),
    'periodStart', v_period,
    'periodEnd', (v_period + interval '1 month')::date,
    'cancelAtPeriodEnd', coalesce((select cancel_at_period_end from public.subscriptions where user_id = p_user_id), false),
    'currentPeriodEnd', (select current_period_end from public.subscriptions where user_id = p_user_id)
  );
end;
$$;

-- Atomically reserves one search. Returns allowed=false when the monthly
-- allowance is already spent. The row lock serialises concurrent searches so
-- two requests can never both take the last unit.
create or replace function public.reserve_search_quota(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan text;
  v_limit integer;
  v_period date;
  v_used integer;
begin
  v_plan := public.effective_plan(p_user_id);
  v_limit := public.plan_search_limit(v_plan);
  v_period := public.current_period_start();

  insert into public.search_usage (user_id, period_start, used)
  values (p_user_id, v_period, 1)
  on conflict (user_id, period_start) do update
    set used = public.search_usage.used + 1,
        updated_at = now()
    where public.search_usage.used < v_limit
  returning used into v_used;

  if v_used is null then
    select coalesce(used, 0) into v_used
      from public.search_usage
     where user_id = p_user_id and period_start = v_period;

    return jsonb_build_object(
      'allowed', false,
      'plan', v_plan,
      'limit', v_limit,
      'used', coalesce(v_used, 0),
      'remaining', 0,
      'periodStart', v_period,
      'periodEnd', (v_period + interval '1 month')::date
    );
  end if;

  return jsonb_build_object(
    'allowed', true,
    'plan', v_plan,
    'limit', v_limit,
    'used', v_used,
    'remaining', greatest(v_limit - v_used, 0),
    'periodStart', v_period,
    'periodEnd', (v_period + interval '1 month')::date
  );
end;
$$;

-- Gives a reserved unit back when the search failed for a technical reason.
create or replace function public.release_search_quota(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_period date;
  v_used integer;
begin
  v_period := public.current_period_start();

  update public.search_usage
     set used = greatest(used - 1, 0),
         updated_at = now()
   where user_id = p_user_id and period_start = v_period
  returning used into v_used;

  return jsonb_build_object('used', coalesce(v_used, 0));
end;
$$;

-- Safe self-service quota read for the signed-in browser session.
create or replace function public.get_my_quota()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  return public.get_search_quota(v_uid);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Permissions: quota mutations are server-only
-- ---------------------------------------------------------------------------
revoke all on function public.reserve_search_quota(uuid) from public;
revoke all on function public.reserve_search_quota(uuid) from anon;
revoke all on function public.reserve_search_quota(uuid) from authenticated;
revoke all on function public.release_search_quota(uuid) from public;
revoke all on function public.release_search_quota(uuid) from anon;
revoke all on function public.release_search_quota(uuid) from authenticated;
revoke all on function public.get_search_quota(uuid) from public;
revoke all on function public.get_search_quota(uuid) from anon;
revoke all on function public.get_search_quota(uuid) from authenticated;
revoke all on function public.effective_plan(uuid) from public;
revoke all on function public.effective_plan(uuid) from anon;
revoke all on function public.effective_plan(uuid) from authenticated;

grant execute on function public.reserve_search_quota(uuid) to service_role;
grant execute on function public.release_search_quota(uuid) to service_role;
grant execute on function public.get_search_quota(uuid) to service_role;
grant execute on function public.effective_plan(uuid) to service_role;

revoke all on function public.get_my_quota() from public;
revoke all on function public.get_my_quota() from anon;
grant execute on function public.get_my_quota() to authenticated;

-- Server-side table privileges (RLS still applies to end users).
grant select, insert, update on public.profiles to authenticated;
grant select on public.subscriptions to authenticated;
