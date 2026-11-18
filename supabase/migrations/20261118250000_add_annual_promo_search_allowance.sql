-- Annual launch promotion: 60 successful searches/month for the first 12 months.
-- After the first annual term, the same annual subscription receives 50/month.
alter table public.subscriptions
  add column if not exists annual_promo_expires_at timestamptz;

create or replace function public.set_annual_promo_expiry()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.billing_interval = 'year' then
      new.annual_promo_expires_at := new.current_period_end;
    else
      new.annual_promo_expires_at := null;
    end if;
  elsif old.annual_promo_expires_at is null
        and new.billing_interval = 'year'
        and old.stripe_subscription_id is distinct from new.stripe_subscription_id then
    new.annual_promo_expires_at := new.current_period_end;
  else
    new.annual_promo_expires_at := old.annual_promo_expires_at;
  end if;
  return new;
end;
$$;

drop trigger if exists subscriptions_set_annual_promo_expiry on public.subscriptions;
create trigger subscriptions_set_annual_promo_expiry
before insert or update on public.subscriptions
for each row execute function public.set_annual_promo_expiry();

create or replace function public.toby_monthly_search_limit(p_user_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when s.plan = 'plus'
      and s.status in ('active', 'trialing', 'canceled')
      and s.current_period_end is not null
      and s.current_period_end > now()
      and s.billing_interval = 'year'
      and s.annual_promo_expires_at is not null
      and s.annual_promo_expires_at > now()
    then 60
    when s.plan = 'plus'
      and s.status in ('active', 'trialing', 'canceled')
      and s.current_period_end is not null
      and s.current_period_end > now()
    then 50
    else 5
  end
  from public.subscriptions s
  where s.user_id = p_user_id
  union all
  select 5
  where not exists (select 1 from public.subscriptions s where s.user_id = p_user_id)
  limit 1;
$$;

create or replace function public.get_search_quota(p_user_id uuid, p_is_owner boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_plan text := public.effective_plan(p_user_id);
  v_limit integer := public.toby_monthly_search_limit(p_user_id);
  v_period date := public.current_period_start();
  v_used bigint := 0;
begin
  if p_is_owner then
    select coalesce(used, 0) into v_used
    from public.toby_owner_usage where user_id = p_user_id;
    v_used := coalesce(v_used, 0);
    return jsonb_build_object('plan', v_plan, 'limit', 0, 'used', v_used,
      'remaining', 0, 'unlimited', true, 'periodType', 'lifetime',
      'periodStart', '1970-01-01', 'periodEnd', null);
  end if;
  select coalesce(used, 0) into v_used from public.search_usage
  where user_id = p_user_id and period_start = v_period;
  v_used := coalesce(v_used, 0);
  return jsonb_build_object('plan', v_plan, 'limit', v_limit, 'used', v_used,
    'remaining', greatest(v_limit - v_used, 0), 'unlimited', false,
    'periodType', 'monthly', 'periodStart', v_period,
    'periodEnd', (v_period + interval '1 month')::date);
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
  v_limit integer := public.toby_monthly_search_limit(p_user_id);
  v_used bigint;
begin
  if p_is_owner then
    insert into public.toby_owner_usage(user_id, used) values (p_user_id, 1)
    on conflict (user_id) do update
      set used = public.toby_owner_usage.used + 1, updated_at = now()
    returning used into v_used;
    return jsonb_build_object('allowed', true, 'plan', v_plan, 'limit', 0,
      'used', v_used, 'remaining', 0, 'unlimited', true,
      'periodType', 'lifetime', 'periodStart', '1970-01-01', 'periodEnd', null);
  end if;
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
      'used', coalesce(v_used, 0), 'remaining', 0, 'unlimited', false,
      'periodType', 'monthly', 'periodStart', v_period,
      'periodEnd', (v_period + interval '1 month')::date);
  end if;
  return jsonb_build_object('allowed', true, 'plan', v_plan, 'limit', v_limit,
    'used', v_used, 'remaining', greatest(v_limit - v_used, 0),
    'unlimited', false, 'periodType', 'monthly', 'periodStart', v_period,
    'periodEnd', (v_period + interval '1 month')::date);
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
    v_limit := case
      when v_subscription.billing_interval = 'year'
       and v_subscription.annual_promo_expires_at is not null
       and v_subscription.annual_promo_expires_at > now() then 60
      else 50 end;
  end if;
  if v_is_owner then
    select coalesce(used, 0) into v_used from public.toby_owner_usage where user_id = v_uid;
    v_used := coalesce(v_used, 0);
    return jsonb_build_object('plan', v_plan, 'limit', 0, 'used', v_used,
      'remaining', 0, 'unlimited', true, 'periodType', 'lifetime',
      'periodStart', '1970-01-01', 'periodEnd', null);
  end if;
  select coalesce(used, 0) into v_used from public.search_usage
  where user_id = v_uid and period_start = v_period;
  v_used := coalesce(v_used, 0);
  return jsonb_build_object('plan', v_plan, 'limit', v_limit, 'used', v_used,
    'remaining', greatest(v_limit - v_used, 0), 'unlimited', false,
    'periodType', 'monthly', 'periodStart', v_period,
    'periodEnd', (v_period + interval '1 month')::date,
    'cancelAtPeriodEnd', coalesce(v_subscription.cancel_at_period_end, false),
    'currentPeriodEnd', v_subscription.current_period_end);
end;
$$;

revoke all on function public.toby_monthly_search_limit(uuid) from public, anon, authenticated;
grant execute on function public.toby_monthly_search_limit(uuid) to service_role;
