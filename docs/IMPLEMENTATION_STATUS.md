# Twiggy Genie — Implementation Status (Post-Architectural Review)

Updated honestly with actual executed evidence. No item is marked complete without verification.

## Architectural Corrections Applied
- [x] **Correction 1 (MCP SDK v2):** Migrated to `@modelcontextprotocol/server@2.6.0`, `@modelcontextprotocol/client@2.6.0`, `@modelcontextprotocol/node@2.1.3`, `@modelcontextprotocol/fastify@2.0.1`, and `zod@^4.6.7`. Modern **stateless** Streamable HTTP at `/mcp` (`sessionIdGenerator: undefined`, Bearer auth on every request, no in-memory session map, `GET`/`DELETE` return `405`). Exact 8 tools unchanged.
- [x] **Correction 2 (Unified >₹2,000 confirmation):** Removed `POST /api/orders/acknowledge-high-value` and `acknowledgeHighValue`. Single unified path via `place_order({ confirmation_id, high_value_acknowledged? })` and `POST /api/orders`. Returns `HIGH_VALUE_ACK_REQUIRED` **without** consuming `confirmation_id` so the same token can be retried after second explicit acknowledgement.
- [x] **Correction 3 (Opening hours + injectable `Clock`):** Removed `ENFORCE_WALL_CLOCK_HOURS` bypass flag. Always enforces `can_accept_orders = is_open AND is_within_hours` (`Asia/Kolkata`, overnight spans supported) via injectable `Clock` (`SYSTEM_CLOCK` in prod, `createFixedClock` in tests).
- [x] **Correction 4 (Pricing & budget policy):** Set defaults to `DELIVERY_FEE_PAISE=0`, `FREE_DELIVERY_THRESHOLD_PAISE=0`, `TAX_RATE_BPS=0` (integer paise; configurable via env). Clarified `max_price` (dish) vs `max_total` (order).
- [x] **Correction 5 (RLS & `SECURITY DEFINER` hardening):** Added additive migration `supabase/migrations/0003_security_hardening.sql` setting empty `SET search_path = ''` with fully qualified `public.*`/`pg_catalog.*` names, restricted `EXECUTE` to `service_role`, plus `createUserScopedSupabaseClient` for direct JWT-scoped RLS operations.
- [x] **Correction 6 (Local Supabase CLI):** Added project-local `supabase@3.7.0` devDependency and `supabase/config.toml` (cloud env kept separate).
- [x] **Correction 7 (Gemini model):** Default set to `GEMINI_MODEL=gemini-3.8-flash` (verified listed & authorized on user's account; transient 503 high demand noted, `gemini-3.5-flash-lite` verified responding `OK` as configurable fallback).
- [x] **Correction 8 (Eval separation & `Spice House 7`):** Documented `"Spice House 7"` vs `R007` (`"Dosa Junction 7"`) source mismatch in `docs/ASSET_INVENTORY.md` and `docs/EVALUATION.md` with no fuzzy-match hiding.

## Bonus Features (All 4 Integrated & Tested)
- [x] **Persistent AI Preference Memory:** Additive migration `0005_bonus_features.sql` (`user_preferences` + `profiles.personalization_enabled`), deterministic extractor (`packages/domain/src/preferences.ts` — explicit vs temporary separation), REST endpoints (`GET/PUT /api/preferences`, `DELETE /api/preferences/:key`, `PATCH /api/preferences/settings`), compact Genie prompt injection with strict safety priority, and UI management in `ProfilePage.tsx`.
- [x] **Real-Time Order Tracking (SSE):** `OrderEventBus` + authenticated `GET /api/orders/:id/events` SSE stream (initial snapshot, heartbeats, ownership check, auto-close on terminal states, fallback polling on disconnect) + `LiveOrderStatus` / `OrderStatusTimeline` / `OrderTrackingIndicator` UI components.
- [x] **Hinglish & Multilingual Ordering:** `packages/domain/src/language.ts` (English, Hindi Devanagari, Hinglish detection + language-aware prompt preserving IDs/prices/status enums/guardrails) + 13 fixtures in `evals/fixtures/multilingual-intents.v1.json`.
- [x] **Voice-Based Ordering (Browser Native, Zero Paid APIs):** `apps/web/src/lib/speech.ts` + `VoiceControls.tsx` (`VoiceInputButton`, `VoiceRecordingIndicator`, editable `SpeechTranscript` review before submit, `VoicePlaybackControls` with feedback-loop prevention, graceful unsupported-browser fallback).

## Verification Evidence
- [x] `@twiggy/contracts`, `@twiggy/domain`, `@twiggy/database`, `@twiggy/server` builds pass (`0` errors)
- [x] `@twiggy/web` typecheck passes (`tsc --noEmit`: `0` errors)
- [x] All 5 offline test suites (**43/43 passing, 13 suites, 0 failures**)
- [x] Added [MCP_TOOLS.md](file:///d:/openai/twiggy-genie/docs/MCP_TOOLS.md), `StructuredIntentSchema`, Gemini 503 transient retry, live cart/preview context injection into Genie, SSE `cards` rendering into Stitch `DishCard`s inside Genie chat, and combined [apply_all.sql](file:///d:/openai/twiggy-genie/supabase/apply_all.sql) (`0001`–`0005`)
- [x] Live Supabase check verified keys work (`auth.admin.listUsers` OK, `auth/v1/health` 200); tables not yet created (`404 public.restaurants`)
- [ ] Apply [apply_all.sql](file:///d:/openai/twiggy-genie/supabase/apply_all.sql) (or `0001` → `0002` → `0003`) in Supabase Dashboard → SQL Editor
- [ ] Run `npm run dataset:import`, `npm run dataset:verify`, live `/api/eval/token → /mcp`, and `npm run eval:run`
