-- Security and query-plan hardening for Toby member features.
-- Tested against the isolated Toby Launch Testing project before production rollout.
-- The three member lookup/list RPCs intentionally use SECURITY DEFINER to return
-- only explicitly selected fields; they are authenticated-only, have an empty
-- search_path, and qualify all non-system objects.
revoke all on function public.bump_daily(date,text) from public,anon,authenticated;
revoke all on function public.bump_pass(text,text,integer) from public,anon,authenticated;
revoke all on function public.search_toby_member(text) from public,anon;
revoke all on function public.list_toby_connections() from public,anon;
revoke all on function public.list_toby_shared_deals() from public,anon;
grant execute on function public.search_toby_member(text) to authenticated;
grant execute on function public.list_toby_connections() to authenticated;
grant execute on function public.list_toby_shared_deals() to authenticated;

create index if not exists toby_blocks_blocked_id_idx on public.toby_blocks(blocked_id);
create index if not exists toby_deal_shares_sender_id_idx on public.toby_deal_shares(sender_id);

-- Evaluate auth.uid() once per statement rather than once per candidate row.
drop policy if exists "Users can insert their own Toby profile" on public.profiles;
create policy "Users can insert their own Toby profile" on public.profiles for insert to authenticated with check ((select auth.uid())=id);
drop policy if exists "Users can read their own Toby profile" on public.profiles;
create policy "Users can read their own Toby profile" on public.profiles for select to authenticated using ((select auth.uid())=id);
drop policy if exists "Users can update their own Toby profile" on public.profiles;
create policy "Users can update their own Toby profile" on public.profiles for update to authenticated using ((select auth.uid())=id) with check ((select auth.uid())=id);
drop policy if exists subscriptions_select_own on public.subscriptions;
create policy subscriptions_select_own on public.subscriptions for select to authenticated using ((select auth.uid())=user_id);

drop policy if exists "Members can read their own profile photos" on storage.objects;
create policy "Members can read their own profile photos" on storage.objects for select to authenticated using (bucket_id='toby-profile-photos' and (storage.foldername(name))[1]=(select auth.uid())::text);
drop policy if exists "Members can upload their own profile photos" on storage.objects;
create policy "Members can upload their own profile photos" on storage.objects for insert to authenticated with check (bucket_id='toby-profile-photos' and (storage.foldername(name))[1]=(select auth.uid())::text);
drop policy if exists "Members can update their own profile photos" on storage.objects;
create policy "Members can update their own profile photos" on storage.objects for update to authenticated using (bucket_id='toby-profile-photos' and (storage.foldername(name))[1]=(select auth.uid())::text) with check (bucket_id='toby-profile-photos' and (storage.foldername(name))[1]=(select auth.uid())::text);
drop policy if exists "Members can delete their own profile photos" on storage.objects;
create policy "Members can delete their own profile photos" on storage.objects for delete to authenticated using (bucket_id='toby-profile-photos' and (storage.foldername(name))[1]=(select auth.uid())::text);

drop policy if exists "Members can view friendship requests involving them" on public.toby_friendships;
create policy "Members can view friendship requests involving them" on public.toby_friendships for select to authenticated using ((select auth.uid())=requester_id or (select auth.uid())=addressee_id);
drop policy if exists "Members can send friend requests" on public.toby_friendships;
create policy "Members can send friend requests" on public.toby_friendships for insert to authenticated with check ((select auth.uid())=requester_id and addressee_id<>(select auth.uid()) and status='pending');
drop policy if exists "Recipients can accept or decline incoming requests" on public.toby_friendships;
create policy "Recipients can accept or decline incoming requests" on public.toby_friendships for update to authenticated using ((select auth.uid())=addressee_id and status='pending') with check ((select auth.uid())=addressee_id and status in ('accepted','declined'));
drop policy if exists "Requesters can cancel pending requests" on public.toby_friendships;
create policy "Requesters can cancel pending requests" on public.toby_friendships for delete to authenticated using ((select auth.uid())=requester_id and status='pending');

drop policy if exists "Members can view their own block list" on public.toby_blocks;
create policy "Members can view their own block list" on public.toby_blocks for select to authenticated using ((select auth.uid())=blocker_id);
drop policy if exists "Members can block accounts" on public.toby_blocks;
create policy "Members can block accounts" on public.toby_blocks for insert to authenticated with check ((select auth.uid())=blocker_id and blocked_id<>(select auth.uid()));
drop policy if exists "Members can unblock accounts" on public.toby_blocks;
create policy "Members can unblock accounts" on public.toby_blocks for delete to authenticated using ((select auth.uid())=blocker_id);

drop policy if exists "Members can view deals shared with or by them" on public.toby_deal_shares;
create policy "Members can view deals shared with or by them" on public.toby_deal_shares for select to authenticated using ((select auth.uid())=sender_id or (select auth.uid())=recipient_id);
drop policy if exists "Members can share deals with accepted friends" on public.toby_deal_shares;
create policy "Members can share deals with accepted friends" on public.toby_deal_shares for insert to authenticated with check (
 sender_id=(select auth.uid())
 and exists(select 1 from public.toby_friendships f where f.status='accepted'
   and ((f.requester_id=(select auth.uid()) and f.addressee_id=recipient_id)
     or (f.addressee_id=(select auth.uid()) and f.requester_id=recipient_id)))
 and not exists(select 1 from public.toby_blocks b where
   (b.blocker_id=(select auth.uid()) and b.blocked_id=recipient_id)
   or (b.blocker_id=recipient_id and b.blocked_id=(select auth.uid())))
);

create or replace function public.search_toby_member(search_username text)
returns table(id uuid,username text,display_name text,city text,state text)
language sql security definer set search_path='' stable as $$
 select p.id,p.username,coalesce(nullif(p.display_name,''),p.first_name),p.city,p.state
 from public.profiles p
 where auth.uid() is not null and lower(p.username)=lower(trim(search_username))
 and p.id<>auth.uid()
 and not exists(select 1 from public.toby_blocks b where
  (b.blocker_id=auth.uid() and b.blocked_id=p.id) or (b.blocker_id=p.id and b.blocked_id=auth.uid()))
 limit 1;
$$;
create or replace function public.list_toby_connections()
returns table(friendship_id uuid,member_id uuid,username text,display_name text,city text,state text,status text,direction text)
language sql security definer set search_path='' stable as $$
 select f.id,p.id,p.username,coalesce(nullif(p.display_name,''),p.first_name),p.city,p.state,f.status,
 case when f.requester_id=auth.uid() then 'outgoing' else 'incoming' end
 from public.toby_friendships f
 join public.profiles p on p.id=case when f.requester_id=auth.uid() then f.addressee_id else f.requester_id end
 where auth.uid() is not null and (f.requester_id=auth.uid() or f.addressee_id=auth.uid())
 and not exists(select 1 from public.toby_blocks b where
  (b.blocker_id=auth.uid() and b.blocked_id=p.id) or (b.blocker_id=p.id and b.blocked_id=auth.uid()))
 order by f.created_at desc;
$$;
create or replace function public.list_toby_shared_deals()
returns table(share_id uuid,sender_username text,sender_name text,deal_snapshot jsonb,shared_at timestamptz)
language sql security definer set search_path='' stable as $$
 select s.id,p.username,coalesce(nullif(p.display_name,''),p.first_name),s.deal_snapshot,s.created_at
 from public.toby_deal_shares s join public.profiles p on p.id=s.sender_id
 where auth.uid() is not null and s.recipient_id=auth.uid()
 order by s.created_at desc limit 50;
$$;
revoke all on function public.search_toby_member(text) from public,anon;
revoke all on function public.list_toby_connections() from public,anon;
revoke all on function public.list_toby_shared_deals() from public,anon;
grant execute on function public.search_toby_member(text) to authenticated;
grant execute on function public.list_toby_connections() to authenticated;
grant execute on function public.list_toby_shared_deals() to authenticated;

-- Read the current user's quota with normal RLS rather than elevated privileges.
create or replace function public.get_my_quota()
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
 v_uid uuid:=auth.uid();
 v_plan text:='free';
 v_limit integer:=5;
 v_used integer:=0;
 v_period date:=public.current_period_start();
 v_sub public.subscriptions;
begin
 if v_uid is null then raise exception 'Not authenticated' using errcode='42501'; end if;
 select * into v_sub from public.subscriptions where user_id=v_uid;
 if found and v_sub.plan='plus' and
   v_sub.status in ('active','trialing','canceled') and
   v_sub.current_period_end is not null and v_sub.current_period_end>now()
 then v_plan:='plus'; v_limit:=50; end if;
 if v_plan='plus' then
  select coalesce(used,0) into v_used from public.search_usage where user_id=v_uid and period_start=v_period;
  v_used:=coalesce(v_used,0);
  return jsonb_build_object('plan',v_plan,'limit',v_limit,'used',v_used,'remaining',greatest(v_limit-v_used,0),
   'periodType','monthly','periodStart',v_period,'periodEnd',(v_period+interval '1 month')::date);
 end if;
 select coalesce(used,0) into v_used from public.free_trial_usage where user_id=v_uid;
 v_used:=coalesce(v_used,0);
 return jsonb_build_object('plan','free','limit',5,'used',v_used,'remaining',greatest(5-v_used,0),'periodType','lifetime');
end; $$;
revoke all on function public.get_my_quota() from public,anon;
grant execute on function public.get_my_quota() to authenticated;
