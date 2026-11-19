-- Remove Supabase's broad default table grants from browser roles.
-- App migrations must explicitly grant only the operations each table needs.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;

-- RLS does not protect TRUNCATE, REFERENCES, TRIGGER, or MAINTAIN privileges.
revoke maintain, references, trigger, truncate
  on all tables in schema public from public, anon, authenticated;

-- Quota and trial counters are readable only through each user's own RLS row.
revoke all privileges on table public.toby_trials, public.toby_owner_usage
  from public, anon, authenticated;
grant select on table public.toby_trials, public.toby_owner_usage to authenticated;
grant all privileges on table public.toby_trials, public.toby_owner_usage to service_role;

-- Social data is available only to signed-in members, with exact DML grants.
revoke all privileges on table public.toby_blocks, public.toby_friendships, public.toby_deal_shares
  from public, anon, authenticated;
grant select, insert, delete on table public.toby_blocks to authenticated;
grant select, insert, delete on table public.toby_friendships to authenticated;
grant update (status, updated_at) on table public.toby_friendships to authenticated;
grant select, insert on table public.toby_deal_shares to authenticated;
