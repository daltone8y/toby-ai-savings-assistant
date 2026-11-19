-- Simulate the broad default table grants present in Supabase before hardening.
grant all privileges on table
  public.toby_trials,
  public.toby_owner_usage,
  public.toby_blocks,
  public.toby_friendships,
  public.toby_deal_shares
to anon, authenticated;
alter default privileges for role postgres in schema public
  grant all privileges on tables to anon, authenticated;
