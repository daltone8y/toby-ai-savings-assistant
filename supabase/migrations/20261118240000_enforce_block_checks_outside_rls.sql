-- RLS policies cannot see another member's block rows through the block-list RLS.
-- Use a narrowly scoped private SECURITY DEFINER predicate so block checks are
-- enforced even when the blocking member is not the current caller.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

create or replace function private.is_toby_blocked(p_user_a uuid,p_user_b uuid)
returns boolean
language sql stable security definer set search_path=''
as $$
  select exists (
    select 1 from public.toby_blocks b
    where (b.blocker_id=p_user_a and b.blocked_id=p_user_b)
       or (b.blocker_id=p_user_b and b.blocked_id=p_user_a)
  );
$$;
revoke all on function private.is_toby_blocked(uuid,uuid) from public,anon;
grant execute on function private.is_toby_blocked(uuid,uuid) to authenticated;

drop policy if exists "Members can view friendship requests involving them" on public.toby_friendships;
create policy "Members can view friendship requests involving them"
on public.toby_friendships for select to authenticated
using (
  ((select auth.uid())=requester_id or (select auth.uid())=addressee_id)
  and not private.is_toby_blocked((select auth.uid()),case when requester_id=(select auth.uid()) then addressee_id else requester_id end)
);

drop policy if exists "Members can send friend requests" on public.toby_friendships;
create policy "Members can send friend requests"
on public.toby_friendships for insert to authenticated
with check (
  requester_id=(select auth.uid())
  and addressee_id<>(select auth.uid())
  and status='pending'
  and not private.is_toby_blocked((select auth.uid()),addressee_id)
);

drop policy if exists "Recipients can accept or decline incoming requests" on public.toby_friendships;
create policy "Recipients can accept or decline incoming requests"
on public.toby_friendships for update to authenticated
using (
  addressee_id=(select auth.uid())
  and status='pending'
  and not private.is_toby_blocked((select auth.uid()),requester_id)
)
with check (
  addressee_id=(select auth.uid())
  and status in ('accepted','declined')
  and not private.is_toby_blocked((select auth.uid()),requester_id)
);

drop policy if exists "Members can view deals shared with or by them" on public.toby_deal_shares;
create policy "Members can view deals shared with or by them"
on public.toby_deal_shares for select to authenticated
using (
  (sender_id=(select auth.uid()) or recipient_id=(select auth.uid()))
  and not private.is_toby_blocked(sender_id,recipient_id)
);

drop policy if exists "Members can share deals with accepted friends" on public.toby_deal_shares;
create policy "Members can share deals with accepted friends"
on public.toby_deal_shares for insert to authenticated
with check (
  sender_id=(select auth.uid())
  and exists (
    select 1 from public.toby_friendships f
    where f.status='accepted'
      and ((f.requester_id=(select auth.uid()) and f.addressee_id=recipient_id)
        or (f.addressee_id=(select auth.uid()) and f.requester_id=recipient_id))
  )
  and not private.is_toby_blocked(sender_id,recipient_id)
);
