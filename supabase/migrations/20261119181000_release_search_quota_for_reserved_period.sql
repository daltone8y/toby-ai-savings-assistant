-- Refund a failed search against the exact period that was reserved.
-- The legacy three-argument RPC remains in place for older deployed Edge Functions;
-- new search-deals deployments use this overload with the reservation period.
create or replace function public.release_search_quota(
  p_user_id uuid,
  p_plan text,
  p_is_owner boolean,
  p_period_start date
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $toby$
declare
  v_period date := coalesce(p_period_start, public.current_period_start());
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
    select * into v_trial
    from public.toby_trials
    where user_id = p_user_id
    for update;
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
$toby$;

revoke all on function public.release_search_quota(uuid, text, boolean, date) from public, anon, authenticated;
grant execute on function public.release_search_quota(uuid, text, boolean, date) to service_role;
