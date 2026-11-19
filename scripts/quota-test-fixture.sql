-- Isolated PostgreSQL fixture for Toby monthly quotas and owner entitlement.
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;

create schema if not exists auth;
create table auth.users (
 id uuid primary key,
 email text
);
create or replace function auth.uid()
returns uuid language sql stable as $$
 select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
create or replace function auth.jwt()
returns jsonb language sql stable as $$
 select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
$$;
grant usage on schema auth to authenticated;
grant execute on function auth.uid() to authenticated;
grant execute on function auth.jwt() to authenticated;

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
alter table public.subscriptions enable row level security;
alter table public.search_usage enable row level security;
create policy subscriptions_select_own on public.subscriptions
 for select to authenticated using ((select auth.uid()) = user_id);
create policy search_usage_select_own on public.search_usage
 for select to authenticated using ((select auth.uid()) = user_id);
grant usage on schema public to authenticated;
grant select on public.subscriptions, public.search_usage to authenticated;

create or replace function public.current_period_start()
returns date language sql stable as $$
 select date_trunc('month', now() at time zone 'utc')::date;
$$;
create or replace function public.plan_search_limit(p_plan text)
returns integer language sql immutable as $$
 select case when p_plan = 'plus' then 50 else 5 end;
$$;
create or replace function public.effective_plan(p_user_id uuid)
returns text language plpgsql stable security definer set search_path = public as $$
declare v_plan text; v_status text; v_end timestamptz;
begin
 select plan,status,current_period_end into v_plan,v_status,v_end
 from public.subscriptions where user_id=p_user_id;
 if not found then return 'free'; end if;
 if v_plan='plus' and v_status in ('active','trialing','canceled')
   and v_end is not null and v_end>now() then return 'plus'; end if;
 return 'free';
end;
$$;
grant execute on function public.current_period_start() to authenticated;
grant execute on function public.plan_search_limit(text) to authenticated;

insert into auth.users(id,email) values
 ('00000000-0000-4000-8000-000000000001','free-test@example.invalid'),
 ('00000000-0000-4000-8000-000000000002','plus-test@example.invalid'),
 ('00000000-0000-4000-8000-000000000003','daltone8y@gmail.com');
insert into public.subscriptions(user_id,plan,status,current_period_end)
values ('00000000-0000-4000-8000-000000000002','plus','active',now()+interval '30 days');
-- Old-period usage should not reduce the current month's allowance.
insert into public.search_usage(user_id,period_start,used) values
 ('00000000-0000-4000-8000-000000000001',(public.current_period_start()-interval '1 month')::date,5),
 ('00000000-0000-4000-8000-000000000002',(public.current_period_start()-interval '1 month')::date,50),
 ('00000000-0000-4000-8000-000000000003',public.current_period_start(),99);

-- Minimal stand-ins for member tables used by the privilege regression checks.
create table public.toby_blocks (id integer primary key);
create table public.toby_friendships (
  id integer primary key,
  requester_id uuid,
  addressee_id uuid,
  status text,
  created_at timestamptz,
  updated_at timestamptz
);
create table public.toby_deal_shares (id integer primary key);
