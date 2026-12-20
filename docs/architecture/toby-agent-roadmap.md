# Toby AI Agent Roadmap

Status: proposed architecture only. This document does not enable new agents, API usage, autonomous actions, or production traffic.

## Product goal

Make Toby feel like a capable savings detective: understand what a person is trying to save on, find relevant offers, check whether the evidence supports the offer, compare the real value, and explain the result in plain language.

The existing search pipeline remains the source of truth for deal discovery, quota reservation, extraction, location, and verification. AI agents must not bypass it.

## Recommended architecture

Start with one conversation orchestrator and bounded specialist capabilities. Do not launch several independent model calls for every message. A specialist should initially be a deterministic module or a tool invoked by the orchestrator; promote it to a separate model-backed agent only when measured quality justifies the extra latency and API cost.

### 1. Toby Conversation Orchestrator

- Owns the conversation and decides whether the user needs an explanation, a new search, a comparison, or a follow-up.
- Uses the current report for follow-up questions instead of spending another search.
- Calls the existing `search-deals` endpoint at most once for a new-search turn.
- Preserves the user's signed-in identity and the existing Free/Plus quota rules.
- Does not make purchases, change subscriptions, or perform account actions.

### 2. Deal Discovery capability

- Converts natural-language requests into concise search queries.
- Carries through user-selected category, merchant, city/state, and ZIP context when available.
- Prefers nearby, relevant results and clearly labels national or outside-area offers.
- Rejects greetings, jokes, vague conversation, and non-shopping questions as searches.
- Delegates actual research to the existing `search-deals` function; it does not create a parallel search or quota path.

### 3. Offer Verification capability

- Checks that the source supports the claimed offer, code, restrictions, expiration, and redemption steps.
- Distinguishes verified, partially verified, and unverified information.
- Never invents coupon codes, savings amounts, availability, or expiration dates.
- Flags stale, duplicated, irrelevant, or suspicious results for exclusion or clear labeling.

### 4. Locality capability

- Uses the profile's city/state for broad local relevance and ZIP-based location only when the user has supplied it.
- Shows exact mileage only when the existing geo pipeline has enough precision and a usable deal address.
- Never infers or exposes a street address.
- Provides a map/directions link only when the source data supports it.

### 5. Savings Comparison capability

- Compares offers using source-backed price and savings information.
- Explains trade-offs such as minimum spend, membership requirements, delivery fees, and distance when those facts are available.
- Labels estimates as estimates and avoids ranking offers on unsupported savings claims.

### 6. Preference and Memory capability (later phase)

- May remember explicit shopping preferences, favorite merchants, and categories after the user has a clear way to review and change them.
- Must not store payment details, passwords, sensitive personal information, or raw conversations by default.
- Must not use remembered preferences to silently narrow or alter a search.

## Safety, cost, and quota rules

- Every new deal search goes through the existing authenticated `search-deals` endpoint.
- Free remains 10 lifetime searches; Plus remains 50 searches per paid month.
- Greetings and report follow-ups do not consume a search.
- No agent can reserve, release, or alter quota directly.
- Set a server-side API spending ceiling and request/response token limits before enabling real users.
- Keep provider keys in Supabase Edge Function secrets only.
- Use short bounded context, rate limits, and `store: false` where supported.
- No autonomous purchases, checkout initiation, subscription changes, or production database mutations.
- Log operational outcomes and error codes without storing unnecessary conversation content.

## Delivery sequence

### Phase 0 — Stabilize the current prototype

- Confirm the staging OpenAI secret is configured without exposing its value.
- Run a signed-in staging greeting and confirm quota is unchanged.
- Run one real staging deal search and confirm exactly one search is consumed.
- Ask a follow-up and confirm no additional search is consumed.
- Test expired sessions, malformed requests, rate limits, and safe failure paths.
- Verify that preview requests target only the staging Supabase project.

### Phase 1 — Improve quality without multiplying model calls

- Add explicit intent tests for greetings, vague prompts, follow-ups, and genuine shopping requests.
- Add regression cases for bogus coupon-code extraction and irrelevant national results.
- Improve evidence summaries and confidence explanations.
- Measure search usefulness, false-positive rate, and quota consumption.

### Phase 2 — Add specialist capabilities

- Implement discovery, verification, locality, and comparison as bounded modules/tools around the existing search pipeline.
- Add fixtures and regression tests for each capability.
- Keep the orchestrator as the only model-backed coordinator initially.

### Phase 3 — Controlled rollout

- Enable only after a spending limit is configured and staging acceptance tests pass.
- Start with a small, explicitly invited test group.
- Monitor API cost, latency, errors, search consumption, and user-reported result quality.
- Keep a fast disable switch for conversational AI that does not affect ordinary deal search.

### Phase 4 — Persistent preferences and advanced agents

- Design consent, review, deletion, and retention controls before persistent memory.
- Evaluate whether separate model-backed agents materially improve measured results.
- Do not add autonomous purchasing or billing actions without a separate product and security review.

## Acceptance criteria before production

- All automated checks pass on the release commit.
- Signed-in staging tests prove no-search greetings, one-search deal requests, and no-search follow-ups.
- Search quota and billing regression tests pass.
- The AI key and spending ceiling are confirmed server-side.
- Preview and production environment separation is verified.
- Security warnings are reviewed against actual function permissions and intended access; do not blindly revoke RPC execution.
- The owner explicitly approves production rollout.
