-- Per-user checkout reservation lease (Stripe duplicate-checkout fix).
--
-- Additive only: one new service-role-only table plus one claim function.
-- No existing table, row, policy or grant is changed.
--
-- Why: two tabs (or an abandoned monthly session followed by an annual one)
-- could each create a Stripe Checkout Session and both be paid, producing
-- two billed Toby Plus subscriptions. create-checkout-session now claims
-- this lease atomically BEFORE any Stripe call; the loser gets HTTP 409
-- (or the winner's still-open session URL for a same-interval retry).
-- The lease length matches the Checkout Session expires_at, so an
-- abandoned session can never be paid after the lease frees the user to
-- start a different checkout.

create table if not exists public.checkout_reservations (
  user_id uuid primary key references auth.users (id) on delete cascade,
  reservation_id uuid not null unique,
  billing_interval text not null check (billing_interval in ('month', 'year')),
  status text not null default 'claimed'
    check (status in ('claimed', 'session_created')),
  stripe_customer_id text,
  stripe_session_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null
);

-- Service role only: RLS on with no policies, and no grants to browser roles.
alter table public.checkout_reservations enable row level security;
revoke all on table public.checkout_reservations from public, anon, authenticated;
grant select, insert, update, delete on table public.checkout_reservations to service_role;

-- Atomically claim (or take over an expired) lease for one user.
-- Returns claimed=true with the new reservation, or claimed=false with the
-- still-active reservation that blocks this attempt. The insert and the
-- expired-takeover update are each single statements, so concurrent
-- month+year attempts cannot both win: the primary key serialises the
-- insert, and the takeover update re-checks expires_at under the row lock.
create or replace function public.claim_checkout_reservation(
  p_user_id uuid,
  p_billing_interval text,
  p_lease_seconds integer default 2100
)
returns table (
  claimed boolean,
  reservation_id uuid,
  billing_interval text,
  status text,
  stripe_customer_id text,
  stripe_session_id text,
  expires_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reservation_id uuid := gen_random_uuid();
  v_expires_at timestamptz := now() + make_interval(secs => greatest(p_lease_seconds, 60));
  r public.checkout_reservations;
begin
  if p_billing_interval not in ('month', 'year') then
    raise exception 'invalid billing interval';
  end if;

  insert into public.checkout_reservations (
    user_id, reservation_id, billing_interval, status, expires_at
  ) values (
    p_user_id, v_reservation_id, p_billing_interval, 'claimed', v_expires_at
  )
  on conflict (user_id) do nothing
  returning * into r;

  if found then
    return query select true, r.reservation_id, r.billing_interval, r.status,
      r.stripe_customer_id, r.stripe_session_id, r.expires_at;
    return;
  end if;

  -- A row exists. Take it over only if its lease (and therefore its Stripe
  -- Checkout Session) has expired.
  update public.checkout_reservations as cr
  set reservation_id = v_reservation_id,
      billing_interval = p_billing_interval,
      status = 'claimed',
      stripe_customer_id = null,
      stripe_session_id = null,
      created_at = now(),
      updated_at = now(),
      expires_at = v_expires_at
  where cr.user_id = p_user_id
    and cr.expires_at <= now()
  returning * into r;

  if found then
    return query select true, r.reservation_id, r.billing_interval, r.status,
      r.stripe_customer_id, r.stripe_session_id, r.expires_at;
    return;
  end if;

  select * into r from public.checkout_reservations as cr where cr.user_id = p_user_id;
  return query select false, r.reservation_id, r.billing_interval, r.status,
    r.stripe_customer_id, r.stripe_session_id, r.expires_at;
end;
$$;

revoke all on function public.claim_checkout_reservation(uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.claim_checkout_reservation(uuid, text, integer)
  to service_role;
