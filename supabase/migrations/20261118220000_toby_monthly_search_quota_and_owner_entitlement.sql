-- Toby Free: 5 successful searches per UTC calendar month.
-- Toby Plus: 50 successful searches per UTC calendar month.
-- Toby owner: unlimited successful searches with a separate lifetime counter.
-- Existing monthly usage for other accounts is preserved; only the owner's
-- counter is reset to zero when this migration is applied.
create table if not exists public.toby_owner_usage (
  user_id uuid primary key references auth.users(id) on delete cascade,
  used bigint not null default 0 check (used >= 0),
  updated_at timestamptz not null default now()
);
alter table public.toby_owner_usage enable row level security;
drop policy if exists toby_owner_usage_select_own on public.toby_owner_usage;
create policy toby_owner_usage_select_own on public.toby_owner_usage
  for select to authenticated using ((select auth.uid()) = user_id);
grant select on public.toby_owner_usage to authenticated;
revoke all on public.toby_owner_usage from anon;

do $$
declare v_owner_id uuid;
begin
  select id into v_owner_id
  from auth.users
  where lower(btrim(email)) = 'daltone8y@gmail.com'
  limit 1;
  if v_owner_id is not null then
    insert into public.toby_owner_usage(user_id, used)
    values (v_owner_id, 0)
    on conflict (user_id) do update set used = 0, updated_at = now();
    delete from public.search_usage where user_id = v_owner_id;
  end if;
end;
$$;

-- Replace the previous lifetime-Free / monthly-Plus quota RPCs with monthly
-- quotas for both plans. The legacy free_trial_usage table remains untouched.
drop function if exists public.get_search_quota(uuid);
drop function if exists public.get_search_quota(uuid, boolean);
create function public.get_search_quota(p_user_id uuid, p_is_owner boolean)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_plan text := public.effective_plan(p_user_id);
  v_limit integer := case when v_plan = 'plus' then 50 else 5 end;
  v_period date := public.current_period_start();
  v_used bigint := 0;
begin
  if p_is_owner then
    select coalesce(used, 0) into v_used
    from public.toby_owner_usage where user_id = p_user_id;
    v_used := coalesce(v_used, 0);
    return jsonb_build_object(
      'plan', v_plan, 'limit', 0, 'used', v_used, 'remaining', 0,
      'unlimited', true, 'periodType', 'lifetime',
      'periodStart', '1970-01-01', 'periodEnd', null
    );
  end if;

  select coalesce(used, 0) into v_used
  from public.search_usage
  where user_id = p_user_id and period_start = v_period;
  v_used := coalesce(v_used, 0);
  return jsonb_build_object(
    'plan', v_plan, 'limit', v_limit, 'used', v_used,
    'remaining', greatest(v_limit - v_used, 0), 'unlimited', false,
    'periodType', 'monthly', 'periodStart', v_period,
    'periodEnd', (v_period + interval '1 month')::date,
    'cancelAtPeriodEnd', coalesce(
      (select cancel_at_period_end from public.subscriptions where user_id = p_user_id),
      false
    ),
    'currentPeriodEnd', (
      select current_period_end from public.subscriptions where user_id = p_user_id
    )
  );
end;
$$;

drop function if exists public.reserve_search_quota(uuid);
drop function if exists public.reserve_search_quota(uuid, boolean);
create function public.reserve_search_quota(p_user_id uuid, p_is_owner boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_plan text := public.effective_plan(p_user_id);
  v_period date := public.current_period_start();
  v_limit integer := case when v_plan = 'plus' then 50 else 5 end;
  v_used bigint;
begin
  if p_is_owner then
    insert into public.toby_owner_usage(user_id, used)
    values (p_user_id, 1)
    on conflict (user_id) do update
      set used = public.toby_owner_usage.used + 1, updated_at = now()
    returning used into v_used;
    return jsonb_build_object(
      'allowed', true, 'plan', v_plan, 'limit', 0, 'used', v_used,
      'remaining', 0, 'unlimited', true, 'periodType', 'lifetime',
      'periodStart', '1970-01-01', 'periodEnd', null
    );
  end if;

  insert into public.search_usage(user_id, period_start, used)
  values (p_user_id, v_period, 1)
  on conflict (user_id, period_start) do update
    set used = public.search_usage.used + 1, updated_at = now()
    where public.search_usage.used < v_limit
  returning used into v_used;

  if v_used is null then
    select coalesce(used, 0) into v_used
    from public.search_usage
    where user_id = p_user_id and period_start = v_period;
    return jsonb_build_object(
      'allowed', false, 'plan', v_plan, 'limit', v_limit,
      'used', coalesce(v_used, 0), 'remaining', 0, 'unlimited', false,
      'periodType', 'monthly', 'periodStart', v_period,
      'periodEnd', (v_period + interval '1 month')::date
    );
  end if;

  return jsonb_build_object(
    'allowed', true, 'plan', v_plan, 'limit', v_limit, 'used', v_used,
    'remaining', greatest(v_limit - v_used, 0), 'unlimited', false,
    'periodType', 'monthly', 'periodStart', v_period,
    'periodEnd', (v_period + interval '1 month')::date
  );
end;
$$;

drop function if exists public.release_search_quota(uuid, text);
drop function if exists public.release_search_quota(uuid, text, boolean);
create function public.release_search_quota(
  p_user_id uuid, p_plan text, p_is_owner boolean
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_period date := public.current_period_start();
  v_used bigint;
begin
  if p_is_owner then
    update public.toby_owner_usage
    set used = greatest(used - 1, 0), updated_at = now()
    where user_id = p_user_id
    returning used into v_used;
    return jsonb_build_object(
      'used', coalesce(v_used, 0), 'plan', p_plan,
      'unlimited', true, 'periodType', 'lifetime'
    );
  end if;

  update public.search_usage
  set used = greatest(used - 1, 0), updated_at = now()
  where user_id = p_user_id and period_start = v_period
  returning used into v_used;
  return jsonb_build_object(
    'used', coalesce(v_used, 0), 'plan', p_plan,
    'unlimited', false, 'periodType', 'monthly'
  );
end;
$$;

-- The browser reads only its own quota through RLS. Owner status is derived
-- from the signed Supabase JWT, never from a client-supplied flag.
create or replace function public.get_my_quota()
returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := lower(btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_is_owner boolean := v_email = 'daltone8y@gmail.com';
  v_plan text := 'free';
  v_limit integer := 5;
  v_period date := public.current_period_start();
  v_used bigint := 0;
  v_subscription public.subscriptions;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  select * into v_subscription
  from public.subscriptions where user_id = v_uid;

  if found and v_subscription.plan = 'plus'
     and v_subscription.status in ('active', 'trialing', 'canceled')
     and v_subscription.current_period_end is not null
     and v_subscription.current_period_end > now() then
    v_plan := 'plus';
    v_limit := 50;
  end if;

  if v_is_owner then
    select coalesce(used, 0) into v_used
    from public.toby_owner_usage where user_id = v_uid;
    v_used := coalesce(v_used, 0);
    return jsonb_build_object(
      'plan', v_plan, 'limit', 0, 'used', v_used, 'remaining', 0,
      'unlimited', true, 'periodType', 'lifetime',
      'periodStart', '1970-01-01', 'periodEnd', null
    );
  end if;

  select coalesce(used, 0) into v_used
  from public.search_usage
  where user_id = v_uid and period_start = v_period;
  v_used := coalesce(v_used, 0);
  return jsonb_build_object(
    'plan', v_plan, 'limit', v_limit, 'used', v_used,
    'remaining', greatest(v_limit - v_used, 0), 'unlimited', false,
    'periodType', 'monthly', 'periodStart', v_period,
    'periodEnd', (v_period + interval '1 month')::date,
    'cancelAtPeriodEnd', coalesce(v_subscription.cancel_at_period_end, false),
    'currentPeriodEnd', v_subscription.current_period_end
  );
end;
$$;

revoke all on function public.get_search_quota(uuid, boolean) from public, anon, authenticated;
revoke all on function public.reserve_search_quota(uuid, boolean) from public, anon, authenticated;
revoke all on function public.release_search_quota(uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.get_my_quota() from public, anon;
grant execute on function public.get_search_quota(uuid, boolean) to service_role;
grant execute on function public.reserve_search_quota(uuid, boolean) to service_role;
grant execute on function public.release_search_quota(uuid, text, boolean) to service_role;
grant execute on function public.get_my_quota() to authenticated;
