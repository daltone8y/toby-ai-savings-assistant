-- Executes against the real migration functions in an isolated PostgreSQL database.
do $$
declare
  v jsonb;
  i integer;
  free_id uuid := '00000000-0000-4000-8000-000000000001';
  plus_id uuid := '00000000-0000-4000-8000-000000000002';
  period_start date := public.current_period_start();
begin
  v := public.get_search_quota(free_id);
  if v->>'plan' <> 'free'
     or (v->>'limit')::integer <> 5
     or (v->>'used')::integer <> 0
     or (v->>'remaining')::integer <> 5
     or v->>'periodType' <> 'monthly' then
    raise exception 'Free monthly quota did not reset from previous-month usage: %', v;
  end if;

  for i in 1..5 loop
    v := public.reserve_search_quota(free_id);
    if (v->>'allowed')::boolean is distinct from true
       or (v->>'used')::integer <> i
       or (v->>'remaining')::integer <> 5 - i then
      raise exception 'Free search % was not reserved correctly: %', i, v;
    end if;
  end loop;

  v := public.reserve_search_quota(free_id);
  if (v->>'allowed')::boolean is distinct from false
     or (v->>'used')::integer <> 5
     or (v->>'remaining')::integer <> 0 then
    raise exception 'Free plan allowed more than five searches: %', v;
  end if;

  v := public.release_search_quota(free_id, 'free');
  if (v->>'used')::integer <> 4 then
    raise exception 'Failed search did not refund one Free search: %', v;
  end if;

  v := public.reserve_search_quota(free_id);
  if (v->>'allowed')::boolean is distinct from true
     or (v->>'used')::integer <> 5 then
    raise exception 'Refunded Free search could not be used: %', v;
  end if;

  v := public.get_search_quota(free_id);
  if (v->>'periodStart')::date <> period_start
     or (v->>'periodEnd')::date <> (period_start + interval '1 month')::date then
    raise exception 'Free quota returned an incorrect UTC calendar period: %', v;
  end if;

  v := public.get_search_quota(plus_id);
  if v->>'plan' <> 'plus'
     or (v->>'limit')::integer <> 50
     or (v->>'used')::integer <> 0
     or (v->>'remaining')::integer <> 50 then
    raise exception 'Plus monthly quota did not reset from previous-month usage: %', v;
  end if;

  for i in 1..50 loop
    v := public.reserve_search_quota(plus_id);
    if (v->>'allowed')::boolean is distinct from true
       or (v->>'used')::integer <> i
       or (v->>'remaining')::integer <> 50 - i then
      raise exception 'Plus search % was not reserved correctly: %', i, v;
    end if;
  end loop;

  v := public.reserve_search_quota(plus_id);
  if (v->>'allowed')::boolean is distinct from false
     or (v->>'used')::integer <> 50
     or (v->>'remaining')::integer <> 0 then
    raise exception 'Plus plan allowed more than fifty searches: %', v;
  end if;

  -- Upgrading after free use keeps the same current-month account counter.
  insert into public.subscriptions(user_id, plan, status, current_period_end)
  values (free_id, 'plus', 'active', now() + interval '30 days');
  v := public.get_search_quota(free_id);
  if v->>'plan' <> 'plus'
     or (v->>'limit')::integer <> 50
     or (v->>'used')::integer <> 5
     or (v->>'remaining')::integer <> 45 then
    raise exception 'Upgrade did not preserve this-month usage: %', v;
  end if;

  -- Cancellation retains access only until the paid-through date.
  update public.subscriptions
     set status = 'canceled', current_period_end = now() + interval '1 day'
   where user_id = plus_id;
  if public.effective_plan(plus_id) <> 'plus' then
    raise exception 'Canceled Plus subscription lost access before period end';
  end if;

  update public.subscriptions
     set current_period_end = now() - interval '1 second'
   where user_id = plus_id;
  if public.effective_plan(plus_id) <> 'free' then
    raise exception 'Expired canceled subscription retained Plus access';
  end if;

  raise notice 'Toby monthly quota SQL checks passed: 5 Free, 50 Plus, reset, refund, upgrade, cancellation';
end;
$$;
