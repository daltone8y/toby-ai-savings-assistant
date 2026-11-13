-- Reconcile Toby's monthly quota schema with the pre-existing subscriptions table.
-- Additive only: retain the original columns, rows, and legacy subscription data.
alter table public.subscriptions
  add column if not exists user_id uuid references auth.users(id) on delete cascade,
  add column if not exists price_id text,
  add column if not exists billing_interval text,
  add column if not exists stripe_customer_id text,
  add column if not exists stripe_subscription_id text,
  add column if not exists current_period_end timestamptz,
  add column if not exists cancel_at_period_end boolean not null default false,
  add column if not exists updated_at timestamptz not null default now();

-- Copy legacy Stripe identifiers only when those legacy columns exist.
do $
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'subscriptions' and column_name = 'customer_id'
  ) then
    execute 'update public.subscriptions set stripe_customer_id = coalesce(stripe_customer_id, customer_id) where stripe_customer_id is null';
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'subscriptions' and column_name = 'subscription_id'
  ) then
    execute 'update public.subscriptions set stripe_subscription_id = coalesce(stripe_subscription_id, subscription_id) where stripe_subscription_id is null';
  end if;
end;
$;

create unique index if not exists subscriptions_user_id_unique_idx on public.subscriptions(user_id);
create index if not exists subscriptions_stripe_customer_idx on public.subscriptions(stripe_customer_id);
create index if not exists subscriptions_stripe_subscription_idx on public.subscriptions(stripe_subscription_id);
alter table public.subscriptions enable row level security;
drop policy if exists subscriptions_select_own on public.subscriptions;
create policy subscriptions_select_own on public.subscriptions
  for select to authenticated using (auth.uid() = user_id);

create table if not exists public.search_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  period_start date not null,
  used integer not null default 0 check (used >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, period_start)
);
alter table public.search_usage enable row level security;

create table if not exists public.geocode_cache (
  query text primary key,
  latitude double precision not null,
  longitude double precision not null,
  resolved_at timestamptz not null default now()
);
alter table public.geocode_cache enable row level security;

create or replace function public.current_period_start()
returns date language sql stable as $$
  select date_trunc('month', (now() at time zone 'utc'))::date;
$$;
create or replace function public.plan_search_limit(p_plan text)
returns integer language sql immutable as $$
  select case when p_plan = 'plus' then 50 else 5 end;
$$;

create or replace function public.effective_plan(p_user_id uuid)
returns text language plpgsql stable security definer set search_path = public as $$
declare s public.subscriptions;
begin
  select * into s from public.subscriptions where user_id = p_user_id;
  if not found then return 'free'; end if;
  if s.plan = 'plus' then
    if s.status in ('active', 'trialing') and s.current_period_end is not null and s.current_period_end > now() then
      return 'plus';
    end if;
    if s.status = 'canceled' and s.current_period_end is not null and s.current_period_end > now() then
      return 'plus';
    end if;
  end if;
  return 'free';
end;
$$;

create or replace function public.get_search_quota(p_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_plan text := public.effective_plan(p_user_id);
  v_limit integer;
  v_period date := public.current_period_start();
  v_used integer := 0;
begin
  v_limit := public.plan_search_limit(v_plan);
  select coalesce(used, 0) into v_used from public.search_usage
   where user_id = p_user_id and period_start = v_period;
  v_used := coalesce(v_used, 0);
  return jsonb_build_object(
    'plan', v_plan, 'limit', v_limit, 'used', v_used,
    'remaining', greatest(v_limit - v_used, 0),
    'periodStart', v_period, 'periodEnd', (v_period + interval '1 month')::date,
    'cancelAtPeriodEnd', coalesce((select cancel_at_period_end from public.subscriptions where user_id=p_user_id), false),
    'currentPeriodEnd', (select current_period_end from public.subscriptions where user_id=p_user_id)
  );
end;
$$;

create or replace function public.reserve_search_quota(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_plan text := public.effective_plan(p_user_id);
  v_limit integer;
  v_period date := public.current_period_start();
  v_used integer;
begin
  v_limit := public.plan_search_limit(v_plan);
  insert into public.search_usage(user_id, period_start, used)
  values (p_user_id, v_period, 1)
  on conflict (user_id, period_start) do update
    set used = public.search_usage.used + 1, updated_at = now()
    where public.search_usage.used < v_limit
  returning used into v_used;
  if v_used is null then
    select coalesce(used, 0) into v_used from public.search_usage
     where user_id = p_user_id and period_start = v_period;
    return jsonb_build_object('allowed', false, 'plan', v_plan, 'limit', v_limit,
      'used', coalesce(v_used,0), 'remaining', 0, 'periodStart', v_period,
      'periodEnd', (v_period + interval '1 month')::date);
  end if;
  return jsonb_build_object('allowed', true, 'plan', v_plan, 'limit', v_limit,
    'used', v_used, 'remaining', greatest(v_limit-v_used,0),
    'periodStart', v_period, 'periodEnd', (v_period + interval '1 month')::date);
end;
$$;

create or replace function public.release_search_quota(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_period date := public.current_period_start(); v_used integer;
begin
  update public.search_usage set used = greatest(used - 1, 0), updated_at = now()
   where user_id = p_user_id and period_start = v_period returning used into v_used;
  return jsonb_build_object('used', coalesce(v_used,0));
end;
$$;

create or replace function public.get_my_quota()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  return public.get_search_quota(v_uid);
end;
$$;

revoke all on function public.effective_plan(uuid) from public, anon, authenticated;
revoke all on function public.get_search_quota(uuid) from public, anon, authenticated;
revoke all on function public.reserve_search_quota(uuid) from public, anon, authenticated;
revoke all on function public.release_search_quota(uuid) from public, anon, authenticated;
revoke all on function public.get_my_quota() from public, anon;
grant execute on function public.effective_plan(uuid) to service_role;
grant execute on function public.get_search_quota(uuid) to service_role;
grant execute on function public.reserve_search_quota(uuid) to service_role;
grant execute on function public.release_search_quota(uuid) to service_role;
grant execute on function public.get_my_quota() to authenticated;
grant select on public.subscriptions to authenticated;
