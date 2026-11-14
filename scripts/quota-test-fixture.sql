-- Isolated PostgreSQL fixture for the Toby quota migration regression test.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;

create schema auth;
create table auth.users (id uuid primary key);

create table public.subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  plan text not null default 'free',
  status text not null default 'inactive',
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false
);

create table public.search_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  period_start date not null,
  used integer not null default 0 check (used >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, period_start)
);

create or replace function public.current_period_start()
returns date
language sql
stable
as $$
  select date_trunc('month', now() at time zone 'utc')::date;
$$;

create or replace function public.plan_search_limit(p_plan text)
returns integer
language sql
immutable
as $$
  select case when p_plan = 'plus' then 50 else 5 end;
$$;

create or replace function public.effective_plan(p_user_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_plan text;
  v_status text;
  v_period_end timestamptz;
begin
  select plan, status, current_period_end
    into v_plan, v_status, v_period_end
    from public.subscriptions
   where user_id = p_user_id;

  if not found then
    return 'free';
  end if;

  if v_plan = 'plus'
     and v_status in ('active', 'trialing')
     and v_period_end is not null
     and v_period_end > now() then
    return 'plus';
  end if;

  if v_plan = 'plus'
     and v_status = 'canceled'
     and v_period_end is not null
     and v_period_end > now() then
    return 'plus';
  end if;

  return 'free';
end;
$$;

insert into auth.users(id) values
  ('00000000-0000-4000-8000-000000000001'),
  ('00000000-0000-4000-8000-000000000002');

insert into public.subscriptions(user_id, plan, status, current_period_end)
values (
  '00000000-0000-4000-8000-000000000002',
  'plus',
  'active',
  now() + interval '30 days'
);

-- Previous-month activity must not reduce this month's allowance.
insert into public.search_usage(user_id, period_start, used)
values
  ('00000000-0000-4000-8000-000000000001', (public.current_period_start() - interval '1 month')::date, 5),
  ('00000000-0000-4000-8000-000000000002', (public.current_period_start() - interval '1 month')::date, 50);
