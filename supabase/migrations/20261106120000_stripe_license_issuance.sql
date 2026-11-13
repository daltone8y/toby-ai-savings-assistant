-- Stripe license issuance support.
--
-- Purely additive: adds two nullable columns and one partial unique index.
-- No existing row, column, policy or secret is modified, dropped or overwritten.
--
-- `stripe_session_id` is the idempotency anchor: one paid checkout session may
-- produce at most one key, so a retried Stripe webhook cannot issue duplicates.
-- `email` records the buyer so a lost key can be re-sent by hand.

alter table public.license_keys
  add column if not exists stripe_session_id text,
  add column if not exists email text;

-- Partial unique index: rows created before this migration have a NULL
-- session id and are deliberately exempt, so pre-existing manually issued keys
-- keep working untouched.
create unique index if not exists license_keys_stripe_session_id_key
  on public.license_keys (stripe_session_id)
  where stripe_session_id is not null;

comment on column public.license_keys.stripe_session_id is
  'Stripe checkout session that paid for this key; enforces one key per payment.';
comment on column public.license_keys.email is
  'Buyer email captured from the Stripe checkout session, for key re-delivery.';

-- RLS stays enabled with no permissive policy: only the service role (used by
-- the stripe-webhook and claim-license functions) can read or write these rows.
