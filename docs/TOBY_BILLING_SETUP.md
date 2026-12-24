# Toby billing deployment checklist

The application code uses Stripe Checkout Sessions created server-side for the signed-in Toby user. Do not use the old generic lifetime payment link for new subscriptions.

Approved offer: Free = 10 searches (no expiry). Toby Plus = **$7.99/month** (lookup key `toby_plus_monthly`) or **$59.99/year** (lookup key `toby_plus_annual`), 50 searches per paid month. Prices are resolved by lookup key; there is no `STRIPE_PRICE_MONTHLY` secret to copy.

## Test-mode Stripe setup

Use the isolated **Toby Launch Testing** Supabase project (`rycqoqiawdijnfvbcgft`) with Stripe **test-mode** keys, test prices at exactly $7.99/month and $59.99/year with the lookup keys above, and a test webhook endpoint pointing at the TEST project's `stripe-webhook` function. Never copy production secrets or URLs into the test project, and never point a test webhook at production.

Test-mode events are ignored by default. Only the test project sets `STRIPE_ALLOW_TEST_MODE_EVENTS=true` so test events can be processed end to end. **Never set that flag in production** — production must keep rejecting non-livemode events.

## Supabase Edge Function secrets

Set these secrets in the Toby Supabase project before deploying the edge functions:

- `STRIPE_SECRET_KEY`: Stripe secret key for the environment being deployed (test-mode key on the test project, live key only in production). Required by `stripe-webhook`: it re-reads subscription/charge/invoice state, resolves disputes via their charge, and cancels the Stripe subscription on a full refund.
- `STRIPE_WEBHOOK_SECRET`: signing secret for the Stripe webhook endpoint in the same environment.
- `STRIPE_PRODUCT_ID`: optional expected Toby Plus product id; when set, prices from any other product never grant Plus.
- `STRIPE_ALLOW_TEST_MODE_EVENTS`: test project only, see above. Leave unset in production.
- `TOBY_APP_URL`: canonical deployed Toby app URL, with no trailing slash.

Supabase supplies `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` to Edge Functions.

## Required database migrations

Apply the Toby migrations in timestamp order, including
`20261224010000_stripe_webhook_holds_and_dedup.sql`, which adds the
service-role-only `stripe_billing_holds` and `stripe_webhook_events` tables
(RLS enabled, no client policies) and aligns `effective_plan()` with the
webhook. Apply the migration **before** deploying the updated
`stripe-webhook`, which reads/writes those tables on every event.

Billing rules the migration + webhook implement together:

- **Refund/dispute hold:** a full refund or opened dispute ends Plus
  immediately and writes a durable hold for that Stripe subscription, so a
  later `customer.subscription.updated`/`deleted` for the same subscription
  cannot restore Plus. Resubscribing creates a new subscription id and is
  not held. A dispute won releases the dispute hold; refund holds are
  released only manually.
- **Full refund cancels** the Stripe subscription (not just the local row),
  so it cannot renew. A dispute lost also cancels; a dispute opened only
  suspends Plus while it is contested.
- **past_due grace:** `past_due` keeps Plus only inside the paid period
  (while Stripe retries the card). At/after `current_period_end`,
  `past_due` is Free. The stored plan and `effective_plan()` use the same
  rule.
- **Dedup/ordering:** processed event ids are recorded after successful
  processing; replays are ignored and stale subscription events cannot
  overwrite newer state. Stripe re-read or database failures return a
  retryable 500 (event not recorded) so Stripe retries.

## Required Stripe webhook events

Configure the Stripe webhook to call:

`https://<PROJECT_REF>.supabase.co/functions/v1/stripe-webhook`

Subscribe to:

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`
- `charge.refunded`
- `charge.dispute.created`
- `charge.dispute.closed`

Without the `charge.*` events, refunds and disputes never reach the
handler. The webhook must use the same Stripe environment as the checkout
secret. Set its signing secret as `STRIPE_WEBHOOK_SECRET`.

## Deploy these Edge Functions

Deploy:

- `create-checkout-session`
- `create-customer-portal-session`
- `stripe-webhook` (verify_jwt = false; authenticity is the Stripe signature)
- `search-deals`
- `unlock-deal`
- `claim-license` (legacy lifetime-key recovery only)

Keep JWT verification enabled for `create-checkout-session`,
`create-customer-portal-session`, `search-deals`, and `unlock-deal`.

## Test before accepting real payments

On the test project with Stripe test mode (see above):

1. Register a new test user and complete the required profile.
2. Confirm the user receives 10 free searches.
3. Complete a monthly test checkout (4242…) and confirm Plus + 50 searches; repeat for annual with a second user.
4. Cancel at period end in the portal and verify Plus remains until `current_period_end`.
5. Simulate `past_due` inside the paid period (Plus kept) and after period end (Free).
6. Full-refund a subscription: Plus ends immediately, the Stripe subscription is cancelled, and a later subscription update does not restore Plus. Resubscribe and confirm Plus returns on the new subscription.
7. Open a dispute: Plus suspends. Close it won: Plus returns. (Dispute lost: Plus ends and the subscription is cancelled.)
8. Resend a webhook event from the Stripe dashboard: it is deduped and changes nothing.
9. Verify another user cannot read or change the first user's profile or subscription.

Do not switch to live Stripe keys until every test passes.
