# Toby billing deployment checklist

Toby Plus is sold through Stripe Checkout Sessions created server-side for
the signed-in Toby user (`create-checkout-session`). Do not use any old
generic payment link for new subscriptions, and do not run the removed
`scripts/setup-stripe-test.ts` (it created a $4.99 one-time payment link and
could overwrite the Supabase webhook secret with a test endpoint secret).

## Approved offer (exact)

- **Free:** 10 searches, no expiry (not per month).
- **Toby Plus monthly:** $7.99/month, Stripe price lookup key
  `toby_plus_monthly`, 50 searches/month.
- **Toby Plus annual:** $59.99/year, Stripe price lookup key
  `toby_plus_annual`, 50 searches/month.

Checkout resolves prices by lookup key and refuses any price that is not
exactly the approved amount/currency/interval with `toby_plus=1` metadata.
There is no `STRIPE_PRICE_MONTHLY` price-ID secret; nothing reads one.
Promotion codes are disabled in checkout.

## Test-mode Stripe setup

Run `npm run setup:plans` with a Stripe **test-mode** key
(`sk_test_...`/`rk_test_...`; live keys are refused). It idempotently
ensures the Toby Plus product and both lookup-key prices above exist and
extends the existing `stripe-webhook` endpoint with the events below.
Restricted-key permissions: Products Write, Prices Write,
Webhook Endpoints Write.

Test mode is a separate Stripe environment: test prices, test webhook
endpoint and test secret key, pointed only at the test Supabase project
(`rycqoqiawdijnfvbcgft`). Never copy production secrets into test, never
point a test webhook at production, and confirm the project ref and test
mode before paying with a test card.

Test-mode events are ignored by default. Only the test project sets
`STRIPE_ALLOW_TEST_MODE_EVENTS=true` so test events can be processed end
to end. **Never set that flag in production** — production must keep
rejecting non-livemode events. As defence in depth the handler honours
the flag only when `STRIPE_SECRET_KEY` is itself a test-mode key
(`sk_test_...`/`rk_test_...`): production holds a live key, so even if
the flag were set there by mistake, test events would still be ignored.
A missing or unrecognised key also fails closed (test events ignored).

## Supabase Edge Function secrets

Set these in the Supabase project being deployed (test secrets on the test
project, live secrets only on production, after test E2E passes):

- `STRIPE_SECRET_KEY`: Stripe secret key for that environment/mode. Also
  used by `stripe-webhook` to re-read subscription state from Stripe.
- `STRIPE_WEBHOOK_SECRET`: signing secret for that environment's Stripe
  webhook endpoint.
- `TOBY_APP_URL`: canonical deployed Toby app URL, no trailing slash.
- `STRIPE_ALLOW_TEST_MODE_EVENTS`: test project only, see above. Leave
  unset in production (and it is inert there anyway unless the secret
  key is a test-mode key, which it must never be).
- Optional: `STRIPE_PRODUCT_ID` (webhook rejects Plus prices from any other
  product), `STRIPE_PRICE_MONTHLY_LOOKUP_KEY` /
  `STRIPE_PRICE_ANNUAL_LOOKUP_KEY` (default `toby_plus_monthly` /
  `toby_plus_annual`), `ALLOWED_ORIGINS`.

Supabase supplies `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and
`SUPABASE_SERVICE_ROLE_KEY` to Edge Functions.

## Required database migrations

Apply all migrations in `supabase/migrations/` in timestamp order,
including `20261208160000_toby_free_searches_no_expiry.sql` (10 free
searches, no expiry) and
`20261224010000_checkout_reservations.sql` (per-user checkout reservation
lease claimed atomically before Stripe, so concurrent monthly+annual
checkouts cannot both be paid; the Checkout Session `expires_at` is
aligned to the lease) and
`20261224020000_stripe_webhook_holds_and_dedup.sql` (service-role-only
`stripe_billing_holds` + `stripe_webhook_events`, RLS enabled with no
client policies, plus an `effective_plan()` that honours holds and the
past_due grace rule below). Migrations are additive; never edit an
applied one. Apply the holds/dedup migration **before** deploying a
`stripe-webhook` build that reads those tables on every event.

Billing rules the holds migration + webhook implement together:

- **Refund/dispute hold:** a full refund or opened dispute ends/suspends
  Plus immediately and writes a durable hold for that Stripe subscription,
  so a later `customer.subscription.updated`/`deleted` for the same
  subscription cannot restore Plus. Resubscribing creates a new
  subscription id and is not held. A dispute won releases the dispute
  hold; refund holds are released only manually.
- **Full refund cancels** the Stripe subscription (not just the local
  row), so it cannot renew. A dispute lost also cancels; a dispute opened
  only suspends Plus while it is contested. Disputes are resolved
  charge -> invoice -> subscription (real dispute objects carry no
  `customer` field).
- **past_due grace:** `past_due` keeps Plus only inside the paid period
  (while Stripe retries the card). At/after `current_period_end`,
  `past_due` is Free. The stored plan and `effective_plan()` use the same
  rule.
- **Dedup/ordering:** processed event ids are recorded after successful
  processing; replays are ignored and stale subscription events cannot
  overwrite newer state. Stripe re-read or database failures return a
  retryable 500 (event not recorded) so Stripe retries.
- **Duplicate-subscription safeguard:** checkout reservation should prevent
  duplicates, but if the webhook still sees a second active/trialing
  approved-price ($7.99/mo or $59.99/yr) subscription for a user who
  already has a different active/trialing subscription, it writes a durable
  refund hold for the duplicate, cancels the duplicate (newest) in Stripe,
  and refunds its paid charge in full with reason `duplicate`. The original
  subscription and local row are kept. Replays/retries are idempotent
  (pending hold + Stripe cancelled/refunded state + deterministic refund
  idempotency key), and any Stripe/database failure returns a retryable 500
  so Stripe redelivers until the cancel+refund completes. Duplicates at an
  unapproved price, or while the original is past_due/incomplete/unpaid/
  paused, are ignored without refund for manual review. The Stripe secret
  key used by `stripe-webhook` must be allowed to cancel subscriptions and
  create refunds.

## Required Stripe webhook events

Configure the Stripe webhook (same mode as the secret key) to call:

`https://<PROJECT_REF>.supabase.co/functions/v1/stripe-webhook`

Subscribe to exactly the events the handler acts on:

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`
- `charge.refunded`
- `charge.dispute.created`
- `charge.dispute.closed`

Without the `charge.*` events, refunds and disputes never reach the
handler. Set the endpoint signing secret as `STRIPE_WEBHOOK_SECRET`.

## Deploy these Edge Functions

- `create-checkout-session` — `verify_jwt = true`
- `create-customer-portal-session` — `verify_jwt = true`
- `stripe-webhook` — `verify_jwt = false` (Stripe signature verified
  inside the handler; Stripe cannot present a Supabase JWT)
- `search-deals` — `verify_jwt = true`
- `unlock-deal` — `verify_jwt = true`
- `claim-license` — `verify_jwt = false` (legacy lifetime-key recovery only)

Apply the checkout-reservations migration **before** deploying a
`create-checkout-session` build that claims reservations.

## Test before accepting real payments

In test mode (test project only, with `STRIPE_ALLOW_TEST_MODE_EVENTS=true` there):

1. Register a new test user and complete the required profile.
2. Confirm the user gets 10 free searches with no expiry.
3. Monthly checkout ($7.99, test card 4242…): session carries the user's
   Supabase UUID in `client_reference_id`/metadata, an explicit Stripe
   customer (never `customer_email`), and an `expires_at` about 35 minutes
   out. Webhook grants Plus / 50 searches per month; portal opens;
   cancel-at-period-end keeps Plus until period end.
4. Annual checkout ($59.99) for a second test user, same checks.
5. Concurrent monthly+annual attempts for one user: exactly one session is
   created, the loser gets 409; a same-interval retry returns the open
   session; an abandoned session blocks the other interval until it
   expires.
6. Negatives: cancelled/declined checkout grants nothing; duplicate
   checkout while subscribed is 409; webhook resend is harmless. If a
   second active subscription is created anyway (test mode), the webhook
   cancels and refunds the duplicate and keeps the original.
7. Full refund ends Plus immediately, cancels the Stripe subscription,
   and a later subscription update does not restore Plus; resubscribing
   grants Plus on the new subscription. Opened dispute suspends Plus,
   dispute won restores it, dispute lost ends it and cancels. Partial
   refund does not change Plus. `past_due` inside the paid period keeps
   Plus; after period end it is Free.
8. Verify another user cannot read or change the first user's profile,
   subscription, or checkout reservation.

Local regression checks (no Stripe account needed):
`npm run check:stripe-billing` and `npm run check:checkout-reservation`.

Do not switch to live Stripe keys until every test passes.
