# Toby Conversational AI Prototype

## Scope and safety boundary

This prototype lives on `feature/toby-conversational-ai-prototype`. The browser preview is configured to use the separate `Toby Launch Testing` Supabase project (`rycqoqiawdijnfvbcgft`); production remains on its existing Supabase project and has not been changed. Do not merge this branch or deploy to production without explicit approval.

The `toby-chat` Edge Function has been deployed to the staging project only. It is active at version 2 with JWT verification enabled. The Cloudflare Pages Preview environment has `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` configured for staging. No production Cloudflare variables were changed.

## Delivered prototype

The first milestone now includes:

- An authenticated server-side conversational endpoint at `supabase/functions/toby-chat/index.ts`.
- Supabase JWT validation for the signed-in user.
- A bounded conversation history and sanitized current deal-report context.
- OpenAI Responses API integration using server-side `OPENAI_API_KEY`; the browser never receives that key.
- One function tool, `search_toby_deals`, which delegates to the existing `search-deals` Edge Function using the user's bearer JWT and staging anon key.
- A one-search-per-turn limit; the existing search function remains authoritative for search quota and deal validation.
- UI wiring in `src/components/DealConversation.tsx` and `src/App.tsx` for conversational replies and refreshed search results.
- The conversation panel is available from the welcome screen, so users can greet Toby or ask general questions before running a deal search.
- Rate limiting using the shared `../_shared/rateLimit.ts` helper.

The default model is `gpt-5.4-mini`; `TOBY_AI_MODEL` is an optional override. OpenAI API requests are billed separately from a ChatGPT subscription and may incur usage charges. No staging API requests have been made; do not enable live user traffic until the owner has confirmed an acceptable API spending limit. The endpoint requires the staging project's server-side Supabase settings plus `OPENAI_API_KEY` stored in the staging Supabase Edge Function secrets. A GitHub Actions secret is not automatically passed into Supabase Edge Functions. The function allows HTTPS preview hosts under this project's `*.toby-ai-savings-assistant.pages.dev` domain.

## Staging configuration

- Supabase project: `Toby Launch Testing` (`rycqoqiawdijnfvbcgft`), region `us-east-1`.
- Edge Function: `toby-chat`, active version 2, `verify_jwt = true`.
- Edge Function: `search-deals`, active version 6, `verify_jwt = true`; synchronized from the production v33 implementation after the staging migrations were applied.
- Staging migrations applied Dec 16: no-expiry free-search allowance and permanent-free-search label.
- Existing staging functions `search-deals` and `create-checkout-session` remain present.
- Cloudflare Pages Preview build command: `npm run build`; output directory: `dist`.
- Preview environment variables are configured to the staging Supabase URL and anon key.
- Keep `OPENAI_API_KEY`, `TOBY_AI_MODEL`, and `TOBY_CHAT_ALLOWED_ORIGINS` in Supabase staging secrets only. Never commit secrets or paste them into source files.

## Validation still required

The Pages preview deployed successfully for the latest UI commit. GitHub Actions Toby CI also passed. GitHub's commit status API shows five Vercel deployment contexts failing with the explicit description `Account is blocked.` These are Vercel integration statuses, not Cloudflare Worker build failures; the successful Cloudflare Pages preview is a separate deployment. The Vercel account restriction needs owner-side review if those deployments are still required. The deployment/configuration checks do not replace a real signed-in end-to-end conversation test. No staging browser requests to `toby-chat` or `search-deals` were observed in the last 24-hour log review. Before inviting outside testers, validate:

1. Preview loads and authenticates against the staging project only.
2. A no-search conversational turn (for example, a greeting) returns a reply without spending a search.
3. A new deal request calls `search-deals` at most once and respects the user's existing search allowance.
4. Follow-up questions use the supplied report without another search.
5. Missing/expired auth, rate limits, malformed input, disallowed origins, and OpenAI errors fail safely.
6. No production URL, key, database, billing configuration, or live user traffic is touched.

## Automated checks

The `Toby CI` workflow runs lint, type-checking, a production build, and existing PWA, extraction, search-quality, geolocation, Stripe, quota, and isolated PostgreSQL regression checks. It is configured to run on pushes to this prototype branch. Confirm the workflow run is green before treating the branch as test-ready.

## Not included yet

- Persistent conversational memory or preference storage.
- Autonomous agent-to-agent delegation or a personal agent workforce.
- Purchases, subscription changes, or account mutations.
- Production deployment, merging, or live-user exposure.
