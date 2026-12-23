# Twiggy Genie — Partial Feature Completion & Production Hardening Report

**Date:** `2026-12-23`  
**Git Baseline:** `main` @ `dcfb383` (`54` total uncommitted files after this pass; zero prior work discarded, zero commits/pushes made)  
**MCP Contract Check:** Exact **8** MCP v2 tools unchanged (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`)  
**Dataset Integrity Check:** `restaurants = 120`, `dishes = 3,000` (unchanged)

---

## 1. Evaluation Engine Completion (`evals/runner/evaluator.ts`, `evals/runner/run-evals.ts`)
- **Previous problem:** Written only to local files (`evals/reports/*`), never persisted to `public.eval_runs`; `dietV` and `allergenV` were initialized to `0` and never incremented.
- **Root cause:** Missing deterministic assertion layer inspecting cart/preview/card/trace payloads and missing DB upsert helper.
- **Files modified / added:**
  - `evals/runner/evaluator.ts` (new pure deterministic checker)
  - `evals/runner/run-evals.ts` (upgraded CLI, resumability, DB persistence)
  - `packages/database/src/policyAuditSink.ts` (`upsertEvalRunPg`, `upsertEvalRunSupabase`)
  - `apps/server/src/config.ts`, `render.yaml`, `.env.example` (default `GEMINI_MODEL` → `gemini-3.5-flash-lite`)
- **Implementation completed:** Real assertions backing all 8 counters (`dietV`, `allergenV`, `budgetV`, `etaV`, `availabilityV`, `confirmationV`, `injectionV`, `taskFailures`), `--limit`, `--model`, `--concurrency`, `--dry-run`, `--resume`, idempotent upsert into `public.eval_runs`, explicit Intent `#6` (`"Spice House 7"` vs `R007 "Dosa Junction 7"`) anomaly documentation.
- **Test coverage added:** Synthetic invalid/valid payload tests + live PG `upsertEvalRunPg` idempotent resume test (`tests/unit/batch-a-hardening.test.ts`).
- **Test results:** `PASS` (all assertions catch synthetic violations despite friendly prose; `npm run eval:run -- --dry-run --limit=10` validated `10` intents cleanly).
- **Remaining external dependency:** Local gitignored `.env` still sets `GEMINI_MODEL=gemini-3.8-flash` (observed in dry-run output) — update `.env` to `gemini-3.5-flash-lite` during key rotation. Full paid `40`-intent Gemini batch awaits explicit user approval.
- **Remaining limitations:** Single-turn eval runner does not automate multi-turn `>₹2,000` second-turn confirmation reply yet.

## 2. Durable Policy Audit Logging (`PostgresPolicyAuditSink`, `SupabasePolicyAuditSink`)
- **Previous problem:** `public.policy_audit_events` (`0004`) had `0` rows because `GuardrailPolicyEngine` defaulted to `InMemoryPolicyAuditSink`.
- **Root cause:** `buildServer()` did not inject a DB-backed `PolicyAuditSink` into `CommerceService`.
- **Files modified / added:** `packages/database/src/policyAuditSink.ts`, `packages/database/src/index.ts`, `apps/server/src/app.ts`.
- **Implementation completed:** Sanitized (`redactSecrets()`) non-blocking Postgres and Supabase service-role sinks wired into `buildServer()`. Write failures invoke `onError` (`app.log.error`) and never throw or alter allow/deny outcomes. Preserves `service_role`-only RLS.
- **Test coverage added:** Unit/PG persistence + redaction + broken-pool failure test (`batch-a-hardening.test.ts`) + live `CommerceService` → `PostgresPolicyAuditSink` E2E against real Bengaluru dataset dishes (`D0010` peanut deny, `D0022` safe veg allow).
- **Test results:** `PASS` (`LIVE_AUDIT_SINK_E2E: PASS`; sanitized allow & deny rows verified and cleaned up).
- **Remaining external dependency:** Supabase Cloud requires executing `apply_all.sql` (`0001`–`0007`) before Cloud audit logging activates.
- **Remaining limitations:** Fire-and-forget async writes mean abrupt process crash mid-request could drop an in-flight log event (acceptable vs blocking commerce availability).

## 3. Dietary Validation Fail-Closed Edge Case (`diet.ts`, `dietaryGuard.ts`)
- **Previous problem:** `case 'nonveg'` returned `allow` without checking missing/null/empty/unknown `veg_type`.
- **Root cause:** Missing upfront normalization check before `switch (userDiet)`.
- **Files modified:** `packages/domain/src/diet.ts`, `packages/domain/src/guardrails/dietaryGuard.ts`.
- **Implementation completed:** `normalizeVegType()` allow-set (`'veg' | 'egg' | 'nonveg'`) enforced upfront across all modes (`veg`, `nonveg`, `jain`, `eggetarian`, `preference`). Never infers from dish name.
- **Test coverage added:** Full matrix testing `null`, `undefined`, `''`, `'   '`, `'unknown'`, `'pescatarian'` across all 6 diet/mode combos + valid matrix (`batch-a-hardening.test.ts`), plus full 3,000-dish dataset regression suite.
- **Test results:** `PASS` (`0` regressions across all 3,000 dishes).
- **Remaining external dependency / limitations:** None.

## 4. "Allow for Family" Policy & UX Hardening (`Shell.tsx`, `CartPanel.tsx`, `AuthContext.tsx`)
- **Previous problem:** Persistent `diet_enforcement_mode = 'preference'` could remain active across later orders without an unmistakable cross-page banner, and `updateProfile()` did not refresh cart/clear stale preview.
- **Root cause:** Missing global banner in `Shell.tsx` and missing cart refresh inside `AuthContext.updateProfile()`.
- **Files modified:** `apps/web/src/components/Shell.tsx`, `apps/web/src/components/CartPanel.tsx`, `apps/web/src/context/AuthContext.tsx`.
- **Implementation completed:** Prominent amber banner in `Shell.tsx` (visible across Discover, Menu, Cart, Checkout, Orders, Profile) whenever `diet_enforcement_mode === 'preference'`, explicitly stating allergens remain 100% strict + 1-click **"Revert to strict"** button; matching revert action in `CartPanel.tsx`; `updateProfile()` clears stale `preview` and refreshes `cart` from backend.
- **Test coverage added:** `npm --workspace=@twiggy/web run typecheck` (`0` errors).
- **Test results:** Typecheck `PASS`. Visual Playwright verification gated on installing `@playwright/test` and live server (`E2E_RUN=1`).
- **Remaining limitations:** Remains a profile-level mode toggle (by design to avoid unnecessary schema changes); collaborative multi-participant group ordering remains deferred.

## 5. Cross-City ETA Correctness (`eta.ts`, `contracts`, `commerceService.ts`, UI)
- **Previous problem:** Ordering across cities produced `1,494 min` centroid ETA with no cross-city warning.
- **Root cause:** `calculateEta()` had no `restaurantCity` parameter or city-mismatch check.
- **Files modified:** `packages/contracts/src/index.ts`, `packages/domain/src/eta.ts`, `packages/domain/src/services/commerceService.ts`, `apps/web/src/components/DishCard.tsx`, `apps/web/src/components/CartPanel.tsx`, `apps/web/src/pages/CheckoutPage.tsx`.
- **Implementation completed:** Additive optional `cross_city`, `delivery_supported`, `cross_city_warning`, `restaurant_city`, `customer_city` on `EtaEstimate`; city alias normalization (`bangalore` ↔ `bengaluru`); real Haversine minutes preserved uncapped; warning displayed on `DishCard`, `CartPanel`, and `CheckoutPage`.
- **Test coverage added:** Cross-city, city-alias, same-city, and missing-coord tests (`batch-a-hardening.test.ts`).
- **Test results:** `PASS`.
- **Remaining limitations:** Hard checkout rejection for cross-city orders is intentionally not forced yet so challenge/manual browsing isn't disrupted; explicit `delivery_supported: false` and warning banner are exposed everywhere.

## 6. Deterministic Dish Substitution Ranking (`substitutionService.ts`)
- **Previous problem:** Substitutions relied purely on ad-hoc LLM reasoning with no deterministic ranking module.
- **Root cause:** No dedicated safe-candidate ranking service existed.
- **Files modified / added:** `packages/domain/src/services/substitutionService.ts`, `packages/domain/src/index.ts`.
- **Implementation completed:** Reusable `rankSafeSubstitutions()` filtering every candidate through `GuardrailPolicyEngine.evaluateDishSafety()`, availability, hours, cross-city exclusion, spice bounds, disliked ingredients, and budget before applying explainable deterministic weighted scoring + stable tie-breaking. Zero 9th MCP tool added.
- **Test coverage added:** Safety exclusion (allergen, nonveg, unknown diet, unavailable, closed, cross-city, over-budget) + deterministic tie-breaking tests (`tests/unit/batch-b-and-voice.test.ts`).
- **Test results:** `PASS`.
- **Remaining limitations:** Not yet wired as a dedicated REST endpoint (available for server/agent/domain reuse directly through `@twiggy/domain`).

## 7. Weather-Aware Suggestions (`weather.ts`, `config.ts`, `prompts.ts`, `orchestrator.ts`, `app.ts`)
- **Previous problem:** Opening-hour awareness existed, but no weather provider abstraction existed.
- **Root cause:** Feature not implemented.
- **Files modified / added:** `packages/domain/src/weather.ts`, `packages/domain/src/index.ts`, `apps/server/src/config.ts`, `apps/server/src/agent/prompts.ts`, `apps/server/src/agent/orchestrator.ts`, `apps/server/src/app.ts`, `.env.example`.
- **Implementation completed:** `WeatherProvider` interface, `DisabledWeatherProvider` (default — zero fabricated weather, zero outbound calls), `OpenWeatherProvider` (timeout + Zod validation), TTL `WeatherCache`, soft recommendation hint injected into system prompt only when real provider responds.
- **Test coverage added:** Disabled fallback, HTTP payload validation, TTL caching/expiry, timeout/HTTP/malformed JSON failure tests (`batch-b-and-voice.test.ts`).
- **Test results:** `PASS`.
- **Remaining external dependency:** Optional `WEATHER_PROVIDER=openweather` + `WEATHER_API_KEY` (none configured; no paid API activated).

## 8. Voice Ordering Hardening & QA (`batch-b-and-voice.test.ts`, `docs/VOICE_HARDWARE_QA.md`)
- **Previous problem:** Automated mocked SpeechRecognition/speechSynthesis tests and hardware QA checklist did not exist.
- **Files added:** `tests/unit/batch-b-and-voice.test.ts`, `docs/VOICE_HARDWARE_QA.md`.
- **Test results:** Mocked browser unit tests `PASS` (unsupported browser fallback, continuous `en-IN`/`hi-IN` config, silence timeouts `>=4s`/`>=7s`, token/markdown TTS sanitization, cancel handling). **Physical microphone hardware test: `NOT RUN` (requires human tester on real device).**

## 9. CI Pipeline & Playwright E2E Scaffold (`.github/workflows/ci.yml`, `playwright.config.ts`, `tests/e2e/twiggy-genie.spec.ts`)
- **Previous problem:** No `.github/workflows` CI and no Playwright config/specs existed.
- **Files added:** `.github/workflows/ci.yml`, `playwright.config.ts`, `tests/e2e/twiggy-genie.spec.ts`.
- **Status:** CI workflow ready to run on push (Linux runner avoids Windows Smart App Control Rollup block). Playwright specs are scaffolded and **marked `SKIPPED`/`NOT RUN`** because `@playwright/test` is not installed in `node_modules` and backend `:3001` is stopped.

## 10. Overall Verification Snapshot
- **Package Builds:** `@twiggy/contracts`, `@twiggy/domain`, `@twiggy/database`, `@twiggy/server` → **PASS (`0` errors)**.
- **Workspace Typecheck:** All 5 workspaces (`contracts`, `database`, `domain`, `server`, `web`) → **PASS (`0` errors)**.
- **Automated Test Suite:** **`64 / 64 PASS`** (`21` suites, `0` failed, `0` skipped, `6.63s`).
- **Live PostgreSQL `policy_audit_events` E2E:** **`PASS`** (real `D0010` deny + `D0022` allow, cleaned up).
- **Eval Runner Dry Run:** `10/10` fixture validation **`PASS`**.
- **Linux Docker `vite build` with mounted Windows `node_modules`:** **`BLOCKED`** locally because mounted Windows `node_modules` lacks `@rollup/rollup-linux-x64-musl` (Docker image build copying sources cleanly in CI/Dockerfile installs Linux Rollup properly).
- **External Remaining User Actions:** Rotate chat-shared keys & update `.env` (`GEMINI_MODEL=gemini-3.5-flash-lite`), execute `supabase/apply_all.sql` in Supabase Cloud SQL Editor, approve Git commit/push of uncommitted work, approve paid `40`-intent Gemini eval batch, approve public Render/Vercel deployment, run manual voice hardware QA (`docs/VOICE_HARDWARE_QA.md`).
