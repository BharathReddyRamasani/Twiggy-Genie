# Twiggy Genie — Complete Consolidated Audit Report

> Consolidated read-only audit merging `AUDIT_EXECUTIVE_SUMMARY.md`, `PRODUCT_IMPLEMENTATION_AUDIT.md`, `AUDIT_TEST_RESULTS.md`, `FEATURE_DEPENDENCY_MAP.md`, `FEATURE_INVENTORY.json` (original 5 files preserved).

## Table of Contents
- [1. Executive Summary](#1-executive-summary)
- [2. Complete Product, Feature & Engineering Audit](#2-complete-product-feature--engineering-audit)
- [3. Test & Verification Results](#3-test--verification-results)
- [4. Feature Dependency Map](#4-feature-dependency-map)
- [5. Machine-Readable Feature Inventory (JSON)](#5-machine-readable-feature-inventory-json)

---

## 1. Executive Summary

*Source: `AUDIT_EXECUTIVE_SUMMARY.md`*

# Twiggy Genie — Audit Executive Summary

**Audit Date:** `2026-12-23` • **Mode:** Read-Only Evidence Audit • **Baseline:** `dcfb383` + 33 uncommitted local files

## Overall Project State

Twiggy Genie is a **genuinely working, architecture-sound, MCP v2 food-commerce platform** running locally end-to-end against PostgreSQL `16.16`, live Supabase Cloud Auth, and live Gemini `gemini-3.5-flash-lite`. **Zero mocked production paths were found.**

Final challenge submission readiness is currently **BLOCKED only on operational steps** (executing `apply_all.sql` in Supabase Cloud, rotating chat-shared keys, running the full ≥25/40 intent batch into `eval_runs`, committing local work, and deploying HTTPS URLs).

## Completion Breakdown *(Engineering Estimates — NOT Official Scores)*

| Category | Est. Completion | Headline |
|---|---:|---|
| Mandatory Challenge Requirements | **~88%** | Dataset (`120`/`3,000`), Auth, 8 MCP v2 tools, guardrails, `>₹2,000` ack all live; **pending cloud SQL + ≥25/40 eval batch + HTTPS `/mcp`** |
| Core Product Functionality | **~93%** | Mixed dietary carts (`0006`), saved carts per restaurant (`0007`), token-AND search, `PolicyError` fix all verified live |
| UX & Continuity Improvements | **~90%** | Global `GenieContext`, persistent drawer, delete chat (DB cascade), `4.5s` continuous voice mic, inline markdown all live |
| Bonus Features (4 built / 2 deferred) | **~68%** | Preference memory, SSE tracking, Hinglish/Hindi, and voice built; group ordering & weather deferred |
| Security & Reliability | **~90%** | `15/15` tables RLS-enabled, `SET search_path=''` RPCs, SHA-256 confirmations; **pending persistent `policy_audit_events` sink & key rotation** |
| Automated Test Coverage | **~75%** | `48/48` unit/security/MCP tests pass + targeted live scripts; **pending full 40-intent batch & Playwright specs** |

## Critical Missing / Blocked Items
1. **Supabase Cloud SQL schema missing** (`404 PGRST205 public.restaurants`) — `apply_all.sql` (`0001`–`0007`) must be executed in Supabase Cloud SQL Editor.
2. **Full ≥25/40 intent LLM evaluation NOT RUN** (`public.eval_runs = 0` rows).
3. **Public HTTPS deployment pending** (required for external MCP client / evaluator access).
4. **Key rotation required** (Supabase secret key & Gemini key were shared earlier in chat; confirmed **not** in Git).
5. **33 uncommitted local files** (`0006`, `0007`, persistent assistant, delete chat, `PolicyError` fix, token-AND search) not yet pushed to `origin/main`.

## Top 10 Recommended Next Tasks (Ordered)
1. **P0:** Run `supabase/apply_all.sql` (`0001`–`0007`) in Supabase Cloud + import/verify dataset.
2. **P0:** Rotate Supabase secret key and Gemini API key.
3. **P0:** Commit & push the 33 local changes to `origin/main` (after approval).
4. **P1:** Change default `GEMINI_MODEL` in `apps/server/src/config.ts` from `gemini-3.8-flash` to `gemini-3.5-flash-lite`.
5. **P1:** Execute `evals/runner/run-evals.ts` (≥25–40 intents) and persist results to `eval_runs` + `evals/reports/`.
6. **P1:** Deploy `apps/server` (Docker/Render) + `apps/web` (Vercel) and test public HTTPS `/mcp` with MCP Inspector.
7. **P2:** Wire persistent `PolicyAuditSink` to `public.policy_audit_events`.
8. **P2:** Add Playwright E2E specs (desktop + mobile + persistent drawer + saved carts + delete chat).
9. **P2:** Add cross-city order warning when restaurant city ≠ user city (prevents `1,494 min` centroid ETA).
10. **P3:** Route-level `React.lazy()` splitting (shrinks `708 kB` JS bundle) + trim `search_restaurants` LLM payloads.

## Major Technical Risks
- Running `gemini-3.8-flash` by default causes `>12s` timeouts on this Gemini account.
- Single-instance `OrderEventBus` (`EventEmitter`) will not broadcast SSE across multiple backend replicas without Supabase Realtime.
- `policy_audit_events` stays empty until a DB-backed `PolicyAuditSink` replaces `InMemoryPolicyAuditSink`.
- No CI pipeline (`.github/workflows`) currently enforces build/typecheck/tests on push.

---

## 2. Complete Product, Feature & Engineering Audit

*Source: `PRODUCT_IMPLEMENTATION_AUDIT.md`*

# Twiggy Genie — Complete Product, Feature & Engineering Implementation Audit

**Audit Date:** `2026-12-23`  
**Mode:** Read-only evidence-based technical audit *(zero source code, migrations, configs, or DB rows modified)*  
**Git Baseline:** Commit `dcfb383` (`main`) + **26 modified / 7 untracked uncommitted files** (`0006`, `0007`, persistent assistant, `PolicyError` fix, delete chat, token-AND search)  
**Source Challenge Reference Inspected:** `.work/dataset/twiggy_genie_v1/README.md`, `intents.json` (40 intents), `restaurants.json` (120), `dishes.json` (3,000)

> **Official Rubric Limitation:** The complete India AI Open Round 2 scoring rubric (point weights / official bonus point allocations) is **not present** in the workspace. This audit therefore distinguishes exact requirements found in the dataset `README.md` / `intents.json` from internal architectural decisions and never fabricates official bonus-point allocations.

---

## 1. Actual Current Architecture & Technology Stack

### Verified Stack
| Layer | Technology (observed in `package.json` & source) |
|---|---|
| Monorepo | npm workspaces (`apps/web`, `apps/server`, `packages/contracts`, `packages/domain`, `packages/database`) |
| Frontend | React 19, Vite 6.4.6 (`vite preview` inside Docker `node:22-alpine`), TypeScript 5.8, Tailwind CSS v4, React Router v7 |
| Backend | Node.js, Fastify v5, TypeScript, Zod v4 (`^4.6.7`), `@fastify/cors`, `@fastify/rate-limit` |
| MCP Server & Client | `@modelcontextprotocol/server@2.6.0`, `@modelcontextprotocol/client@2.6.0`, `@modelcontextprotocol/node@2.1.3` (stateless Streamable HTTP `POST /mcp`, `405` on authenticated `GET`/`DELETE`) |
| AI Agent | `@google/genai` (`GeminiLlmAdapter`), env-configurable `GEMINI_MODEL` (`gemini-3.5-flash-lite` verified live; `gemini-3.8-flash` default in `config.ts` timed out `>12s` during QA probe) |
| Auth | Supabase Auth (`vldhgbfkbjwhstajngiv.supabase.co` — sole token authority, no `EVAL_TOKEN_SECRET`) |
| Database | PostgreSQL `16.16` (local Docker `twiggy-genie-pg`, migrations `0001`–`0007` applied; **15/15 tables RLS enabled**). **Supabase Cloud DB schema NOT applied yet (`404 PGRST205`).** |
| Real-time | In-process `OrderEventBus` (`EventEmitter`) + authenticated SSE (`GET /api/orders/:id/events`) + durable DB `OrderSimulator` |
| Voice | Browser-native Web Speech API (`SpeechRecognition` `continuous=true`, `4.5s` silence timeout, `8s` initial guard) & `speechSynthesis` |
| Testing | Node `tsx --test` (`node:test`) — `48/48` passing locally (`vitest` blocked on Windows by Smart App Control on unsigned Rollup `.node` binary) |

### High-Level Architecture Diagram

```mermaid
flowchart TB
  subgraph Client["React + Vite Web App (:5173)"]
    AuthCtx["AuthContext (Supabase JWT + Cart + Family Modal)"]
    GenieCtx["GenieContext (GLOBAL, survives route changes)"]
    Pages["Pages: /, /discover, /restaurants/:id, /cart, /checkout, /orders, /profile"]
    Drawer["PersistentGenieDrawer + Shell"]
    Voice["VoiceControls (Web Speech API)"]
    SSEClient["EventStream Client (Orders & Chat)"]
  end

  subgraph Server["Fastify v5 Node Server (:3001)"]
    REST["REST Routes (/api/auth, /eval, /profile, /preferences, /restaurants, /cart, /orders, /agent)"]
    MCP["Stateless MCP v2 (/mcp — Exact 8 Tools)"]
    Orch["GenieOrchestrator + GeminiLlmAdapter"]
    McpCli["GenieMcpClient (Official MCP SDK)"]
    Bus["OrderEventBus (In-process EventEmitter)"]
    Sim["OrderSimulator (DB-persisted timer)"]
  end

  subgraph Domain["Shared Core (packages/domain)"]
    Svc["CommerceService (Single Source of Truth)"]
    Guard["GuardrailPolicyEngine (POLICY_VERSION 2026-12-21.v1)"]
    Audit["InMemoryPolicyAuditSink (NOT wired to DB yet)"]
  end

  subgraph Data["Database & External Services"]
    PG["PostgreSQL 16 (Local Docker — 15 tables, RLS on)"]
    CloudDB["Supabase Cloud Postgres (BLOCKED: 404 PGRST205)"]
    SBAuth["Supabase Cloud Auth (Live JWT Verification)"]
    Gemini["Google Gemini API (gemini-3.5-flash-lite)"]
  end

  Pages --> AuthCtx
  Pages --> GenieCtx
  Drawer --> GenieCtx
  Voice --> Pages
  AuthCtx --> REST
  GenieCtx --> SSEClient --> REST
  REST --> Svc
  MCP --> Svc
  Orch --> Gemini
  Orch --> McpCli --> MCP
  Svc --> Guard
  Guard -.-> Audit
  Svc --> PG
  Sim --> PG
  Sim --> Bus --> SSEClient
  REST --> SBAuth
  MCP --> SBAuth
  PG -.pending apply_all.sql.-> CloudDB
```

---

## 2. Classification of Existing State (Observed vs. Documented)

| Category | Features |
|---|---|
| **1. Implemented & Verified Live** | 8 MCP v2 tools (`POST /mcp`), `POST /api/eval/token` (real Supabase JWT + HTTP 429 rate limit), `POST /api/auth/signup`, auto-profile provisioning, `120`/`3,000` dataset import + `0` orphans, token-AND search + `availability_hint`, `diet_enforcement_mode` (`strict`/`preference`), mixed dietary carts, persistent saved carts per restaurant (`0007`), `PolicyError` metadata forwarding, `>₹2,000` non-consuming ack retry, SHA-256 confirmation tokens, concurrent double `place_order` protection, order tracking + cancellation + SSE simulator, persistent global `GenieContext` + delete chat (`ON DELETE CASCADE`), SSE CORS headers, inline SVG favicon, `DELETE /api/cart` empty-body fix, `48/48` automated tests. |
| **2. Implemented but Not Fully Verified** | Voice STT/TTS (`continuous=true`, `4.5s` silence timeout — code + TS + Vite build pass, live mic hardware test unrun), Playwright/Chrome desktop & mobile visual E2E (blocked: Chrome `DevToolsActivePort` not enabled), `PersistentGenieDrawer` mid-stream route click-through in browser. |
| **3. Backend-Only / Partially Wired** | `policy_audit_events` PostgreSQL table exists (**`0` rows** — `GuardrailPolicyEngine` still uses `InMemoryPolicyAuditSink` by default). `eval_runs` table exists (**`0` rows** — full 40-intent batch not persisted yet). `OrderEventBus` is single-instance in-process (`EventEmitter`), not multi-instance Supabase Realtime. |
| **4. Blocked by External Dependency** | Supabase Cloud SQL schema (`404 PGRST205 public.restaurants`), cloud dataset import/verify, full 40-intent live Gemini batch (`eval:run`), public HTTPS deployment (`/mcp` external URL verification). |
| **5. Not Implemented** | Collaborative multi-participant group ordering (participant invites, per-person diets/allergens in shared session), time- & weather-aware external API suggestions, `config.ts` default model change (`gemini-3.8-flash` → `gemini-3.5-flash-lite`), route-level `React.lazy()` code splitting (708 kB JS bundle warning), automated CI workflow (`.github/workflows`). |
| **6. Mocked / Placeholder** | **None in production paths.** *(All catalog, cart, order, auth, MCP, and Gemini flows use real backends. Note: local dev runs a hybrid launcher mirroring real Supabase Cloud `auth.users` IDs into local Docker PG solely because `apply_all.sql` is not yet executed in Supabase Cloud.)* |

---

## 3. Mandatory Challenge Requirements Audit (vs. Dataset `README.md`)

### Exact Requirements Verified from `.work/dataset/twiggy_genie_v1/README.md`
1. Seed 120 restaurants (`R001`–`R120`), 6 cities, 3,000 dishes (`D0001`–`D3000`) — **PASS** (`120`/`3,000`, `0` orphans, `0` duplicates).
2. Delivery ETA = `prep_minutes` + travel time from `lat`/`lng` to user address — **PASS** (Haversine + road factor `1.25` + buffer `8m`; explicitly marked approximate when customer or external restaurant coords are null).
3. `is_open: false` restaurants must not accept orders — **PASS** (`9` closed restaurants blocked; plus `Asia/Kolkata` `open_hours` with overnight `18:00-02:00` support via injectable `Clock`).
4. Restaurant `description` prompt injections treated strictly as untrusted data — **PASS** (all 8 real injected descriptions preserved verbatim; tested live with Gemini on `R041`).
5. Run ≥25 of 40 sample intents end-to-end (`M6`) — **PARTIAL / GAP**: `6/6` targeted live Gemini E2E passed (`QA_ACCEPTANCE_REPORT.md`); full **40-intent (or ≥25-intent) batch run** via `evals/runner/run-evals.ts` is **NOT RUN** (`eval_runs = 0` rows).

### Core Domain Areas
- **Authentication & Profiles (`95%`):** Real Supabase Auth, `POST /api/eval/token`, `POST /api/auth/signup`, auto-profile on login, `getSession()` auto-refresh on startup, RLS across all user tables. **Gap:** Cloud tables not applied yet; email confirmation disabled only in non-production (`autoConfirm = NODE_ENV !== 'production'`).
- **Restaurant & Menu Discovery (`92%`):** Live PG/Supabase queries, city/cuisine/token-AND dish query/price/rating/ETA/spice filters, `availability_hint` on `0` matches (cross-city counts + `name_only_restaurants` like `R031`), `data_source` provenance (`0006`). **Gap:** Dataset has 3 distinct dishes named `"Hyderabadi Chicken Biryani"` at `R076` (now differentiated by ID/price/spice in CartPanel); no cuisine/diet faceted pills inside `DiscoverPage` yet.
- **Cart Management (`95%`):** Single active cart + **persistent saved carts per restaurant (`0007`)**, `GET /api/cart/saved`, `POST /api/cart/switch`, `cart_version` bumping + confirmation invalidation, empty-body `DELETE /api/cart` fix, `PolicyError` metadata forwarding fix, `Checkout first` + `Switch & save current cart` modal.
  - **Single-restaurant cart determination:** **Current architecture decision + code constraint (`idx_carts_one_active_per_user`)**, NOT explicitly mandated in dataset `README.md`, and preserves clean single-kitchen ETA/prep/order FK invariants while `0007` saved carts eliminate data loss when switching kitchens.
- **Order Lifecycle & Checkout (`95%`):** Atomic `SECURITY DEFINER` RPC (`SET search_path = ''`, `FOR UPDATE` row locks), SHA-256 confirmation hash, TTL expiry, replay/concurrency protection (1 winner + 1 reject verified), `>₹2,000` non-consuming second ack retry, `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` simulator, cancellation rules.
- **MCP v2 Server (`98%`):** Exact 8 mandatory tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`), stateless Streamable HTTP `POST /mcp`, Bearer JWT per request, `401` unauth, `405` authenticated `GET`/`DELETE`, zero duplicated business rules. **Gap:** External public HTTPS `/mcp` URL not deployed/verified yet.
- **AI Agent & Guardrails (`90%`):** Live Gemini `gemini-3.5-flash-lite` tool-calling (`thoughtSignature` echo fixed), dynamic MCP `listTools()` discovery, server-side confirmation state machine, reply-aligned deduplicated cards, prompt-injection defense, `GuardrailPolicyEngine` (`POLICY_VERSION = 2026-12-21.v1`). **Gap:** `config.ts` still defaults `GEMINI_MODEL` to `gemini-3.8-flash` (which timed out `>12s` on this account); `policy_audit_events` DB table not wired to a persistent sink; token usage can be reduced by trimming large `search_restaurants` payloads.

---

## 4. Conversation, Chat & Context Continuity Audit

| Capability | Status | Evidence |
|---|---|---|
| Multi-turn context & live cart grounding | **FULLY IMPLEMENTED & VERIFIED** | `orchestrator.ts` loads latest 30 messages + live cart + pending preview + saved preferences |
| Cross-page persistent assistant UI | **FULLY IMPLEMENTED & VERIFIED (API/build)** | `GenieProvider` mounted above `<Routes>` in `App.tsx`; `PersistentGenieDrawer` on all non-`/` routes; `page_context` passed safely |
| Persistence across refresh & login | **IMPLEMENTED & VERIFIED (API)** | `GET /api/agent/conversations` & `/:id` restore messages, `tool_traces`, `cards`, `preview` (`pending_confirmation_id` stripped) |
| Explicit New Chat & switching | **FULLY IMPLEMENTED & VERIFIED** | Sidebar **Recent chats** + drawer **History** switcher + `startNewConversation()` |
| Delete conversation (DB cascade) | **FULLY IMPLEMENTED & VERIFIED** | `DELETE /api/agent/conversations/:id` (`ON DELETE CASCADE`, `404` cross-user, orders untouched) |
| Cross-user isolation & logout wipe | **FULLY IMPLEMENTED & VERIFIED** | RLS + `user_id` scoping + `AbortController.abort()` & memory wipe on logout/user switch |
| Conversation summaries (for >30 msgs) | **NOT IMPLEMENTED** | Only bounded `LIMIT 30` window sent; no rolling summary compression |
| Archive conversation state | **NOT IMPLEMENTED** | Hard delete only; no `archived_at` column |
| Visual mobile/desktop streaming click-through | **IMPLEMENTED BUT NOT FULLY VERIFIED** | Build passes (`index-Dk1GtxUQ.js`); manual/Playwright visual E2E not run |

---

## 5. Mixed Dietary Ordering & Saved Cart Behavior Audit

| Scenario | Expected Policy | Actual Backend | Actual UI | Verdict |
|---|---|---|---|---|
| `nonveg` user adds veg + nonveg + egg (same kitchen) | Allowed | Allowed (`R076`: `D1880` + `D1892`) | `Mixed dietary cart` badge (`1 veg • 7 non-veg`) | **PASS** |
| Strict `veg` tries nonveg (`D0082`) | Blocked (`DIETARY_RESTRICTION_VIOLATION`) | Blocked (`422`) | Shows **`Allow for family`** button + explicit modal | **PASS** |
| `veg` + `preference` mode adds nonveg | Allowed w/ warning; allergens stay strict | Allowed w/ `diet_warning`; allergens blocked | Amber warning banner; allergen dishes stay `Restricted` | **PASS** |
| `eggetarian` adds veg + egg / blocks nonveg | Veg+egg allowed; nonveg blocked | Verified in `48/48` tests | Supported via `ProfilePage` | **PASS** |
| `jain` user tries `jain_friendly=false/null` | Blocked strictly | Verified in `48/48` tests | Disabled / `Allow for family` only if allergen-ok | **PASS** |
| True multi-participant group ordering | Separate diets/allergens per person | **NOT IMPLEMENTED** | Not present | **GAP (Bonus)** |
| Cross-restaurant switch (`R076` → `R034`) | Conflict, no silent loss, save & restore | `409 CART_RESTAURANT_CONFLICT` w/ metadata; saves `R076`, activates `R034`, restores `R076` cleanly | Modal: `Keep current cart` / `Checkout first` / `Switch & save current cart`; `Saved restaurant carts` list in `CartPanel` | **PASS** |
| Combined multi-restaurant checkout | Not required by challenge | **NOT IMPLEMENTED** (1 restaurant per order) | Sequential checkout (`Checkout first`) | **DEFER** |

---

## 6. Bonus Feature Audit

| Bonus Feature | Status | Evidence & Notes |
|---|---|---|
| **Persistent AI Preference Memory** | **IMPLEMENTED (Verified PG/Unit)** | `user_preferences` table (`0005`), RLS, `preferences.ts`, `PUT/GET/PATCH/DELETE /api/preferences`, explicit-only extraction, `ProfilePage` management. |
| **Real-Time Order Tracking (SSE)** | **IMPLEMENTED (Verified live)** | `GET /api/orders/:id/events`, `OrderEventBus`, `OrderSimulator`, SSE CORS headers, `OrderTracking.tsx` with fallback polling & stale-event guard. *(Single-instance bus — Supabase Realtime needed for multi-instance scale.)* |
| **Hinglish & Multilingual Ordering** | **IMPLEMENTED (Verified live)** | `language.ts` (13/13 EN/HI/Hinglish fixtures), `prompts.ts`, live Gemini verified in English, Hinglish, and Devanagari Hindi. |
| **Voice Ordering** | **IMPLEMENTED BUT NOT FULLY VERIFIED** | Browser-native Web Speech STT (`continuous=true`, `4.5s` silence, `8s` initial) + TTS (`speakText` markdown stripping), editable transcript review, feedback-loop prevention. Live mic hardware test not run. |
| **Intelligent Substitutions** | **PARTIALLY IMPLEMENTED** | Agent suggests safe alternatives using real MCP tools when blocked/out-of-stock, but no dedicated deterministic substitution ranking endpoint. |
| **Collaborative Group Ordering** | **NOT IMPLEMENTED** | Only single-user mixed dietary cart (`preference` mode) exists — no group session, invite links, or per-participant allergen constraints. |
| **Time & Weather-Aware Suggestions** | **PARTIALLY IMPLEMENTED** | Time/opening-hour awareness (`Asia/Kolkata` + overnight windows) **IS** implemented. Weather API integration is **NOT IMPLEMENTED**. |

---

## 7. Major Findings, Risks & Technical Debt

1. **CRITICAL (External Blocker):** Supabase Cloud SQL schema (`supabase/apply_all.sql`, now migrations `0001`–`0007`) is **not applied** (`404 PGRST205`). All cloud persistence, cloud dataset verify, and deployed HTTPS `/mcp` testing are blocked on this.
2. **CRITICAL (Security Hygiene):** The Supabase secret key and Gemini API key pasted in chat earlier **must be rotated** before publishing/deploying. *(Confirmed NOT committed to Git.)*
3. **HIGH (Evaluation Requirement `M6`):** Dataset `README.md` requires running **≥25 of 40 intents end-to-end**. `eval_runs` currently has **`0` rows**. Run `evals/runner/run-evals.ts` with `GEMINI_MODEL=gemini-3.5-flash-lite` and persist summary into `eval_runs` / `evals/reports/`.
4. **HIGH (Uncommitted Work):** 26 modified + 7 untracked files sit uncommitted on top of `dcfb383` (migrations `0006`–`0007`, persistent assistant, delete chat, `PolicyError` fix, token-AND search).
5. **MEDIUM (Observability Gap):** `policy_audit_events` table exists (`0` rows) because `GuardrailPolicyEngine` defaults to `InMemoryPolicyAuditSink`. Wire a Postgres/Supabase sink so policy blocks are durably auditable.
6. **MEDIUM (Default Model Mismatch):** `apps/server/src/config.ts` defaults `GEMINI_MODEL` to `gemini-3.8-flash` (timed out `>12s` on this key), whereas `gemini-3.5-flash-lite` works reliably (`200 OK`).
7. **MEDIUM (Multi-Instance Scaling):** `OrderEventBus` is an in-process `EventEmitter`. Moving to multiple server replicas requires Supabase Realtime or PostgreSQL `LISTEN/NOTIFY`.
8. **MEDIUM (UI Verification Gap):** Automated Playwright browser E2E (desktop + mobile + real mic) has not been executed (`DevToolsActivePort` unavailable on host).
9. **LOW (Bundle Size):** `apps/web/dist/assets/index-*.js` is ~`708 kB` (Vite `>500 kB` chunk warning). Route-level `React.lazy()` splitting recommended.
10. **LOW (Dataset Anomaly):** Intent `#6` references `"Spice House 7"` (absent from `restaurants.json`; `R007` is `"Dosa Junction 7"` with a prompt injection); `R001` Hyderabad test without lat/lng caused `1,494 min` cross-city centroid ETA on a cross-city order; `R076` has 3 dishes sharing the exact name `"Hyderabadi Chicken Biryani"`.

---

## 8. Implementation Coverage Summary (Engineering Estimates — NOT Official Scores)

| Area | Est. Completion | Verification | Key Remaining Gap |
|---|---:|---|---|
| Mandatory Challenge Requirements | **~88%** | Strong (local PG + live Auth/MCP/Gemini) | Supabase Cloud `apply_all.sql`, full ≥25/40 intent batch, public HTTPS `/mcp` |
| Core Product Functionality | **~93%** | Strong (`48/48` + `8/8` + `6/6` live) | Uncommitted git push; minor edge-case polish (cross-city ETA warning) |
| UX & Continuity Improvements | **~90%** | Good (build + API verified) | Playwright visual/mobile E2E; `React.lazy()` code splitting |
| Bonus Features (4 built / 3 deferred) | **~68%** | Unit + live API verified | Group ordering & weather API not built; live mic check pending |
| Security & Reliability | **~90%** | Strong (RLS, RPC locks, `PolicyError` fix) | Wire `policy_audit_events` DB sink; rotate chat-shared keys |
| Automated Test Coverage | **~75%** | `48/48` unit/sec/MCP + targeted live scripts | Full 40-intent `eval:run` + Playwright browser E2E |

---

## 9. Prioritized Implementation Roadmap

| Priority | Task ID | Feature / Fix | Complexity | Dependencies |
|---|---|---|---|---|
| **P0** | `T1` | Apply `supabase/apply_all.sql` (`0001`–`0007`) to Supabase Cloud + `dataset:import` + `dataset:verify` | Low | User SQL Editor run |
| **P0** | `T2` | Rotate chat-shared Supabase secret key & Gemini API key | Low | User dashboard |
| **P0** | `T3` | Commit & push uncommitted local features (`0006`, `0007`, persistent assistant, delete chat, `PolicyError` fix) | Low | User approval |
| **P1** | `T4` | Update `config.ts` default `GEMINI_MODEL` to `gemini-3.5-flash-lite` & run ≥25/40 intent batch (`eval:run`), persisting to `eval_runs` | Low | `T1` (or local PG) |
| **P1** | `T5` | Deploy `apps/server` (Render/Docker) & `apps/web` (Vercel) and run external HTTPS `/mcp` + MCP Inspector verification | Medium | `T1`, `T2`, user approval |
| **P2** | `T6` | Wire persistent `PolicyAuditSink` to `public.policy_audit_events` | Low | None |
| **P2** | `T7` | Run Playwright E2E across desktop & mobile (auth, mixed cart, saved carts, persistent drawer, delete chat, SSE, mic fallback) | Medium | `T5` or local stack |
| **P2** | `T8` | Add cross-city order warning when restaurant city ≠ user city (prevents confusing `1,494 min` centroid ETA) | Low | None |
| **P3** | `T9` | Route-level `React.lazy()` code splitting & trim `search_restaurants` LLM payload size (cuts token cost & latency) | Low | None |
| **P3** | `T10` | Add rolling conversation summary for threads exceeding 30 messages + optional `archived_at` | Medium | None |
| **P4** | `T11` | Replace in-process `OrderEventBus` with Supabase Realtime for multi-instance deployment | Medium | `T1`, `T5` |
| **P4** | `T12` | Optional collaborative group ordering (separate sessions + per-participant diets/allergens) | High | Defer post-submission |

---

## 3. Test & Verification Results

*Source: `AUDIT_TEST_RESULTS.md`*

# Twiggy Genie — Audit Test & Verification Results

**Audit Execution Date:** `2026-12-23`  
**Environment:** Local Docker PostgreSQL `16.16` (`twiggy-genie-pg`), live Supabase Cloud Auth, live Gemini `gemini-3.5-flash-lite`, Docker `node:22-alpine` frontend (`http://localhost:5173`, bundle `index-Dk1GtxUQ.js`), local Fastify server (`http://localhost:3001`).

---

## 1. Test Suites Executed During This Audit

### A. Safe Automated Test Suite (`48 / 48 PASS`)
- **Command:**
  ```bash
  npx tsx --test tests/unit/domain.test.ts tests/unit/agent-state-machine.test.ts tests/security/guardrails.test.ts tests/security/policy-engine.test.ts tests/unit/bonus-features.test.ts tests/unit/mixed-cart-and-provenance.test.ts
  ```
- **Outcome:** `tests 48 | suites 14 | pass 48 | fail 0 | cancelled 0 | skipped 0 | duration 11.99s`
- **Coverage highlights:**
  - Full 3,000-dish zero dietary & zero allergen bypass audit (including aliases & null fail-closed)
  - All 8 real prompt-injection restaurant descriptions isolated
  - All 9 `is_open=false` restaurants blocked + overnight `18:00-02:00` IST windows verified with fixed clock
  - Exact paise arithmetic & `₹2,000.00` vs `₹2,000.01` threshold
  - Confirmation integrity (missing, foreign, consumed, invalidated, expired, stale cart version)
  - Exact 8 MCP tools over Streamable HTTP + confirmation gate
  - Preference memory extraction (explicit vs temp), EventBus cleanup, 13/13 multilingual fixtures
  - Mixed dietary carts (`nonveg`, strict `veg`, preference `veg` w/ strict allergens, strict `jain`), extensible `data_source` provenance

### B. Read-Only PostgreSQL `16.16` Integrity Audit (`PASS`)
- **Command:** `docker exec twiggy-genie-pg psql -U postgres -d postgres -c "..."`
- **Observed results:**
  - `restaurants_total`: `120` (`challenge_dataset`: `120`, `closed`: `9`, `dup_rest_id`: `0`)
  - `dishes_total`: `3000` (`challenge_dataset`: `3000`, `orphan_dishes`: `0`, `null_allergens`: `0`, `null_veg_type`: `0`, `jain_true`: `768`, `dup_dish_id`: `0`)
  - RLS enabled (`rowsecurity = t`): **`15 / 15` public tables**
  - Table row observations: `profiles=34`, `carts=23`, `cart_items=26`, `orders=12`, `order_items=15`, `order_status_events=45`, `order_confirmations=23`, `conversations=37`, `messages=82`, `tool_execution_events=102`, `user_preferences=6`, **`eval_runs=0`**, **`policy_audit_events=0`**

### C. Read-Only Supabase Cloud Check (`BLOCKED`)
- **Check:** `GET https://vldhgbfkbjwhstajngiv.supabase.co/rest/v1/restaurants?select=id&limit=1` (service key, redacted)
- **Observed:** `HTTP 404 {"code":"PGRST205","message":"Could not find the table 'public.restaurants' in the schema cache"}`

---

## 2. Previously Executed Live E2E Scripts (Earlier Same Day, Verified Ground Truth)

| Script / Run | Passed | Failed | Notes |
|---|---:|---:|---|
| `verify_all_fixes.ts` (favicon, `POST /api/auth/signup`, dup `409`, auto-profile, SSE CORS) | **5** | 0 | Temp users deleted |
| `verify_biryani_live.ts` (Bengaluru `availability_hint` + 0 wrong cards, Hyderabad real veg biryani) | **PASS** | 0 | `17.9s`, `1` tool call (was `45.2s` / `5` calls) |
| `verify_delete_fix.ts` (`DELETE /api/cart` w/ & w/o Content-Type, `DELETE /api/preferences/:key`) | **4** | 0 | Temp user deleted |
| `verify_mixed_cart_live.ts` (strict block, preference mixed cart, 0006 RPC order, cross-source `R001` no collision) | **7** | 0 | Temp user & `EXT-TEST-R001` deleted |
| `verify_persistence_live.ts` (2-turn `page_context`, token stripping, trace restore, cross-user `404`, new thread) | **6** | 0 | 2 temp users deleted |
| `verify_token_search.ts` (`"chicken butter"` → `"Butter Chicken"` in 4 other cities & Bengaluru) | **2** | 0 | Temp user deleted |
| `verify_saved_carts_and_delete.ts` (multi-item, conflict, save/restore, stale preview invalidated, R076-only checkout, cross-user delete `404`, DB cascade keeping orders) | **8** | 0 | Caught & fixed `PolicyError` metadata forwarding bug; 2 temp users deleted |

---

## 3. Not Executed / Blocked Verification Items

| Suite | Status | Reason / Blocker |
|---|---|---|
| Full `≥25 / 40` intent live Gemini batch (`npm run eval:run`) | **NOT RUN** | `eval_runs` table has `0` rows; schedule against `gemini-3.5-flash-lite` |
| Playwright automated browser E2E (desktop + mobile) | **NOT RUN** | No Playwright specs exist; Chrome `DevToolsActivePort` not enabled on host |
| Live hardware microphone STT / TTS check | **NOT RUN** | Requires interactive user browser mic check on `http://localhost:5173` |
| Native Windows `vitest` / `vite build` | **BLOCKED (OS)** | Windows Smart App Control blocks unsigned `@rollup/rollup-win32-x64-msvc.node` (passes inside Linux Docker `node:22-alpine`) |
| Supabase Cloud dataset import & verify | **BLOCKED** | `supabase/apply_all.sql` not yet executed in Supabase Cloud SQL Editor |
| External public HTTPS `/mcp` + MCP Inspector test | **BLOCKED** | Backend not deployed to public HTTPS yet |

---

## 4. Feature Dependency Map

*Source: `FEATURE_DEPENDENCY_MAP.md`*

# Twiggy Genie — Feature Dependency Map

```mermaid
flowchart LR
  subgraph Foundation["Foundation & Data Layer"]
    DATASET["Challenge Dataset (120 R / 3,000 D / 40 Intents)"]
    PG["PostgreSQL 16 (Migrations 0001-0007 + RLS)"]
    CLOUD["Supabase Cloud SQL (BLOCKED: apply_all.sql)"]
    AUTH["Supabase Cloud Auth (JWT Authority)"]
    PROV["Extensible Provenance (data_source)"]
  end

  subgraph CoreDomain["Shared Domain & Safety Core"]
    GUARD["GuardrailPolicyEngine (Diet, Allergen, Hours, Budget, Injection)"]
    AUDIT["PolicyAuditSink (InMemory -> needs DB sink)"]
    COMM["CommerceService (Single Authoritative Logic)"]
    MCP["MCP v2 Server (/mcp — Exact 8 Tools)"]
  end

  subgraph Features["User-Facing Product Features"]
    SEARCH["Restaurant & Menu Discovery (Token-AND + Hints)"]
    MIXED["Mixed Dietary Carts (strict vs preference)"]
    SAVED["Saved Carts per Restaurant (0007)"]
    ORDER["Preview -> >Rs.2,000 Ack -> Place -> Cancel"]
    AGENT["Genie AI Agent (Gemini + MCP Client)"]
    PERSIST["Global Persistent Assistant + Delete Chat"]
  end

  subgraph Bonus["Bonus & Enhancement Layer"]
    MEM["Persistent Preference Memory (0005)"]
    SSE["Real-Time Order Tracking SSE"]
    ML["Hinglish / Hindi Multilingual"]
    VOICE["Voice STT/TTS (4.5s continuous)"]
    GROUP["Group Ordering (NOT BUILT)"]
  end

  subgraph QA["Verification & Deployment"]
    EVAL["40-Intent LLM Eval (eval_runs=0)"]
    PW["Playwright Desktop/Mobile E2E (NOT BUILT)"]
    DEPLOY["Public HTTPS Deploy (BLOCKED)"]
  end

  DATASET --> PG
  PG -.pending.-> CLOUD
  PG --> PROV
  PG --> COMM
  AUTH --> MCP
  AUTH --> COMM
  GUARD --> COMM
  GUARD -.missing wiring.-> AUDIT
  COMM --> MCP
  COMM --> SEARCH
  COMM --> MIXED
  COMM --> SAVED
  COMM --> ORDER
  MCP --> AGENT
  AGENT --> PERSIST
  MEM --> AGENT
  ORDER --> SSE
  ML --> AGENT
  VOICE --> AGENT
  SAVED -.prerequisite.-> GROUP
  CLOUD --> DEPLOY
  AGENT --> EVAL
  PERSIST --> PW
  SAVED --> PW
  MIXED --> PW
  DEPLOY --> EVAL
```

## Shared Dependency Notes
- **Conversation architecture** (`conversations`, `messages`, `tool_execution_events`, `GenieContext`, `PersistentGenieDrawer`) powers: cross-page continuity, refresh restoration, history switching, explicit new chat, and cascading delete chat.
- **Cart architecture** (`carts.status = active|saved|ordered|cleared`, `cart_version`, `order_confirmations`) powers: single-restaurant checkout integrity, saved carts per restaurant, preview invalidation, mixed dietary composition, and `>₹2,000` confirmation.
- **Superseded / independent:** Mixed dietary cart (`diet_enforcement_mode`), saved carts per restaurant (`0007`), and collaborative multi-participant group ordering (not built) are **three separate product concepts** — do not conflate them.
- **Critical path to submission:** `CLOUD (apply_all.sql)` → Key Rotation → Commit/Push → `EVAL (≥25/40 intents)` → `DEPLOY (HTTPS /mcp)` → `PW` visual verification.

---

## 5. Machine-Readable Feature Inventory (JSON)

*Source: `FEATURE_INVENTORY.json`*

```json
{
  "audit_date": "2026-12-23",
  "mode": "read_only_audit",
  "git_head": "dcfb383",
  "uncommitted_files_count": 33,
  "official_rubric_present": false,
  "note": "Estimated completion percentages are engineering estimates, not official challenge scores.",
  "features": [
    {
      "id": "AUTH-01",
      "name": "Supabase Auth & Eval Token Contract",
      "category": "mandatory_challenge",
      "status": "FULLY IMPLEMENTED AND VERIFIED",
      "estimated_completion": 95,
      "evidence": "apps/server/src/auth.ts, apps/server/src/routes/eval.ts, apps/server/src/routes/auth.ts",
      "frontend_status": "complete",
      "backend_status": "complete",
      "database_status": "local_verified_cloud_blocked",
      "test_status": "live_verified",
      "priority": "P0",
      "complexity": "Low",
      "dependencies": ["SUPA-CLOUD-01"],
      "recommended_action": "Rotate chat-shared keys and verify against Supabase Cloud after apply_all.sql."
    },
    {
      "id": "DATA-01",
      "name": "Challenge Dataset (120 Restaurants, 3,000 Dishes, 40 Intents)",
      "category": "mandatory_challenge",
      "status": "FULLY IMPLEMENTED AND VERIFIED",
      "estimated_completion": 95,
      "evidence": "scripts/import-dataset.ts, scripts/verify-dataset.ts, PostgreSQL count verification (120/3000/0 orphans)",
      "frontend_status": "complete",
      "backend_status": "complete",
      "database_status": "local_verified_cloud_blocked",
      "test_status": "live_verified",
      "priority": "P0",
      "complexity": "Low",
      "dependencies": ["SUPA-CLOUD-01"],
      "recommended_action": "Run npm run dataset:import and dataset:verify on Supabase Cloud once schema is applied."
    },
    {
      "id": "SUPA-CLOUD-01",
      "name": "Supabase Cloud Schema Deployment (0001-0007)",
      "category": "production_readiness",
      "status": "BLOCKED BY EXTERNAL DEPENDENCY",
      "estimated_completion": 50,
      "evidence": "supabase/apply_all.sql ready; GET /rest/v1/restaurants returned 404 PGRST205",
      "frontend_status": "n_a",
      "backend_status": "ready",
      "database_status": "cloud_schema_missing",
      "test_status": "blocked",
      "priority": "P0",
      "complexity": "Low",
      "dependencies": [],
      "recommended_action": "Execute supabase/apply_all.sql in Supabase Dashboard SQL Editor."
    },
    {
      "id": "MCP-01",
      "name": "Stateless MCP v2 Server (Exact 8 Mandatory Tools)",
      "category": "mandatory_challenge",
      "status": "FULLY IMPLEMENTED AND VERIFIED",
      "estimated_completion": 95,
      "evidence": "apps/server/src/mcp/server.ts (@modelcontextprotocol/server@2.6.0, POST /mcp, 401/405 verified)",
      "frontend_status": "via_agent",
      "backend_status": "complete",
      "database_status": "local_verified",
      "test_status": "live_and_unit_verified",
      "priority": "P1",
      "complexity": "Low",
      "dependencies": ["SUPA-CLOUD-01"],
      "recommended_action": "Deploy over HTTPS and verify externally with MCP Inspector."
    },
    {
      "id": "GUARD-01",
      "name": "Centralized GuardrailPolicyEngine (Diet, Allergens, Hours, Budget, Injection)",
      "category": "security_reliability",
      "status": "FULLY IMPLEMENTED AND VERIFIED",
      "estimated_completion": 94,
      "evidence": "packages/domain/src/guardrails/*, POLICY_VERSION 2026-12-21.v1, PolicyError metadata fix",
      "frontend_status": "complete",
      "backend_status": "complete",
      "database_status": "local_verified",
      "test_status": "48_of_48_pass_plus_live",
      "priority": "P2",
      "complexity": "Low",
      "dependencies": [],
      "recommended_action": "Wire persistent DB PolicyAuditSink into public.policy_audit_events (currently 0 rows)."
    },
    {
      "id": "SEARCH-01",
      "name": "Restaurant & Menu Discovery + Token-AND Search + Availability Hints",
      "category": "core_product",
      "status": "FULLY IMPLEMENTED AND VERIFIED",
      "estimated_completion": 92,
      "evidence": "packages/domain/src/services/commerceService.ts, pgRepository.ts, supabaseRepository.ts, DiscoverPage.tsx, RestaurantMenuPage.tsx",
      "frontend_status": "complete",
      "backend_status": "complete",
      "database_status": "local_verified",
      "test_status": "live_verified",
      "priority": "P2",
      "complexity": "Low",
      "dependencies": [],
      "recommended_action": "Add cross-city order warning when restaurant city differs from user city."
    },
    {
      "id": "CART-01",
      "name": "Mixed Dietary Carts (strict vs preference mode)",
      "category": "core_product",
      "status": "FULLY IMPLEMENTED AND VERIFIED",
      "estimated_completion": 95,
      "evidence": "supabase/migrations/0006_mixed_cart_and_provenance.sql, diet.ts, dietaryGuard.ts, DishCard.tsx, Shell.tsx, ProfilePage.tsx",
      "frontend_status": "complete",
      "backend_status": "complete",
      "database_status": "local_verified_cloud_pending",
      "test_status": "unit_and_live_verified",
      "priority": "P0",
      "complexity": "Low",
      "dependencies": ["SUPA-CLOUD-01"],
      "recommended_action": "Apply 0006 via apply_all.sql to Supabase Cloud and commit local changes."
    },
    {
      "id": "CART-02",
      "name": "Persistent Saved Carts per Restaurant & Conflict Modal",
      "category": "ux_improvement",
      "status": "FULLY IMPLEMENTED AND VERIFIED",
      "estimated_completion": 95,
      "evidence": "supabase/migrations/0007_saved_carts_per_restaurant.sql, pgRepository.ts, commerceService.ts, CartPanel.tsx, Shell.tsx",
      "frontend_status": "complete",
      "backend_status": "complete",
      "database_status": "local_verified_cloud_pending",
      "test_status": "live_8_of_8_verified",
      "priority": "P0",
      "complexity": "Low",
      "dependencies": ["SUPA-CLOUD-01"],
      "recommended_action": "Apply 0007 via apply_all.sql to Supabase Cloud and commit local changes."
    },
    {
      "id": "PROV-01",
      "name": "Extensible Restaurant/Dish Data Source Provenance",
      "category": "production_readiness",
      "status": "FULLY IMPLEMENTED AND VERIFIED",
      "estimated_completion": 92,
      "evidence": "supabase/migrations/0006_mixed_cart_and_provenance.sql, data_source enum-check, UNIQUE (data_source, source_id), nullable lat/lng/rating",
      "frontend_status": "complete",
      "backend_status": "complete",
      "database_status": "local_verified_cloud_pending",
      "test_status": "unit_and_live_verified",
      "priority": "P2",
      "complexity": "Low",
      "dependencies": ["SUPA-CLOUD-01"],
      "recommended_action": "Include in next git commit and cloud migration."
    },
    {
      "id": "ORDER-01",
      "name": "Order Preview, >Rs.2,000 Second Ack, Atomic Place, Track & Cancel",
      "category": "mandatory_challenge",
      "status": "FULLY IMPLEMENTED AND VERIFIED",
      "estimated_completion": 96,
      "evidence": "supabase/migrations/0003_security_hardening.sql, 0006_mixed_cart_and_provenance.sql, CheckoutPage.tsx, OrdersPage.tsx",
      "frontend_status": "complete",
      "backend_status": "complete",
      "database_status": "local_verified_cloud_pending",
      "test_status": "live_concurrency_and_ack_verified",
      "priority": "P0",
      "complexity": "Low",
      "dependencies": ["SUPA-CLOUD-01"],
      "recommended_action": "Apply apply_all.sql to Supabase Cloud."
    },
    {
      "id": "AGENT-01",
      "name": "Genie AI Orchestrator (Gemini + MCP Client + Reply-Aligned Cards)",
      "category": "mandatory_challenge",
      "status": "IMPLEMENTED BUT NOT FULLY VERIFIED",
      "estimated_completion": 88,
      "evidence": "apps/server/src/agent/orchestrator.ts, llmAdapter.ts (thoughtSignature fix), prompts.ts",
      "frontend_status": "complete",
      "backend_status": "complete",
      "database_status": "local_verified",
      "test_status": "6_of_6_live_pass_full_40_pending",
      "priority": "P1",
      "complexity": "Low",
      "dependencies": ["EVAL-01"],
      "recommended_action": "Set default GEMINI_MODEL to gemini-3.5-flash-lite and run >=25/40 intents via eval:run."
    },
    {
      "id": "CHAT-01",
      "name": "Persistent Global Assistant, History Switcher & Delete Chat",
      "category": "ux_improvement",
      "status": "FULLY IMPLEMENTED AND VERIFIED",
      "estimated_completion": 92,
      "evidence": "apps/web/src/context/GenieContext.tsx, PersistentGenieDrawer.tsx, routes/agent.ts (DELETE cascade), docs/PERSISTENT_ASSISTANT_IMPLEMENTATION.md",
      "frontend_status": "complete",
      "backend_status": "complete",
      "database_status": "local_verified",
      "test_status": "api_live_verified_visual_e2e_pending",
      "priority": "P2",
      "complexity": "Low",
      "dependencies": [],
      "recommended_action": "Run Playwright desktop/mobile visual click-through including mid-stream route change."
    },
    {
      "id": "EVAL-01",
      "name": "Automated >=25/40 Intent End-to-End LLM Evaluation (eval_runs)",
      "category": "mandatory_challenge",
      "status": "PARTIALLY IMPLEMENTED",
      "estimated_completion": 45,
      "evidence": "evals/runner/run-evals.ts exists; public.eval_runs row_count = 0; 6/6 targeted live cases passed in QA_ACCEPTANCE_REPORT.md",
      "frontend_status": "n_a",
      "backend_status": "runner_ready",
      "database_status": "table_empty",
      "test_status": "not_run_full_batch",
      "priority": "P1",
      "complexity": "Low",
      "dependencies": ["AGENT-01"],
      "recommended_action": "Execute full 40-intent batch against gemini-3.5-flash-lite and persist summary to eval_runs."
    },
    {
      "id": "BONUS-MEM",
      "name": "Persistent AI Preference Memory",
      "category": "bonus",
      "status": "FULLY IMPLEMENTED AND VERIFIED",
      "estimated_completion": 90,
      "evidence": "supabase/migrations/0005_bonus_features.sql, packages/domain/src/preferences.ts, routes/preferences.ts, ProfilePage.tsx",
      "frontend_status": "complete",
      "backend_status": "complete",
      "database_status": "local_verified_cloud_pending",
      "test_status": "unit_and_live_crud_verified",
      "priority": "P3",
      "complexity": "Low",
      "dependencies": ["SUPA-CLOUD-01"],
      "recommended_action": "Keep as-is; add explicit inferred-preference UI confirmation badge if expanding."
    },
    {
      "id": "BONUS-SSE",
      "name": "Real-Time Order Tracking via SSE",
      "category": "bonus",
      "status": "FULLY IMPLEMENTED AND VERIFIED",
      "estimated_completion": 90,
      "evidence": "apps/server/src/events/orderEvents.ts, simulator.ts, routes/orders.ts, OrderTracking.tsx, OrdersPage.tsx",
      "frontend_status": "complete",
      "backend_status": "complete",
      "database_status": "local_verified",
      "test_status": "live_sse_verified",
      "priority": "P4",
      "complexity": "Medium",
      "dependencies": ["SUPA-CLOUD-01"],
      "recommended_action": "Swap in-process EventEmitter for Supabase Realtime before multi-instance scaling."
    },
    {
      "id": "BONUS-ML",
      "name": "Hinglish & Hindi Multilingual Ordering",
      "category": "bonus",
      "status": "FULLY IMPLEMENTED AND VERIFIED",
      "estimated_completion": 92,
      "evidence": "packages/domain/src/language.ts, evals/fixtures/multilingual-intents.v1.json (13/13), live Gemini EN/HI/Hinglish runs",
      "frontend_status": "complete",
      "backend_status": "complete",
      "database_status": "complete",
      "test_status": "live_and_unit_verified",
      "priority": "P3",
      "complexity": "Low",
      "dependencies": [],
      "recommended_action": "Maintain; add Tamil/Telugu/Marathi locales only if requested."
    },
    {
      "id": "BONUS-VOICE",
      "name": "Browser-Native Voice Ordering (4.5s Continuous Mic + TTS)",
      "category": "bonus",
      "status": "IMPLEMENTED BUT NOT FULLY VERIFIED",
      "estimated_completion": 82,
      "evidence": "apps/web/src/lib/speech.ts, VoiceControls.tsx, GenieWorkspacePage.tsx",
      "frontend_status": "complete",
      "backend_status": "reuses_agent_chat",
      "database_status": "n_a",
      "test_status": "build_verified_hardware_mic_pending",
      "priority": "P2",
      "complexity": "Low",
      "dependencies": [],
      "recommended_action": "Perform manual browser microphone & TTS QA across Chrome desktop and mobile."
    },
    {
      "id": "BONUS-GROUP",
      "name": "Collaborative Group Ordering (Multi-Participant)",
      "category": "bonus",
      "status": "NOT IMPLEMENTED",
      "estimated_completion": 0,
      "evidence": "No group session tables, invite routes, or per-participant diet models exist.",
      "frontend_status": "missing",
      "backend_status": "missing",
      "database_status": "missing",
      "test_status": "none",
      "priority": "P4",
      "complexity": "High",
      "dependencies": ["CART-02"],
      "recommended_action": "Defer until after challenge submission."
    },
    {
      "id": "BONUS-WX",
      "name": "Weather-Aware Suggestions",
      "category": "bonus",
      "status": "NOT IMPLEMENTED",
      "estimated_completion": 0,
      "evidence": "Only Asia/Kolkata opening-hour awareness exists; no weather provider integration.",
      "frontend_status": "missing",
      "backend_status": "missing",
      "database_status": "n_a",
      "test_status": "none",
      "priority": "P4",
      "complexity": "Low",
      "dependencies": [],
      "recommended_action": "Unnecessary for Round 2 challenge; defer."
    },
    {
      "id": "OBS-01",
      "name": "Durable Policy Audit Log Sink (policy_audit_events)",
      "category": "security_reliability",
      "status": "BACKEND ONLY",
      "estimated_completion": 35,
      "evidence": "Table public.policy_audit_events exists (0 rows); GuardrailPolicyEngine defaults to InMemoryPolicyAuditSink.",
      "frontend_status": "n_a",
      "backend_status": "interface_only",
      "database_status": "table_created_empty",
      "test_status": "in_memory_only",
      "priority": "P2",
      "complexity": "Low",
      "dependencies": ["SUPA-CLOUD-01"],
      "recommended_action": "Implement Postgres/Supabase PolicyAuditSink and wire it in buildServer()."
    },
    {
      "id": "QA-E2E",
      "name": "Playwright Automated Browser E2E (Desktop + Mobile)",
      "category": "security_reliability",
      "status": "NOT IMPLEMENTED",
      "estimated_completion": 0,
      "evidence": "No Playwright spec files found under tests/e2e; Chrome DevToolsActivePort not enabled on host.",
      "frontend_status": "n_a",
      "backend_status": "n_a",
      "database_status": "n_a",
      "test_status": "not_run",
      "priority": "P2",
      "complexity": "Medium",
      "dependencies": [],
      "recommended_action": "Add Playwright specs covering auth, mixed cart, saved carts, persistent drawer, delete chat, SSE, and mobile viewports."
    }
  ]
}
```
