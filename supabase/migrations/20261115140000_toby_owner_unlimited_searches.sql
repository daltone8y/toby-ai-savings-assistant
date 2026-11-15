-- Give the authenticated Toby owner unlimited searches while keeping an accurate counter.
-- Owner identity is checked from Supabase's verified auth user/JWT, never from client input.
-- This migration is committed for review only; it is not applied to the live database.

alter table public.free_trial_usage
  drop constraint if exists free_trial_usage_used_check;
alter table public.free_trial_usage
  add constraint free_trial_usage_used_check check (used >= 0);

-- Start the owner's visible usage counter at zero when this migration is applied.
do $$
declare
  v_owner_id uuid;
begin
  select id into v_owner_id
  from auth.users
  where lower(btrim(email)) = 'daltone8y@gmail.com'
  limit 1;

  if v_owner_id is not null then
    insert into public.free_trial_usage(user_id, used)
    values (v_owner_id, 0)
    on conflict (user_id) do update
      set used = 0, updated_at = now();

    delete from public.search_usage where user_id = v_owner_id;
  end if;
end;
$$;

drop function if exists public.get_search_quota(uuid);
create function public.get_search_quota(p_user_id uuid, p_is_owner boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_plan text := public.effective_plan(p_user_id);
  v_limit integer := public.plan_search_limit(v_plan);
  v_period date := public.current_period_start();
  v_used integer := 0;
begin
  if v_plan = 'plus' then
    select coalesce(used, 0) into v_used
    from public.search_usage
    where user_id = p_user_id and period_start = v_period;
    v_used := coalesce(v_used, 0);

    return jsonb_build_object(
      'plan', v_plan,
      'limit', case when p_is_owner then 0 else v_limit end,
      'used', v_used,
      'remaining', case when p_is_owner then 0 else greatest(v_limit - v_used, 0) end,
      'unlimited', p_is_owner,
      'periodType', 'monthly',
      'periodStart', v_period,
      'periodEnd', (v_period + interval '1 month')::date
    );
  end if;

  select coalesce(used, 0) into v_used
  from public.free_trial_usage
  where user_id = p_user_id;
  v_used := coalesce(v_used, 0);

  return jsonb_build_object(
    'plan', 'free',
    'limit', case when p_is_owner then 0 else 5 end,
    'used', v_used,
    'remaining', case when p_is_owner then 0 else greatest(5 - v_used, 0) end,
    'unlimited', p_is_owner,
    'periodType', 'lifetime',
    'periodStart', '1970-01-01',
    'periodEnd', null
  );
end;
$$;

drop function if exists public.reserve_search_quota(uuid);
create function public.reserve_search_quota(p_user_id uuid, p_is_owner boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan text := public.effective_plan(p_user_id);
  v_period date := public.current_period_start();
  v_limit integer := public.plan_search_limit(v_plan);
  v_used integer;
begin
  -- The Edge Function passes p_is_owner only after validating the caller's JWT
  -- with Supabase Auth. The RPC itself is service-role-only.
  if p_is_owner then
    if v_plan = 'plus' then
      insert into public.search_usage(user_id, period_start, used)
      values (p_user_id, v_period, 1)
      on conflict (user_id, period_start) do update
        set used = public.search_usage.used + 1, updated_at = now()
      returning used into v_used;

      return jsonb_build_object(
        'allowed', true, 'plan', v_plan, 'limit', 0,
        'used', v_used, 'remaining', 0, 'unlimited', true,
        'periodType', 'monthly', 'periodStart', v_period,
        'periodEnd', (v_period + interval '1 month')::date
      );
    end if;

    insert into public.free_trial_usage(user_id, used)
    values (p_user_id, 1)
    on conflict (user_id) do update
      set used = public.free_trial_usage.used + 1, updated_at = now()
    returning used into v_used;

    return jsonb_build_object(
      'allowed', true, 'plan', 'free', 'limit', 0,
      'used', v_used, 'remaining', 0, 'unlimited', true,
      'periodType', 'lifetime', 'periodStart', '1970-01-01',
      'periodEnd', null
    );
  end if;

  if v_plan = 'plus' then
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
      'allowed', true, 'plan', v_plan, 'limit', v_limit,
      'used', v_used, 'remaining', greatest(v_limit - v_used, 0),
      'unlimited', false, 'periodType', 'monthly',
      'periodStart', v_period, 'periodEnd', (v_period + interval '1 month')::date
    );
  end if;

  insert into public.free_trial_usage(user_id, used)
  values (p_user_id, 1)
  on conflict (user_id) do update
    set used = public.free_trial_usage.used + 1, updated_at = now()
    where public.free_trial_usage.used < 5
  returning used into v_used;

  if v_used is null then
    select coalesce(used, 0) into v_used
    from public.free_trial_usage where user_id = p_user_id;
    return jsonb_build_object(
      'allowed', false, 'plan', 'free', 'limit', 5,
      'used', coalesce(v_used, 0), 'remaining', 0, 'unlimited', false,
      'periodType', 'lifetime', 'periodStart', '1970-01-01',
      'periodEnd', null
    );
  end if;

  return jsonb_build_object(
    'allowed', true, 'plan', 'free', 'limit', 5,
    'used', v_used, 'remaining', greatest(5 - v_used, 0),
    'unlimited', false, 'periodType', 'lifetime',
    'periodStart', '1970-01-01', 'periodEnd', null
  );
end;
$$;

-- Let signed-in users read only their own free-trial usage row.
-- This keeps the browser quota lookup SECURITY INVOKER and protected by RLS.
alter table public.free_trial_usage enable row level security;
drop policy if exists free_trial_usage_select_own on public.free_trial_usage;
create policy free_trial_usage_select_own on public.free_trial_usage
  for select to authenticated
  using ((select auth.uid()) = user_id);
grant select on public.free_trial_usage to authenticated;

create or replace function public.get_my_quota()
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := lower(btrim(coalesce(auth.jwt() ->> 'email', '')));
  v_is_owner boolean := v_email = 'daltone8y@gmail.com';
  v_plan text := 'free';
  v_limit integer;
  v_period date := public.current_period_start();
  v_used integer := 0;
  v_subscription public.subscriptions;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  select * into v_subscription
  from public.subscriptions
  where user_id = v_uid;

  if found and v_subscription.plan = 'plus' then
    if v_subscription.status in ('active', 'trialing')
       and v_subscription.current_period_end is not null
       and v_subscription.current_period_end > now() then
      v_plan := 'plus';
    elsif v_subscription.status = 'canceled'
       and v_subscription.current_period_end is not null
       and v_subscription.current_period_end > now() then
      v_plan := 'plus';
    end if;
  end if;

  v_limit := public.plan_search_limit(v_plan);

  if v_plan = 'plus' then
    select coalesce(used, 0) into v_used
    from public.search_usage
    where user_id = v_uid and period_start = v_period;
    v_used := coalesce(v_used, 0);

    return jsonb_build_object(
      'plan', v_plan,
      'limit', case when v_is_owner then 0 else v_limit end,
      'used', v_used,
      'remaining', case when v_is_owner then 0 else greatest(v_limit - v_used, 0) end,
      'unlimited', v_is_owner,
      'periodType', 'monthly',
      'periodStart', v_period,
      'periodEnd', (v_period + interval '1 month')::date,
      'cancelAtPeriodEnd', coalesce(v_subscription.cancel_at_period_end, false),
      'currentPeriodEnd', v_subscription.current_period_end
    );
  end if;

  select coalesce(used, 0) into v_used
  from public.free_trial_usage
  where user_id = v_uid;
  v_used := coalesce(v_used, 0);

  return jsonb_build_object(
    'plan', 'free',
    'limit', case when v_is_owner then 0 else 5 end,
    'used', v_used,
    'remaining', case when v_is_owner then 0 else greatest(5 - v_used, 0) end,
    'unlimited', v_is_owner,
    'periodType', 'lifetime',
    'periodStart', '1970-01-01',
    'periodEnd', null
  );
end;
$$;

revoke all on function public.get_search_quota(uuid, boolean) from public, anon, authenticated;
revoke all on function public.reserve_search_quota(uuid, boolean) from public, anon, authenticated;
revoke all on function public.get_my_quota() from public, anon;
grant execute on function public.get_search_quota(uuid, boolean) to service_role;
grant execute on function public.reserve_search_quota(uuid, boolean) to service_role;
grant execute on function public.get_my_quota() to authenticated;
