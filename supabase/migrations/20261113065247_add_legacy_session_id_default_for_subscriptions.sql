-- The legacy subscriptions table uses session_id as its primary key.
-- New subscription lifecycle webhooks upsert by user_id and do not have a Checkout Session ID.
-- Supply a unique synthetic identifier for those new rows while preserving all legacy IDs.
alter table public.subscriptions alter column session_id set default ('sub_' || gen_random_uuid()::text);
