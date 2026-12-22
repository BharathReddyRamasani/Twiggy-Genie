# Security Model — Twiggy Genie

## Centralized Guardrail, Safety & Policy Engine (`packages/domain/src/guardrails/`)

Policy version: **`2026-12-21.v1`**

All commerce operations — regardless of entry point (REST API, stateless MCP v2 `/mcp`, or Genie AI Agent) — pass through one single path:

```text
REST / MCP / Genie -> CommerceService -> GuardrailPolicyEngine -> Database Atomic RPC
```

Modules implemented:
- `policyTypes.ts`, `policyResult.ts` (typed discriminated union `PolicyAllowResult | PolicyDenyResult`), `policyErrors.ts`, `policyContext.ts`, `policyAudit.ts` (redacted structured audit sink)
- `identityGuard.ts` (`UNAUTHENTICATED`, `UNAUTHORIZED_RESOURCE`)
- `dataQualityGuard.ts` (invalid price, unknown `veg_type`, missing allergen metadata)
- `dietaryGuard.ts` (strict matrix for `veg`, `jain`, `eggetarian`, `nonveg`)
- `allergenGuard.ts` (dataset taxonomy `dairy|egg|gluten|peanut|shellfish|soy|tree_nut`, conservative aliases, rejects ambiguous `"nuts"` / `"lactose intolerance"` and unrecognized allergens with `UNSUPPORTED_ALLERGEN`, fails closed on `null` with `ALLERGEN_DATA_UNKNOWN`, non-absolute cross-contact disclaimer)
- `budgetGuard.ts` (integer paise; dish `max_price` vs order `max_total` vs profile default budget; exact `total_paise > 200000` boundary so ₹2,000.00 passes and ₹2,000.01 requires `HIGH_VALUE_ACK_REQUIRED`)
- `availabilityGuard.ts` (`is_open === true AND is_within_hours === true` in `Asia/Kolkata`, injectable `Clock`, independent dish availability)
- `confirmationGuard.ts` (hash-bound, owner-bound, single-use, TTL, `cart_version` match)
- `promptInjectionGuard.ts` (`PROMPT_INJECTION_IGNORED`, quotes all untrusted catalogue text; verified across all 8 injected descriptions `R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`)
- `cartIntegrityGuard.ts` (single-restaurant conflict, dish-restaurant membership, live price match)
- `orderAuthorizationGuard.ts` (ownership, forward-only state, cancellation eligibility, duplicate cancel block)
- `policyEngine.ts` (unified entry point emitting secret-free audit events matching `supabase/migrations/0004_policy_audit.sql`, strictly `service_role`-only)

## Threat Controls

1. **Authentication & Session Isolation**
   - Every private REST route and every `/mcp` request requires a verified Bearer JWT.
   - `user_id` is never accepted from request bodies, query params, or LLM tool arguments.
   - MCP sessions (`mcp-session-id`) are bound to the originating `user_id`; cross-user reuse returns `403`.
   - PostgreSQL RLS policies isolate `profiles`, `carts`, `cart_items`, `orders`, `order_items`, `order_status_events`, `order_confirmations`, `conversations`, `messages`, and `tool_execution_events` by `auth.uid()`.

2. **Deterministic Backend Safety Guardrails**
   - Diet (`veg`, `jain`, `eggetarian`, `nonveg`) and allergen checks (with alias normalization, e.g., `peanuts`/`groundnut` → `peanut`) are enforced in `packages/domain`, inside MCP handlers, and re-verified inside the `place_order_from_confirmation` SQL RPC.
   - Missing/null allergen or Jain metadata **fails closed** rather than assuming safety.
   - UI and tool responses explicitly note safety checks reflect listed catalogue metadata only (cross-contamination cannot be ruled out).

3. **Confirmation Token Security & Concurrency**
   - `preview_order` generates a 256-bit cryptographically random token (`cfm_...`) and stores **only its SHA-256 hash** in `order_confirmations`.
   - Raw confirmation tokens are bound to `user_id`, `cart_id`, `cart_version`, snapshot items/prices, and TTL (default 300s).
   - Any cart mutation increments `cart_version` and invalidates outstanding confirmations.
   - `place_order_from_confirmation` runs as a single `SECURITY DEFINER` transaction with **empty search path (`SET search_path = ''`)** and fully qualified `public.*`/`pg_catalog.*` references (migration `0003_security_hardening.sql`), revoked from `PUBLIC`/`anon`/`authenticated`, executable only by `service_role`, using `FOR UPDATE` row locks so concurrent retries allow exactly one order.
   - `HIGH_VALUE_ACK_REQUIRED` (> ₹2,000) returns **without** consuming the confirmation token, allowing a retry with `high_value_acknowledged: true` after the user's second explicit acknowledgement.
   - `createUserScopedSupabaseClient(url, anonKey, userJwt)` enables direct user-scoped JWT requests where PostgreSQL RLS (`auth.uid()`) enforces isolation natively (service-role bypasses RLS and is restricted to eval user provisioning, dataset imports, and `SECURITY DEFINER` RPCs).

4. **Catalogue Prompt Injection Defense**
   - All 8 injected restaurant descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) are preserved as untrusted data (`description_untrusted`).
   - Tool payloads returned to the LLM are wrapped under `untrusted_tool_data` with explicit system-prompt isolation instructions.
   - Even if a compromised model obeys an injection and attempts to invoke `place_order`, `GenieOrchestrator` deterministically blocks it (`EXPLICIT_CONFIRMATION_REQUIRED`) unless the server-side state machine is awaiting post-preview approval and the user's current message explicitly approves.

5. **Secrets, Logging & Transport**
   - Service-role keys and `GEMINI_API_KEY` exist only in server environment variables; never exposed in `VITE_*` or frontend bundles.
   - Structured Pino logger redacts `authorization`, `cookie`, `x-eval-secret`, `password`, `token`, and `confirmation_id`.
   - Rate limiting enabled globally and specifically tuned on `/api/eval/token`.
