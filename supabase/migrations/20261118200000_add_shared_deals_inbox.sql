create or replace function public.list_toby_shared_deals()
returns table (share_id uuid, sender_username text, sender_name text, deal_snapshot jsonb, shared_at timestamptz)
language sql
security definer
set search_path = public
stable
as $$
  select s.id, p.username,
    coalesce(nullif(p.display_name, ''), p.first_name) as sender_name,
    s.deal_snapshot, s.created_at
  from public.toby_deal_shares s
  join public.profiles p on p.id = s.sender_id
  where auth.uid() is not null and s.recipient_id = auth.uid()
  order by s.created_at desc
  limit 50;
$$;
revoke all on function public.list_toby_shared_deals() from public;
grant execute on function public.list_toby_shared_deals() to authenticated;
