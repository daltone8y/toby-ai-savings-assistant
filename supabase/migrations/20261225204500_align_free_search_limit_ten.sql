-- Align every free-search limit on the advertised allowance: 10 free
-- searches (no expiry), 50 searches/month for Toby Plus.
--
-- Production's governing quota RPCs already use a 10-search free fallback,
-- but that change was never captured in a migration, the test database
-- still falls back to the retired 5-search monthly limit for accounts
-- without a free-allowance row, and the legacy plan_search_limit() helper
-- still returns 5 for free in both databases. This migration codifies the
-- production behavior so every environment converges:
--   * get_search_quota / reserve_search_quota free fallback: 5 -> 10
--   * get_my_quota free fallback: 5 -> 10
--   * plan_search_limit('free'): 5 -> 10 (Plus stays 50)
--   * backfill a free-allowance row for any account missing one
--     (insert-only; existing used counts are never reset or changed)
--
-- Additive and idempotent: function bodies are rewritten in place from
-- their current definitions (preserving security mode, search_path, and
-- grants), replacements are no-ops where 10 is already in place, and no
-- customer data is modified.

do $toby_free_limit_alignment$
declare
  v_definition text;
begin
  select pg_get_functiondef('public.get_search_quota(uuid,boolean)'::regprocedure) into v_definition;
  v_definition := replace(v_definition, 'else 5 end', 'else 10 end');
  execute v_definition;

  select pg_get_functiondef('public.reserve_search_quota(uuid,boolean)'::regprocedure) into v_definition;
  v_definition := replace(v_definition, 'else 5 end', 'else 10 end');
  execute v_definition;

  select pg_get_functiondef('public.get_my_quota()'::regprocedure) into v_definition;
  v_definition := replace(v_definition, 'v_limit integer := 5;', 'v_limit integer := 10;');
  execute v_definition;

  select pg_get_functiondef('public.plan_search_limit(text)'::regprocedure) into v_definition;
  v_definition := replace(v_definition, 'else 5 end', 'else 10 end');
  execute v_definition;
end;
$toby_free_limit_alignment$;

insert into public.toby_trials (user_id, used)
select id, 0 from auth.users
on conflict (user_id) do nothing;

do $toby_free_limit_alignment_check$
begin
  if public.plan_search_limit('free') <> 10
     or public.plan_search_limit('plus') <> 50 then
    raise exception 'plan_search_limit alignment failed: free %, plus %',
      public.plan_search_limit('free'), public.plan_search_limit('plus');
  end if;

  if pg_get_functiondef('public.get_search_quota(uuid,boolean)'::regprocedure) ~ 'else 5 end'
     or pg_get_functiondef('public.reserve_search_quota(uuid,boolean)'::regprocedure) ~ 'else 5 end'
     or pg_get_functiondef('public.get_my_quota()'::regprocedure) ~ 'v_limit integer := 5;'
     or pg_get_functiondef('public.plan_search_limit(text)'::regprocedure) ~ 'else 5 end' then
    raise exception 'a quota function still carries the retired 5-search free fallback';
  end if;
end;
$toby_free_limit_alignment_check$;
