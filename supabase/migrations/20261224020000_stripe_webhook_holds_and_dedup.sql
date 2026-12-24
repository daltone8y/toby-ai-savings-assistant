-- ---------------------------------------------------------------------------
-- Stripe refund/dispute holds + webhook event dedup/ordering (fixes 1+3+4).
--
-- ADDITIVE ONLY: two new service-role-only tables plus a replacement
-- effective_plan() that (a) honours an active billing hold and (b) aligns
-- past_due with the webhook's stored plan: past_due keeps Plus only inside
-- the paid period (grace while Stripe retries the card), never beyond it.
-- No existing rows are read, changed or deleted by this migration.
--
-- Why a hold table: previously a full refund wrote plan=free/status=refunded
-- onto the subscriptions row, and the next customer.subscription.updated
-- upsert simply overwrote it back to Plus. A hold is a separate durable row
-- keyed to the refunded/disputed Stripe subscription, so subscription
-- lifecycle upserts for that same subscription cannot erase it. A genuinely
-- new subscription (resubscribe after refund) has a different id and is not
-- held. Dispute-won releases the dispute hold; refund holds are released
-- only manually (there is no Stripe "un-refund").
--
-- stripe_webhook_events records every processed event id (dedup) with its
-- Stripe `created` timestamp and subscription/object linkage, which the
-- webhook uses as an ordering watermark so a stale event cannot overwrite
-- newer state.
--
-- Both tables: RLS enabled, no policies, privileges revoked from
-- public/anon/authenticated. Only the service role (stripe-webhook edge
-- function) may read or write them.
-- ---------------------------------------------------------------------------

create table if not exists public.stripe_billing_holds (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  stripe_customer_id text,
  stripe_subscription_id text,
  stripe_charge_id text,
  stripe_dispute_id text,
  reason text not null check (reason in ('refund', 'dispute')),
  status text not null default 'active' check (status in ('active', 'released')),
  -- The Stripe event that created the hold; unique so a retried webhook
  -- delivery upserts the same hold instead of stacking duplicates.
  event_id text unique,
  event_created bigint,
  amount_cents bigint,
  currency text,
  created_at timestamptz not null default now(),
  released_at timestamptz,
  release_reason text,
  updated_at timestamptz not null default now()
);

create index if not exists stripe_billing_holds_user_status_idx
  on public.stripe_billing_holds (user_id, status);
create index if not exists stripe_billing_holds_subscription_status_idx
  on public.stripe_billing_holds (stripe_subscription_id, status);
create index if not exists stripe_billing_holds_customer_idx
  on public.stripe_billing_holds (stripe_customer_id);
create index if not exists stripe_billing_holds_dispute_idx
  on public.stripe_billing_holds (stripe_dispute_id);

comment on table public.stripe_billing_holds is
  'Durable refund/dispute holds written only by stripe-webhook (service role). An active hold blocks Plus for that Stripe subscription even if later subscription.updated/deleted events arrive.';

alter table public.stripe_billing_holds enable row level security;
revoke all on table public.stripe_billing_holds from public;
revoke all on table public.stripe_billing_holds from anon;
revoke all on table public.stripe_billing_holds from authenticated;
grant select, insert, update, delete on table public.stripe_billing_holds to service_role;

create table if not exists public.stripe_webhook_events (
  event_id text primary key,
  event_type text not null,
  event_created bigint,
  stripe_subscription_id text,
  stripe_customer_id text,
  stripe_object_id text,
  outcome text,
  processed_at timestamptz not null default now()
);

create index if not exists stripe_webhook_events_subscription_created_idx
  on public.stripe_webhook_events (stripe_subscription_id, event_created desc);
create index if not exists stripe_webhook_events_object_created_idx
  on public.stripe_webhook_events (stripe_object_id, event_created desc);

comment on table public.stripe_webhook_events is
  'Processed Stripe webhook event ids for dedup and per-subscription ordering watermark. Written only by stripe-webhook (service role), after successful processing so a 500 retry is never deduped away.';

alter table public.stripe_webhook_events enable row level security;
revoke all on table public.stripe_webhook_events from public;
revoke all on table public.stripe_webhook_events from anon;
revoke all on table public.stripe_webhook_events from authenticated;
grant select, insert, update, delete on table public.stripe_webhook_events to service_role;

-- Effective plan, aligned with the webhook's stored plan:
--   * an active refund/dispute hold on the stored subscription => free,
--     whatever the subscriptions row says;
--   * active/trialing/past_due keep Plus only inside the paid period.
--     past_due inside the period is the card-retry grace window; past_due
--     at/after current_period_end is free. The webhook stores exactly the
--     same rule (billing.ts entitlementPlan), so stored and effective agree;
--   * canceled keeps Plus until the paid period ends.
create or replace function public.effective_plan(p_user_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  s public.subscriptions;
begin
  select * into s from public.subscriptions where user_id = p_user_id;
  if not found then
    return 'free';
  end if;

  if exists (
    select 1
      from public.stripe_billing_holds h
     where h.user_id = p_user_id
       and h.status = 'active'
       and (h.stripe_subscription_id is null
            or s.stripe_subscription_id is null
            or h.stripe_subscription_id = s.stripe_subscription_id)
  ) then
    return 'free';
  end if;

  if s.plan = 'plus'
     and s.status in ('active', 'trialing', 'past_due', 'canceled')
     and s.current_period_end is not null
     and s.current_period_end > now() then
    return 'plus';
  end if;

  return 'free';
end;
$$;

revoke all on function public.effective_plan(uuid) from public;
revoke all on function public.effective_plan(uuid) from anon;
revoke all on function public.effective_plan(uuid) from authenticated;
grant execute on function public.effective_plan(uuid) to service_role;
