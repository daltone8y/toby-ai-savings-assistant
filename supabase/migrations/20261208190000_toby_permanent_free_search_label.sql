-- Replace trial terminology with a permanent one-time free-search allowance.
-- Preserve existing usage rows and ensure every current account has one allowance.
do $toby_free_search_policy$
declare
  v_definition text;
begin
  select pg_get_functiondef('public.get_search_quota(uuid,boolean)'::regprocedure) into v_definition;
  v_definition := replace(v_definition, 'else 5 end', 'else 10 end');
  v_definition := replace(v_definition, '''periodType'', ''trial''', '''periodType'', ''lifetime''');
  execute v_definition;

  select pg_get_functiondef('public.reserve_search_quota(uuid,boolean)'::regprocedure) into v_definition;
  v_definition := replace(v_definition, 'else 5 end', 'else 10 end');
  v_definition := replace(v_definition, '''periodType'', ''trial''', '''periodType'', ''lifetime''');
  execute v_definition;

  select pg_get_functiondef('public.get_my_quota()'::regprocedure) into v_definition;
  v_definition := replace(v_definition, 'v_limit integer := 5;', 'v_limit integer := 10;');
  v_definition := replace(v_definition, '''periodType'', ''trial''', '''periodType'', ''lifetime''');
  execute v_definition;
end;
$toby_free_search_policy$;

insert into public.toby_trials (user_id, used)
select id, 0 from auth.users
on conflict (user_id) do nothing;

comment on column public.toby_trials.expires_at is
  'Legacy compatibility field. Free searches are a one-time allowance of 10 searches and do not expire.';
