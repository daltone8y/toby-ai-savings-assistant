-- Free accounts receive 10 successful searches with no time-based expiration.
-- Preserve every account's used count; do not reset or backfill existing accounts.
-- Existing accounts without a Toby trial row retain their legacy monthly allowance.
-- No payment method is collected and no subscription is created automatically.

create or replace function public.get_search_quota(p_user_id uuid, p_is_owner boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_plan text := public.effective_plan(p_user_id);
  v_period date := public.current_period_start();
  v_used bigint := 0;
  v_trial public.toby_trials;
  v_limit integer := case when v_plan = 'plus' then 50 else 5 end;
begin
  if p_is_owner then
    select coalesce(used, 0) into v_used
    from public.toby_owner_usage where user_id = p_user_id;
    return jsonb_build_object(
      'plan', v_plan, 'limit', 0, 'used', coalesce(v_used, 0),
      'remaining', 0, 'unlimited', true, 'periodType', 'lifetime',
      'periodStart', '1970-01-01', 'periodEnd', null
    );
  end if;

  if v_plan <> 'plus' then
    select * into v_trial from public.toby_trials where user_id = p_user_id;
    if found then
      return jsonb_build_object(
        'plan', 'free', 'limit', 10, 'used', v_trial.used,
        'remaining', greatest(10 - v_trial.used, 0),
        'unlimited', false, 'periodType', 'trial',
        'startedAt', v_trial.started_at, 'expiresAt', null
      );
    end if;
  end if;

  select coalesce(used, 0) into v_used
  from public.search_usage
  where user_id = p_user_id and period_start = v_period;

  if v_plan = 'plus' then v_limit := 50; end if;
  return jsonb_build_object(
    'plan', v_plan, 'limit', v_limit, 'used', coalesce(v_used, 0),
    'remaining', greatest(v_limit - coalesce(v_used, 0), 0),
    'unlimited', false, 'periodType', 'monthly',
    'periodStart', v_period, 'periodEnd', (v_period + interval '1 month')::date,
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

create or replace function public.reserve_search_quota(p_user_id uuid, p_is_owner boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan text := public.effective_plan(p_user_id);
  v_period date := public.current_period_start();
  v_limit integer := case when v_plan = 'plus' then 50 else 5 end;
  v_used bigint;
  v_trial public.toby_trials;
begin
  if p_is_owner then
    insert into public.toby_owner_usage(user_id, used)
    values (p_user_id, 1)
    on conflict (user_id) do update
      set used = public.toby_owner_usage.used + 1, updated_at = now()
    returning used into v_used;
    return jsonb_build_object(
      'allowed', true, 'plan', v_plan, 'limit', 0, 'used', v_used,
      'remaining', 0, 'unlimited', true, 'periodType', 'lifetime'
    );
  end if;

  if v_plan <> 'plus' then
    select * into v_trial from public.toby_trials
    where user_id = p_user_id for update;
    if found then
      update public.toby_trials
      set started_at = coalesce(started_at, now()),
          used = used + 1,
          updated_at = now()
      where user_id = p_user_id
        and used < 10
      returning * into v_trial;

      if not found then
        select * into v_trial from public.toby_trials where user_id = p_user_id;
        return jsonb_build_object(
          'allowed', false, 'plan', 'free', 'limit', 10,
          'used', v_trial.used, 'remaining', 0, 'unlimited', false,
          'periodType', 'trial', 'startedAt', v_trial.started_at,
          'expiresAt', null
        );
      end if;

      return jsonb_build_object(
        'allowed', true, 'plan', 'free', 'limit', 10,
        'used', v_trial.used, 'remaining', greatest(10 - v_trial.used, 0),
        'unlimited', false, 'periodType', 'trial',
        'startedAt', v_trial.started_at, 'expiresAt', null
      );
    end if;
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
    'allowed', true, 'plan', v_plan, 'limit', v_limit,
    'used', v_used, 'remaining', greatest(v_limit - v_used, 0),
    'unlimited', false, 'periodType', 'monthly',
    'periodStart', v_period, 'periodEnd', (v_period + interval '1 month')::date
  );
end;
$$;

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
  v_limit integer := 5;
  v_period date := public.current_period_start();
  v_used bigint := 0;
  v_subscription public.subscriptions;
  v_trial public.toby_trials;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  select * into v_subscription from public.subscriptions where user_id = v_uid;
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
    return jsonb_build_object(
      'plan', v_plan, 'limit', 0, 'used', coalesce(v_used, 0),
      'remaining', 0, 'unlimited', true, 'periodType', 'lifetime'
    );
  end if;

  if v_plan <> 'plus' then
    select * into v_trial from public.toby_trials where user_id = v_uid;
    if found then
      return jsonb_build_object(
        'plan', 'free', 'limit', 10, 'used', v_trial.used,
        'remaining', greatest(10 - v_trial.used, 0),
        'unlimited', false, 'periodType', 'trial',
        'startedAt', v_trial.started_at, 'expiresAt', null
      );
    end if;
  end if;

  select coalesce(used, 0) into v_used
  from public.search_usage where user_id = v_uid and period_start = v_period;
  return jsonb_build_object(
    'plan', v_plan, 'limit', v_limit, 'used', coalesce(v_used, 0),
    'remaining', greatest(v_limit - coalesce(v_used, 0), 0),
    'unlimited', false, 'periodType', 'monthly',
    'periodStart', v_period, 'periodEnd', (v_period + interval '1 month')::date,
    'cancelAtPeriodEnd', coalesce(v_subscription.cancel_at_period_end, false),
    'currentPeriodEnd', v_subscription.current_period_end
  );
end;
$$;


revoke all on function public.get_search_quota(uuid, boolean) from public, anon, authenticated;
revoke all on function public.reserve_search_quota(uuid, boolean) from public, anon, authenticated;
revoke all on function public.get_my_quota() from public, anon;
grant execute on function public.get_search_quota(uuid, boolean) to service_role;
grant execute on function public.reserve_search_quota(uuid, boolean) to service_role;
grant execute on function public.get_my_quota() to authenticated;

comment on column public.toby_trials.expires_at is
  'Legacy compatibility field. Current free-search policy does not expire.';
