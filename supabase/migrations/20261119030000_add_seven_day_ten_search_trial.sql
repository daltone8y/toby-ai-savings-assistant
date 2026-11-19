-- New accounts receive a 7-day trial with 10 successful searches.
-- The trial clock starts on the first search attempt. Failed provider searches
-- refund the search count but do not restart the 7-day clock. No payment method
-- is collected and no subscription is created automatically.
--
-- Existing accounts are deliberately not backfilled into this table, so their
-- existing quotas and subscription records are preserved.

create table if not exists public.toby_trials (
  user_id uuid primary key references auth.users(id) on delete cascade,
  started_at timestamptz,
  expires_at timestamptz,
  used integer not null default 0 check (used >= 0 and used <= 10),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.toby_trials enable row level security;
drop policy if exists toby_trials_select_own on public.toby_trials;
create policy toby_trials_select_own on public.toby_trials
  for select to authenticated using ((select auth.uid()) = user_id);
grant select on public.toby_trials to authenticated;
revoke all on public.toby_trials from anon;
grant all on public.toby_trials to service_role;

create or replace function public.initialize_toby_trial()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.toby_trials(user_id) values (new.id)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_toby_trial on auth.users;
create trigger on_auth_user_created_toby_trial
  after insert on auth.users
  for each row execute function public.initialize_toby_trial();

-- Trigger execution does not require exposing the trigger function as an RPC.
revoke all on function public.initialize_toby_trial() from public, anon, authenticated;

-- Keep the owner unlimited and paid users on the existing 50/month quota.
-- New signups use the trial row; older accounts retain their existing 5/month
-- free allowance rather than having their accounts silently reset.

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
        'remaining', case
          when v_trial.expires_at is not null and v_trial.expires_at <= now() then 0
          else greatest(10 - v_trial.used, 0)
        end,
        'unlimited', false, 'periodType', 'trial',
        'startedAt', v_trial.started_at, 'expiresAt', v_trial.expires_at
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
          expires_at = coalesce(expires_at, now() + interval '7 days'),
          used = used + 1,
          updated_at = now()
      where user_id = p_user_id
        and used < 10
        and (expires_at is null or expires_at > now())
      returning * into v_trial;

      if not found then
        select * into v_trial from public.toby_trials where user_id = p_user_id;
        return jsonb_build_object(
          'allowed', false, 'plan', 'free', 'limit', 10,
          'used', v_trial.used, 'remaining', 0, 'unlimited', false,
          'periodType', 'trial', 'startedAt', v_trial.started_at,
          'expiresAt', v_trial.expires_at
        );
      end if;

      return jsonb_build_object(
        'allowed', true, 'plan', 'free', 'limit', 10,
        'used', v_trial.used, 'remaining', greatest(10 - v_trial.used, 0),
        'unlimited', false, 'periodType', 'trial',
        'startedAt', v_trial.started_at, 'expiresAt', v_trial.expires_at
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

create or replace function public.release_search_quota(
  p_user_id uuid, p_plan text, p_is_owner boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_period date := public.current_period_start();
  v_used bigint;
  v_trial public.toby_trials;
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

  if p_plan = 'free' then
    select * into v_trial from public.toby_trials where user_id = p_user_id for update;
    if found and v_trial.started_at is not null then
      update public.toby_trials
      set used = greatest(used - 1, 0), updated_at = now()
      where user_id = p_user_id
      returning used into v_used;
      return jsonb_build_object(
        'used', coalesce(v_used, 0), 'plan', p_plan,
        'unlimited', false, 'periodType', 'trial'
      );
    end if;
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
        'remaining', case
          when v_trial.expires_at is not null and v_trial.expires_at <= now() then 0
          else greatest(10 - v_trial.used, 0)
        end,
        'unlimited', false, 'periodType', 'trial',
        'startedAt', v_trial.started_at, 'expiresAt', v_trial.expires_at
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
revoke all on function public.release_search_quota(uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.get_my_quota() from public, anon;
grant execute on function public.get_search_quota(uuid, boolean) to service_role;
grant execute on function public.reserve_search_quota(uuid, boolean) to service_role;
grant execute on function public.release_search_quota(uuid, text, boolean) to service_role;
grant execute on function public.get_my_quota() to authenticated;
