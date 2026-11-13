-- Keep the browser quota lookup under normal RLS instead of SECURITY DEFINER.
drop policy if exists search_usage_select_own on public.search_usage;
create policy search_usage_select_own on public.search_usage
  for select to authenticated
  using ((select auth.uid()) = user_id);
grant select on public.search_usage to authenticated;

create or replace function public.get_my_quota()
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_plan text := 'free';
  v_limit integer;
  v_period date := public.current_period_start();
  v_used integer := 0;
  v_subscription public.subscriptions;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  select * into v_subscription from public.subscriptions where user_id = v_uid;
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
  select coalesce(used, 0) into v_used from public.search_usage
   where user_id = v_uid and period_start = v_period;
  v_used := coalesce(v_used, 0);
  return jsonb_build_object(
    'plan', v_plan, 'limit', v_limit, 'used', v_used,
    'remaining', greatest(v_limit - v_used, 0),
    'periodStart', v_period, 'periodEnd', (v_period + interval '1 month')::date,
    'cancelAtPeriodEnd', coalesce(v_subscription.cancel_at_period_end, false),
    'currentPeriodEnd', v_subscription.current_period_end
  );
end;
$$;
revoke all on function public.get_my_quota() from public, anon;
grant execute on function public.get_my_quota() to authenticated;
