-- Ensure overdue or unpaid subscriptions do not retain Toby Plus access.
-- Canceled subscriptions keep access only through their paid period end.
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
    if s.status in ('active', 'trialing')
       and s.current_period_end is not null
       and s.current_period_end > now() then
      return 'plus';
    end if;
    if s.status = 'canceled'
       and s.current_period_end is not null
       and s.current_period_end > now() then
      return 'plus';
    end if;
  end if;

  return 'free';
end;
$$;

revoke all on function public.effective_plan(uuid) from public;
revoke all on function public.effective_plan(uuid) from anon;
revoke all on function public.effective_plan(uuid) from authenticated;
grant execute on function public.effective_plan(uuid) to service_role;
