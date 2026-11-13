-- Toby free trial: five successful searches once per account.
-- Paid Toby Plus remains 50 successful searches per UTC calendar month.

create table if not exists public.free_trial_usage (
  user_id uuid primary key references auth.users(id) on delete cascade,
  used integer not null default 0 check (used >= 0 and used <= 5),
  updated_at timestamptz not null default now()
);
alter table public.free_trial_usage enable row level security;

-- Preserve already-recorded free usage rather than granting existing accounts
-- a fresh five-search trial when this migration is installed.
insert into public.free_trial_usage(user_id, used)
select u.user_id, least(5, sum(u.used)::integer)
from public.search_usage u
left join public.subscriptions s on s.user_id = u.user_id
where coalesce(s.plan, 'free') <> 'plus'
group by u.user_id
on conflict (user_id) do nothing;

create or replace function public.get_search_quota(p_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_plan text := public.effective_plan(p_user_id);
  v_limit integer;
  v_period date := public.current_period_start();
  v_used integer := 0;
begin
  v_limit := public.plan_search_limit(v_plan);
  if v_plan = 'plus' then
    select coalesce(used, 0) into v_used from public.search_usage
      where user_id = p_user_id and period_start = v_period;
    v_used := coalesce(v_used, 0);
    return jsonb_build_object(
      'plan', v_plan, 'limit', v_limit, 'used', v_used,
      'remaining', greatest(v_limit - v_used, 0),
      'periodType', 'monthly', 'periodStart', v_period,
      'periodEnd', (v_period + interval '1 month')::date,
      'cancelAtPeriodEnd', coalesce((select cancel_at_period_end from public.subscriptions where user_id=p_user_id), false),
      'currentPeriodEnd', (select current_period_end from public.subscriptions where user_id=p_user_id)
    );
  end if;

  select coalesce(used, 0) into v_used from public.free_trial_usage where user_id = p_user_id;
  v_used := coalesce(v_used, 0);
  return jsonb_build_object(
    'plan', 'free', 'limit', 5, 'used', v_used,
    'remaining', greatest(5 - v_used, 0),
    'periodType', 'lifetime', 'periodStart', '1970-01-01',
    'periodEnd', null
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

  if v_plan = 'plus' then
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
        'used', coalesce(v_used,0), 'remaining', 0, 'periodType', 'monthly',
        'periodStart', v_period, 'periodEnd', (v_period + interval '1 month')::date);
    end if;

    return jsonb_build_object('allowed', true, 'plan', v_plan, 'limit', v_limit,
      'used', v_used, 'remaining', greatest(v_limit-v_used,0), 'periodType', 'monthly',
      'periodStart', v_period, 'periodEnd', (v_period + interval '1 month')::date);
  end if;

  insert into public.free_trial_usage(user_id, used)
  values (p_user_id, 1)
  on conflict (user_id) do update
    set used = public.free_trial_usage.used + 1, updated_at = now()
    where public.free_trial_usage.used < 5
  returning used into v_used;

  if v_used is null then
    select coalesce(used, 0) into v_used from public.free_trial_usage where user_id = p_user_id;
    return jsonb_build_object('allowed', false, 'plan', 'free', 'limit', 5,
      'used', coalesce(v_used,0), 'remaining', 0, 'periodType', 'lifetime',
      'periodStart', '1970-01-01', 'periodEnd', null);
  end if;

  return jsonb_build_object('allowed', true, 'plan', 'free', 'limit', 5,
    'used', v_used, 'remaining', greatest(5-v_used,0), 'periodType', 'lifetime',
    'periodStart', '1970-01-01', 'periodEnd', null);
end;
$$;

drop function if exists public.release_search_quota(uuid);
create function public.release_search_quota(p_user_id uuid, p_plan text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_period date := public.current_period_start();
  v_used integer;
begin
  if p_plan = 'free' then
    update public.free_trial_usage set used = greatest(used - 1, 0), updated_at = now()
      where user_id = p_user_id returning used into v_used;
  else
    update public.search_usage set used = greatest(used - 1, 0), updated_at = now()
      where user_id = p_user_id and period_start = v_period returning used into v_used;
  end if;
  return jsonb_build_object('used', coalesce(v_used,0), 'plan', p_plan);
end;
$$;

revoke all on function public.get_search_quota(uuid) from public, anon, authenticated;
revoke all on function public.reserve_search_quota(uuid) from public, anon, authenticated;
revoke all on function public.release_search_quota(uuid, text) from public, anon, authenticated;
grant execute on function public.get_search_quota(uuid) to service_role;
grant execute on function public.reserve_search_quota(uuid) to service_role;
grant execute on function public.release_search_quota(uuid, text) to service_role;
