-- Runs against the exact combined Toby migration in an isolated PostgreSQL database.
do $$
begin
 if public.plan_search_limit('free') <> 10 then
  raise exception 'plan_search_limit free must be 10, got %', public.plan_search_limit('free');
 end if;
 if public.plan_search_limit('plus') <> 50 then
  raise exception 'plan_search_limit plus must be 50, got %', public.plan_search_limit('plus');
 end if;
 if pg_get_functiondef('public.get_search_quota(uuid,boolean)'::regprocedure) ~ 'else 5 end'
    or pg_get_functiondef('public.reserve_search_quota(uuid,boolean)'::regprocedure) ~ 'else 5 end'
    or pg_get_functiondef('public.get_my_quota()'::regprocedure) ~ 'v_limit integer := 5;' then
  raise exception 'a governing quota RPC still carries the retired 5-search free fallback';
 end if;
end;
$$;

do $$
declare
 v jsonb; i integer; free_id uuid:='00000000-0000-4000-8000-000000000001';
 plus_id uuid:='00000000-0000-4000-8000-000000000002';
 owner_id uuid:='00000000-0000-4000-8000-000000000003';
 v_used bigint;
 v_prior_period date := (public.current_period_start() - interval '1 month')::date;
 v_current_used bigint;
begin
 v:=public.get_search_quota(free_id,false);
 if v->>'plan'<>'free' or (v->>'limit')::int<>10 or (v->>'used')::int<>0 or (v->>'remaining')::int<>10 or v->>'periodType'<>'lifetime'
 then raise exception 'Free lifetime allowance initialization failed: %',v; end if;
 for i in 1..10 loop
  v:=public.reserve_search_quota(free_id,false);
  if (v->>'allowed')::boolean is distinct from true or (v->>'used')::int<>i or (v->>'remaining')::int<>10-i
  then raise exception 'Free allowance search % failed: %',i,v; end if;
 end loop;
 v:=public.reserve_search_quota(free_id,false);
 if (v->>'allowed')::boolean is distinct from false then raise exception 'Free 11th search allowed: %',v; end if;
 perform public.release_search_quota(free_id,'free',false);
 v:=public.reserve_search_quota(free_id,false);
 if (v->>'allowed')::boolean is distinct from true or (v->>'used')::int<>10 then raise exception 'Free allowance refund failed: %',v; end if;

 v:=public.get_search_quota(plus_id,false);
 if v->>'plan'<>'plus' or (v->>'limit')::int<>50 or (v->>'used')::int<>0 or (v->>'remaining')::int<>50
 then raise exception 'Plus monthly reset failed: %',v; end if;
 for i in 1..50 loop
  v:=public.reserve_search_quota(plus_id,false);
  if (v->>'allowed')::boolean is distinct from true or (v->>'used')::int<>i or (v->>'remaining')::int<>50-i
  then raise exception 'Plus search % failed: %',i,v; end if;
 end loop;
 v:=public.reserve_search_quota(plus_id,false);
 if (v->>'allowed')::boolean is distinct from false then raise exception 'Plus 51st search allowed: %',v; end if;

 -- A failed Plus search reserved in the previous UTC month must refund that
 -- reservation's period, not subtract from the current month's counter.
 insert into public.search_usage(user_id,period_start,used)
 values(plus_id,v_prior_period,1)
 on conflict(user_id,period_start) do update set used=1;
 perform public.release_search_quota(plus_id,'plus',false,v_prior_period);
 select used into v_used from public.search_usage where user_id=plus_id and period_start=v_prior_period;
 select used into v_current_used from public.search_usage where user_id=plus_id and period_start=public.current_period_start();
 if coalesce(v_used,-1)<>0 or coalesce(v_current_used,-1)<>50
 then raise exception 'Plus failed-search refund crossed month boundary: prior %, current %',v_used,v_current_used; end if;

 -- Upgrade keeps the current-month usage count.
 insert into public.subscriptions(user_id,plan,status,current_period_end)
 values(free_id,'plus','active',now()+interval '30 days')
 on conflict(user_id) do update set plan='plus',status='active',current_period_end=excluded.current_period_end;
 v:=public.get_search_quota(free_id,false);
 if v->>'plan'<>'plus' or (v->>'used')::int<>0 or (v->>'remaining')::int<>50
 then raise exception 'Upgrade accounting failed: %',v; end if;

 update public.subscriptions set status='canceled',current_period_end=now()+interval '1 day' where user_id=plus_id;
 if public.effective_plan(plus_id)<>'plus' then raise exception 'Cancellation removed paid access too early'; end if;
 update public.subscriptions set current_period_end=now()-interval '1 second' where user_id=plus_id;
 if public.effective_plan(plus_id)<>'free' then raise exception 'Expired subscription kept paid access'; end if;

 -- Migration reset the owner counter to zero; owner reservations are unlimited.
 v:=public.get_search_quota(owner_id,true);
 if (v->>'unlimited')::boolean is distinct from true or (v->>'used')::int<>0 or (v->>'limit')::int<>0
 then raise exception 'Owner counter did not start at zero: %',v; end if;
 for i in 1..12 loop
  v:=public.reserve_search_quota(owner_id,true);
  if (v->>'allowed')::boolean is distinct from true or (v->>'unlimited')::boolean is distinct from true
  then raise exception 'Owner search % rejected: %',i,v; end if;
 end loop;
 perform public.release_search_quota(owner_id,'free',true,public.current_period_start());
 select used into v_used from public.toby_owner_usage where user_id=owner_id;
 if v_used<>11 then raise exception 'Owner failed-search refund expected 11, got %',v_used; end if;
 v:=public.get_search_quota(owner_id,true);
 if (v->>'used')::int<>11 or (v->>'unlimited')::boolean is distinct from true
 then raise exception 'Owner counter did not remain accurate: %',v; end if;
end;
$$;


-- New accounts receive exactly one free-allowance row, and the free allowance starts at the
-- first search attempt. Failed searches can refund usage without restarting time.
do $$
declare
 trial_id uuid:='00000000-0000-4000-8000-000000000004';
 v jsonb;
 i integer;
 v_started_at timestamptz;
 v_started_at_after timestamptz;
begin
 insert into auth.users(id,email) values(trial_id,'trial-test@example.invalid');
 v:=public.get_search_quota(trial_id,false);
 if v->>'periodType'<>'lifetime' or (v->>'limit')::int<>10 or (v->>'remaining')::int<>10
 then raise exception 'New account trial did not initialize: %',v; end if;
 for i in 1..10 loop
  v:=public.reserve_search_quota(trial_id,false);
  if (v->>'allowed')::boolean is distinct from true
    or (v->>'used')::int<>i or (v->>'remaining')::int<>10-i
  then raise exception 'Free allowance search % failed: %',i,v; end if;
 end loop;
 v:=public.reserve_search_quota(trial_id,false);
 if (v->>'allowed')::boolean is distinct from false
 then raise exception 'Free allowance 11th search was allowed: %',v; end if;
 select started_at into v_started_at from public.toby_trials where user_id=trial_id;
 perform public.release_search_quota(trial_id,'free',false,public.current_period_start());
 select to_jsonb(t) into v from public.toby_trials t where user_id=trial_id;
 select started_at into v_started_at_after from public.toby_trials where user_id=trial_id;
 if (v->>'used')::int<>9 then raise exception 'Free allowance refund did not decrement usage through the period-aware overload: %',v; end if;
 if v_started_at_after is distinct from v_started_at then raise exception 'Free allowance refund unexpectedly restarted the trial clock'; end if;
 update public.toby_trials set expires_at=now()-interval '1 second' where user_id=trial_id;
 v:=public.get_search_quota(trial_id,false);
 if (v->>'remaining')::int<>1 then raise exception 'Legacy expires_at incorrectly removed remaining free searches: %',v; end if;
 v:=public.reserve_search_quota(trial_id,false);
 if (v->>'allowed')::boolean is distinct from true or (v->>'used')::int<>10 or (v->>'remaining')::int<>0
 then raise exception 'No-expiration free search was blocked: %',v; end if;
end;
$$;

begin;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000004',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000004","email":"trial-test@example.invalid","role":"authenticated"}',true);
set local role authenticated;
do $$ declare v jsonb; begin
 v:=public.get_my_quota();
 if (v->>'periodType')<>'lifetime' or (v->>'limit')::int<>10 or (v->>'remaining')::int<>0
 then raise exception 'Free allowance authenticated quota read failed: %',v; end if;
end $$;
reset role;
rollback;

-- The browser-facing quota RPC must expose only the signed-in user's own counter.
begin;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000003","email":"daltone8y@gmail.com","role":"authenticated"}',true);
set local role authenticated;
do $$ declare v jsonb; begin
 v:=public.get_my_quota();
 if (v->>'unlimited')::boolean is distinct from true or (v->>'used')::int<>11
 then raise exception 'Owner SECURITY INVOKER quota read failed: %',v; end if;
end $$;
reset role;
rollback;

begin;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000001","email":"free-test@example.invalid","role":"authenticated"}',true);
set local role authenticated;
do $$ declare v jsonb; begin
 v:=public.get_my_quota();
 if (v->>'unlimited')::boolean is distinct from false or (v->>'limit')::int<>50 or (v->>'used')::int<>0
 then raise exception 'Free-to-Plus authenticated quota read failed: %',v; end if;
end $$;
reset role;
rollback;

do $$ begin raise notice 'Toby monthly and owner quota SQL checks passed'; end $$;
