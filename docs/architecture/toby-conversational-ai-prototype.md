# Toby Conversational AI Prototype

## Scope and safety boundary

This prototype lives on `feature/toby-conversational-ai-prototype` and is not deployed. It is intentionally isolated from production. No production database, secrets, Stripe settings, Cloudflare deployment, or live user traffic are changed by this work.

## First milestone

Add a server-side conversational endpoint that:
- authenticates the signed-in user;
- sends the current turn and a small, bounded conversation history to the OpenAI Responses API;
- exposes exactly one read-only-in-intent application tool, Toby's existing `search-deals` function;
- invokes that tool with the user's own JWT so existing profile checks, quota reservation, rate limits, deal extraction and verification remain authoritative;
- gives the model the result so it can explain findings conversationally;
- limits each turn to one deal-search call and does not expose the model API key to the browser.

The first prototype uses the Responses API directly rather than adding an SDK dependency. The endpoint expects server-side `OPENAI_API_KEY` plus the staging project's Supabase environment. It defaults to `gpt-5.4-mini`; `TOBY_AI_MODEL` is an optional override. The model is configurable rather than hard-coded. For initial cost-conscious testing, use `gpt-5.4-mini` (supports the Responses API and function calling); review current model pricing before increasing usage.

## Files

- `supabase/functions/toby-chat/index.ts`: experimental authenticated conversation endpoint.
- `supabase/config.toml`: enables JWT verification for the new function.

## Staging-only setup still required

1. Restore the existing `Toby Launch Testing` Supabase project if it is to be used; it was paused at the time this prototype was started.
2. Configure `OPENAI_API_KEY`, `TOBY_AI_MODEL=gpt-5.4-mini`, and `TOBY_CHAT_ALLOWED_ORIGINS` only in that staging project. Do not paste the API key into chat or commit it to Git.
3. Confirm the staging project's URL and publishable/anon key.
4. Deploy this function only to staging after review and explicit approval.
5. Wire the chat UI to `toby-chat` on a separate preview build configured entirely with the staging Supabase URL and anon key. Do not point a preview at production.
6. Test authentication, tool invocation, quota enforcement, prompt injection resistance, malformed inputs, and no-search conversational turns. Keep deployment disabled until explicit approval; no deployment is part of this prototype work.

## Not included yet

- Persistent memory or preference storage.
- Autonomous agents or agent-to-agent delegation.
- Purchases, billing changes, account mutations, production actions.
- UI wiring, deployment, or changes to production.

## API design

Request: `{ "message": string, "history"?: Array<{ "role": "user" | "assistant", "content": string }> }`

Response: `{ "reply": string, "searched": boolean, "searchResult"?: object }`

The frontend should display `reply` and only render structured deal cards from `searchResult` using the existing deal result types. Do not trust model-generated deal details as authoritative; the raw search result remains the evidence.
