create or replace function public.list_toby_connections()
returns table (friendship_id uuid, member_id uuid, username text, display_name text, city text, state text, status text, direction text)
language sql
security definer
set search_path = public
stable
as $$
  select f.id, p.id, p.username,
    coalesce(nullif(p.display_name, ''), p.first_name) as display_name,
    p.city, p.state, f.status,
    case when f.requester_id = auth.uid() then 'outgoing' else 'incoming' end as direction
  from public.toby_friendships f
  join public.profiles p on p.id = case when f.requester_id = auth.uid() then f.addressee_id else f.requester_id end
  where auth.uid() is not null
    and (f.requester_id = auth.uid() or f.addressee_id = auth.uid())
    and not exists (
      select 1 from public.toby_blocks b
      where (b.blocker_id = auth.uid() and b.blocked_id = p.id)
         or (b.blocker_id = p.id and b.blocked_id = auth.uid())
    )
  order by f.created_at desc;
$$;
revoke all on function public.list_toby_connections() from public;
grant execute on function public.list_toby_connections() to authenticated;
