-- Existing tables must retain only the exact browser operations they need.
do $toby$
declare
  role_name text;
  table_name text;
begin
  -- Every existing public table must keep these powerful privileges away
  -- from browser roles, not just the social tables checked below.
  for role_name in select unnest(array['anon', 'authenticated']) loop
    for table_name in
      select format('%I.%I', schemaname, tablename)
      from pg_tables
      where schemaname = 'public'
    loop
      if has_table_privilege(role_name, table_name, 'MAINTAIN')
         or has_table_privilege(role_name, table_name, 'REFERENCES')
         or has_table_privilege(role_name, table_name, 'TRIGGER') then
        raise exception 'Browser role % retains MAINTAIN, REFERENCES, or TRIGGER on %', role_name, table_name;
      end if;
    end loop;
  end loop;
  if has_table_privilege('anon','public.toby_blocks','SELECT')
     or has_table_privilege('anon','public.toby_friendships','INSERT')
     or has_table_privilege('anon','public.toby_deal_shares','SELECT') then
    raise exception 'Anonymous access remains on Toby social tables';
  end if;

  if has_table_privilege('anon','public.toby_blocks','TRUNCATE')
     or has_table_privilege('authenticated','public.toby_blocks','TRUNCATE')
     or has_table_privilege('authenticated','public.toby_friendships','TRUNCATE')
     or has_table_privilege('authenticated','public.toby_deal_shares','TRUNCATE') then
    raise exception 'Browser role retains TRUNCATE on a social table';
  end if;

  if has_table_privilege('authenticated','public.toby_trials','INSERT')
     or has_table_privilege('authenticated','public.toby_trials','UPDATE')
     or has_table_privilege('authenticated','public.toby_trials','DELETE')
     or has_table_privilege('authenticated','public.toby_trials','TRUNCATE')
     or not has_table_privilege('authenticated','public.toby_trials','SELECT') then
    raise exception 'Trial table browser grants are not least-privilege';
  end if;

  if has_table_privilege('authenticated','public.toby_owner_usage','INSERT')
     or has_table_privilege('authenticated','public.toby_owner_usage','UPDATE')
     or has_table_privilege('authenticated','public.toby_owner_usage','DELETE')
     or has_table_privilege('authenticated','public.toby_owner_usage','TRUNCATE')
     or not has_table_privilege('authenticated','public.toby_owner_usage','SELECT') then
    raise exception 'Owner usage table browser grants are not least-privilege';
  end if;

  if not has_table_privilege('authenticated','public.toby_blocks','SELECT')
     or not has_table_privilege('authenticated','public.toby_blocks','INSERT')
     or not has_table_privilege('authenticated','public.toby_blocks','DELETE')
     or has_table_privilege('authenticated','public.toby_blocks','UPDATE') then
    raise exception 'Block-list operations do not match the app policy';
  end if;

  if not has_table_privilege('authenticated','public.toby_friendships','SELECT')
     or not has_table_privilege('authenticated','public.toby_friendships','INSERT')
     or not has_table_privilege('authenticated','public.toby_friendships','DELETE')
     or has_table_privilege('authenticated','public.toby_friendships','UPDATE')
     or not has_column_privilege('authenticated','public.toby_friendships','status','UPDATE')
     or not has_column_privilege('authenticated','public.toby_friendships','updated_at','UPDATE')
     or has_column_privilege('authenticated','public.toby_friendships','requester_id','UPDATE')
     or has_column_privilege('authenticated','public.toby_friendships','addressee_id','UPDATE') then
    raise exception 'Friendship updates must be limited to status and updated_at';
  end if;

  if not has_table_privilege('authenticated','public.toby_deal_shares','SELECT')
     or not has_table_privilege('authenticated','public.toby_deal_shares','INSERT')
     or has_table_privilege('authenticated','public.toby_deal_shares','UPDATE')
     or has_table_privilege('authenticated','public.toby_deal_shares','DELETE') then
    raise exception 'Shared-deal operations do not match the app policy';
  end if;

  if not has_table_privilege('service_role','public.toby_trials','UPDATE')
     or not has_table_privilege('service_role','public.toby_owner_usage','UPDATE') then
    raise exception 'Service role lost quota mutation access';
  end if;
end;
$toby$;

-- Tables created by the migration owner after hardening must not inherit
-- browser-role grants automatically.
create table public.default_grant_probe (id integer primary key);
do $toby$
begin
  if has_table_privilege('anon','public.default_grant_probe','SELECT')
     or has_table_privilege('authenticated','public.default_grant_probe','SELECT')
     or has_table_privilege('anon','public.default_grant_probe','TRUNCATE')
     or has_table_privilege('authenticated','public.default_grant_probe','TRUNCATE')
     or has_table_privilege('anon','public.default_grant_probe','MAINTAIN')
     or has_table_privilege('authenticated','public.default_grant_probe','MAINTAIN')
     or has_table_privilege('anon','public.default_grant_probe','REFERENCES')
     or has_table_privilege('authenticated','public.default_grant_probe','REFERENCES')
     or has_table_privilege('anon','public.default_grant_probe','TRIGGER')
     or has_table_privilege('authenticated','public.default_grant_probe','TRIGGER') then
    raise exception 'Future public tables still inherit browser-role grants';
  end if;
end;
$toby$;
drop table public.default_grant_probe;
