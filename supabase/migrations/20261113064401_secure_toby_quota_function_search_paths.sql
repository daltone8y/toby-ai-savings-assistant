-- Pin helper function search paths to avoid role-mutable search_path warnings.
create or replace function public.current_period_start()
returns date language sql stable set search_path = ''
as $$ select date_trunc('month', (now() at time zone 'utc'))::date; $$;

create or replace function public.plan_search_limit(p_plan text)
returns integer language sql immutable set search_path = ''
as $$ select case when p_plan = 'plus' then 50 else 5 end; $$;
