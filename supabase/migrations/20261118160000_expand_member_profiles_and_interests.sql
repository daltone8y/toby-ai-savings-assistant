-- Add optional member profile details and interests. Existing profile data is preserved.
alter table public.profiles
  add column if not exists display_name text,
  add column if not exists gender text check (gender in ('male', 'female', 'prefer_not_to_say')),
  add column if not exists age_group text check (age_group in ('under_18', '18_24', '25_34', '35_44', '45_54', '55_64', '65_plus')),
  add column if not exists interests text[] not null default '{}',
  add column if not exists bio text,
  add column if not exists avatar_url text;

comment on column public.profiles.gender is 'Optional self-selected preference used only to personalize deal discovery.';
comment on column public.profiles.age_group is 'Optional broad age range; no date of birth is collected.';
comment on column public.profiles.interests is 'Member-selected deal categories used to personalize the My Deals experience.';
comment on column public.profiles.avatar_url is 'Optional public or signed profile image URL; upload/storage policy is configured separately.';
comment on column public.profiles.bio is 'Optional short member biography; not exposed to other users until social features are enabled.';
