-- Do not allow direct API calls to bypass the member block list.
-- Hidden/blocked relationships and old shared deals stay invisible in both directions.
drop policy if exists "Members can view friendship requests involving them" on public.toby_friendships;
create policy "Members can view friendship requests involving them"
on public.toby_friendships for select to authenticated
using (
  ((select auth.uid()) = requester_id or (select auth.uid()) = addressee_id)
  and not exists (
    select 1 from public.toby_blocks b
    where (b.blocker_id = (select auth.uid()) and b.blocked_id = case when requester_id = (select auth.uid()) then addressee_id else requester_id end)
       or (b.blocked_id = (select auth.uid()) and b.blocker_id = case when requester_id = (select auth.uid()) then addressee_id else requester_id end)
  )
);

drop policy if exists "Members can send friend requests" on public.toby_friendships;
create policy "Members can send friend requests"
on public.toby_friendships for insert to authenticated
with check (
  requester_id = (select auth.uid())
  and addressee_id <> (select auth.uid())
  and status = 'pending'
  and not exists (
    select 1 from public.toby_blocks b
    where (b.blocker_id = (select auth.uid()) and b.blocked_id = addressee_id)
       or (b.blocker_id = addressee_id and b.blocked_id = (select auth.uid()))
  )
);

drop policy if exists "Recipients can accept or decline incoming requests" on public.toby_friendships;
create policy "Recipients can accept or decline incoming requests"
on public.toby_friendships for update to authenticated
using (
  addressee_id = (select auth.uid())
  and status = 'pending'
  and not exists (
    select 1 from public.toby_blocks b
    where (b.blocker_id = (select auth.uid()) and b.blocked_id = requester_id)
       or (b.blocker_id = requester_id and b.blocked_id = (select auth.uid()))
  )
)
with check (
  addressee_id = (select auth.uid())
  and status in ('accepted','declined')
  and not exists (
    select 1 from public.toby_blocks b
    where (b.blocker_id = (select auth.uid()) and b.blocked_id = requester_id)
       or (b.blocker_id = requester_id and b.blocked_id = (select auth.uid()))
  )
);

drop policy if exists "Members can view deals shared with or by them" on public.toby_deal_shares;
create policy "Members can view deals shared with or by them"
on public.toby_deal_shares for select to authenticated
using (
  (sender_id = (select auth.uid()) or recipient_id = (select auth.uid()))
  and not exists (
    select 1 from public.toby_blocks b
    where (b.blocker_id = (select auth.uid()) and b.blocked_id = case when sender_id = (select auth.uid()) then recipient_id else sender_id end)
       or (b.blocked_id = (select auth.uid()) and b.blocker_id = case when sender_id = (select auth.uid()) then recipient_id else sender_id end)
  )
);

create or replace function public.list_toby_shared_deals()
returns table(share_id uuid,sender_username text,sender_name text,deal_snapshot jsonb,shared_at timestamptz)
language sql security definer set search_path='' stable as $$
 select s.id,p.username,coalesce(nullif(p.display_name,''),p.first_name),s.deal_snapshot,s.created_at
 from public.toby_deal_shares s
 join public.profiles p on p.id=s.sender_id
 where auth.uid() is not null
   and s.recipient_id=auth.uid()
   and not exists (
     select 1 from public.toby_blocks b
     where (b.blocker_id=auth.uid() and b.blocked_id=s.sender_id)
        or (b.blocker_id=s.sender_id and b.blocked_id=auth.uid())
   )
 order by s.created_at desc limit 50;
$$;
revoke all on function public.list_toby_shared_deals() from public,anon;
grant execute on function public.list_toby_shared_deals() to authenticated;
