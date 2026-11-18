-- Private member photos and a minimal friend/share foundation.
-- No live database changes occur until this migration is deliberately applied.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('toby-profile-photos', 'toby-profile-photos', false, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false, file_size_limit = 5242880, allowed_mime_types = array['image/jpeg','image/png','image/webp'];

create policy "Members can read their own profile photos"
on storage.objects for select to authenticated
using (bucket_id = 'toby-profile-photos' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "Members can upload their own profile photos"
on storage.objects for insert to authenticated
with check (bucket_id = 'toby-profile-photos' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "Members can update their own profile photos"
on storage.objects for update to authenticated
using (bucket_id = 'toby-profile-photos' and (storage.foldername(name))[1] = auth.uid()::text)
with check (bucket_id = 'toby-profile-photos' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "Members can delete their own profile photos"
on storage.objects for delete to authenticated
using (bucket_id = 'toby-profile-photos' and (storage.foldername(name))[1] = auth.uid()::text);

create table if not exists public.toby_friendships (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references auth.users(id) on delete cascade,
  addressee_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted','declined')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint toby_friendships_no_self check (requester_id <> addressee_id),
  constraint toby_friendships_unique_pair unique (requester_id, addressee_id)
);

create index if not exists toby_friendships_addressee_status_idx on public.toby_friendships(addressee_id, status);
create index if not exists toby_friendships_requester_status_idx on public.toby_friendships(requester_id, status);
-- Treat the pair as unordered so two members cannot create duplicate requests in opposite directions.
create unique index if not exists toby_friendships_unique_unordered_pair
  on public.toby_friendships (least(requester_id, addressee_id), greatest(requester_id, addressee_id));
alter table public.toby_friendships enable row level security;

create policy "Members can view friendship requests involving them"
on public.toby_friendships for select to authenticated
using (requester_id = auth.uid() or addressee_id = auth.uid());

create policy "Members can send friend requests"
on public.toby_friendships for insert to authenticated
with check (requester_id = auth.uid() and addressee_id <> auth.uid() and status = 'pending');

create policy "Recipients can accept or decline incoming requests"
on public.toby_friendships for update to authenticated
using (addressee_id = auth.uid() and status = 'pending')
with check (addressee_id = auth.uid() and status in ('accepted','declined'));

create policy "Requesters can cancel pending requests"
on public.toby_friendships for delete to authenticated
using (requester_id = auth.uid() and status = 'pending');

create table if not exists public.toby_blocks (
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  constraint toby_blocks_no_self check (blocker_id <> blocked_id)
);
alter table public.toby_blocks enable row level security;

create policy "Members can view their own block list"
on public.toby_blocks for select to authenticated
using (blocker_id = auth.uid());

create policy "Members can block accounts"
on public.toby_blocks for insert to authenticated
with check (blocker_id = auth.uid() and blocked_id <> auth.uid());

create policy "Members can unblock accounts"
on public.toby_blocks for delete to authenticated
using (blocker_id = auth.uid());

create table if not exists public.toby_deal_shares (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  deal_snapshot jsonb not null,
  created_at timestamptz not null default now(),
  constraint toby_deal_shares_no_self check (sender_id <> recipient_id)
);
create index if not exists toby_deal_shares_recipient_created_idx on public.toby_deal_shares(recipient_id, created_at desc);
alter table public.toby_deal_shares enable row level security;

create policy "Members can view deals shared with or by them"
on public.toby_deal_shares for select to authenticated
using (sender_id = auth.uid() or recipient_id = auth.uid());

create policy "Members can share deals with accepted friends"
on public.toby_deal_shares for insert to authenticated
with check (
  sender_id = auth.uid()
  and exists (
    select 1 from public.toby_friendships f
    where f.status = 'accepted'
      and ((f.requester_id = auth.uid() and f.addressee_id = recipient_id)
        or (f.addressee_id = auth.uid() and f.requester_id = recipient_id))
  )
  and not exists (
    select 1 from public.toby_blocks b
    where (b.blocker_id = auth.uid() and b.blocked_id = recipient_id)
       or (b.blocker_id = recipient_id and b.blocked_id = auth.uid())
  )
);

grant select, insert, delete on public.toby_friendships to authenticated;
-- Recipients may change only the request status/timestamp, never rewrite either member ID.
revoke update on public.toby_friendships from authenticated;
grant update (status, updated_at) on public.toby_friendships to authenticated;
grant select, insert, delete on public.toby_blocks to authenticated;
grant select, insert on public.toby_deal_shares to authenticated;
