-- Toby Free and Toby Plus both receive monthly search allowances.
-- Free: 5 successful searches per UTC calendar month.
-- Plus: 50 successful searches per UTC calendar month.
--
-- The earlier free_trial_usage table is intentionally retained for historical
-- compatibility, but it is no longer used for entitlement or quota decisions.
-- Existing search_usage rows are preserved, including any usage already
-- recorded for the current month.

create or replace function public.get_search_quota(p_user_id uuid)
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
  select coalesce(used, 0)
    into v_used
    from public.search_usage
   where user_id = p_user_id
     and period_start = v_period;
  v_used := coalesce(v_used, 0);

  return jsonb_build_object(
    'plan', v_plan,
    'limit', v_limit,
    'used', v_used,
    'remaining', greatest(v_limit - v_used, 0),
    'periodType', 'monthly',
    'periodStart', v_period,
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

  -- The unique (user_id, period_start) key and conditional upsert make this
  -- reservation atomic, including two tabs racing for the final search.
  insert into public.search_usage (user_id, period_start, used)
  values (p_user_id, v_period, 1)
  on conflict (user_id, period_start) do update
    set used = public.search_usage.used + 1,
        updated_at = now()
    where public.search_usage.used < v_limit
  returning used into v_used;

  if v_used is null then
    select coalesce(used, 0)
      into v_used
      from public.search_usage
     where user_id = p_user_id
       and period_start = v_period;

    return jsonb_build_object(
      'allowed', false,
      'plan', v_plan,
      'limit', v_limit,
      'used', coalesce(v_used, 0),
      'remaining', 0,
      'periodType', 'monthly',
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
    'periodType', 'monthly',
    'periodStart', v_period,
    'periodEnd', (v_period + interval '1 month')::date
  );
end;
$$;

-- Refund a reserved search if the search provider fails or returns no useful
-- results. Both plans use the same current-month usage table.
create or replace function public.release_search_quota(p_user_id uuid, p_plan text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_period date := public.current_period_start();
  v_used integer;
begin
  update public.search_usage
     set used = greatest(used - 1, 0),
         updated_at = now()
   where user_id = p_user_id
     and period_start = v_period
  returning used into v_used;

  return jsonb_build_object(
    'used', coalesce(v_used, 0),
    'plan', p_plan,
    'periodType', 'monthly',
    'periodStart', v_period,
    'periodEnd', (v_period + interval '1 month')::date
  );
end;
$$;

-- Quota mutation/read helpers remain server-only. The browser can only read
-- its own plan through get_my_quota(), which derives the account from auth.uid().
revoke all on function public.get_search_quota(uuid) from public, anon, authenticated;
revoke all on function public.reserve_search_quota(uuid) from public, anon, authenticated;
revoke all on function public.release_search_quota(uuid, text) from public, anon, authenticated;

grant execute on function public.get_search_quota(uuid) to service_role;
grant execute on function public.reserve_search_quota(uuid) to service_role;
grant execute on function public.release_search_quota(uuid, text) to service_role;
