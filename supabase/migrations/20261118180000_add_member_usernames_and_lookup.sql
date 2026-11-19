alter table public.profiles
  add column if not exists username text;

create unique index if not exists profiles_username_unique_lower
  on public.profiles (lower(username))
  where username is not null;

alter table public.profiles
  add constraint profiles_username_format
  check (username is null or username ~ '^[A-Za-z0-9_]{3,24}$');

create or replace function public.search_toby_member(search_username text)
returns table (id uuid, username text, display_name text, city text, state text)
language sql
security definer
set search_path = public
stable
as $$
  select p.id, p.username, coalesce(nullif(p.display_name, ''), p.first_name) as display_name, p.city, p.state
  from public.profiles p
  where auth.uid() is not null
    and lower(p.username) = lower(trim(search_username))
    and p.id <> auth.uid()
    and not exists (
      select 1 from public.toby_blocks b
      where (b.blocker_id = auth.uid() and b.blocked_id = p.id)
         or (b.blocker_id = p.id and b.blocked_id = auth.uid())
    )
  limit 1;
$$;

revoke all on function public.search_toby_member(text) from public;
grant execute on function public.search_toby_member(text) to authenticated;
