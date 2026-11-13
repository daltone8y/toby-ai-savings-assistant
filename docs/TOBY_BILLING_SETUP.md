# Toby billing deployment checklist

The application code now uses Stripe Checkout Sessions created server-side for the signed-in Toby user. Do not use the old generic lifetime payment link for new subscriptions.

## Test-mode Stripe setup

Run `npm run setup:plans` with a Stripe test-mode key to ensure the Toby Plus $4.99/month recurring price exists and extend the existing webhook subscriptions. The script does not create payment links or deactivate unrelated Stripe prices or links. Copy its `STRIPE_PRICE_MONTHLY` output into the Supabase Edge Function secrets. The app uses authenticated Checkout Sessions; it does not use standalone payment-link environment variables.

## Supabase Edge Function secrets

Set these secrets in the Toby Supabase project before deploying the edge functions:

- `STRIPE_SECRET_KEY`: Stripe secret key for the environment being deployed. Use a test-mode key for initial verification.
- `STRIPE_PRICE_MONTHLY`: Stripe recurring Price ID for exactly USD 4.99/month.
- `STRIPE_WEBHOOK_SECRET`: signing secret for the Stripe webhook endpoint.
- `TOBY_APP_URL`: canonical deployed Toby app URL, with no trailing slash.

Supabase supplies `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` to Edge Functions.

## Required database migrations

Apply the Toby migrations in timestamp order, including:

- `20261107120000_accounts_profiles_subscriptions.sql`
- `20261113000000_toby_profiles.sql`
- `20261113010000_toby_plus_entitlement.sql`
- `20261113064355_toby_search_quota_subscription_compat.sql`
- `20261113064401_secure_toby_quota_function_search_paths.sql`
- `20261113064750_revoke_unused_get_my_quota_rpc.sql`
- `20261113064820_restore_authenticated_own_quota_rpc.sql`
- `20261113065043_secure_invoker_own_quota_lookup.sql`
- `20261113065247_add_legacy_session_id_default_for_subscriptions.sql`
- `20261113070000_grant_service_role_unlock_rpcs.sql`

The final migration ensures unpaid/past-due subscriptions revert to the free plan. Canceled subscriptions retain Plus only through their paid period end.

## Required Stripe webhook events

Configure the Stripe webhook to call:

`https://<PROJECT_REF>.supabase.co/functions/v1/stripe-webhook`

Subscribe to:

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`

The webhook must use the same Stripe environment as the checkout secret and price ID. Set its signing secret as `STRIPE_WEBHOOK_SECRET`.

## Deploy these Edge Functions

Deploy:

- `create-checkout-session`
- `stripe-webhook`
- `search-deals`
- `unlock-deal`
- `claim-license` (legacy lifetime-key recovery only)

Keep JWT verification enabled for `create-checkout-session`, `search-deals`, and `unlock-deal`. Stripe webhook signature verification is handled inside `stripe-webhook`, so its gateway JWT verification remains disabled.

## Test before accepting real payments

1. Register a new test user and complete the required profile.
2. Confirm the user receives 5 free successful searches per UTC calendar month.
3. Start Stripe test checkout and confirm the Checkout Session contains the user's Supabase UUID in `client_reference_id` and subscription metadata.
4. Complete a test payment and confirm the webhook creates/updates that same user's `subscriptions` row.
5. Confirm the account receives 50 searches per month and can reveal promo codes.
6. Simulate cancellation and verify Plus remains active only until `current_period_end`.
7. Simulate `past_due` / `unpaid` and verify the account returns to the free allowance.
8. Verify another user cannot read or change the first user's profile or subscription.

Do not switch to live Stripe keys until every test passes.
