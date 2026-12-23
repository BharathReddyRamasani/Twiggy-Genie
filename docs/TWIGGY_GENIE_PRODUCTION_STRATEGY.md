# Twiggy Genie — Complete Production Hardening & Implementation Strategy

> Consolidated strategy document merging `PRODUCTION_IMPLEMENTATION_STRATEGY.md`, `IMPLEMENTATION_BACKLOG.md`, `RELEASE_READINESS_CHECKLIST.md`, `TECHNICAL_RISK_REGISTER.md`, and `IMPLEMENTATION_PROGRESS.md` (generated `2026-12-23`; zero application source code, migrations, configs, or DB rows modified).

## Table of Contents
- [1. Production Implementation Strategy](#1-production-implementation-strategy)
- [2. Prioritized Implementation Backlog (P0-P4)](#2-prioritized-implementation-backlog-p0-p4)
- [3. Release Readiness Checklist](#3-release-readiness-checklist)
- [4. Technical Risk Register](#4-technical-risk-register)
- [5. Implementation Progress Tracker](#5-implementation-progress-tracker)

---

## 1. Production Implementation Strategy

*Source: `PRODUCTION_IMPLEMENTATION_STRATEGY.md`*

# Twiggy Genie — Audit-Driven Production Hardening, Optimization & Implementation Strategy

**Date:** `2026-12-23`  
**Mode:** Planning & Strategy Deliverable *(zero application source code, migrations, configs, or DB rows modified)*  
**Git Baseline:** Branch `main`, HEAD `dcfb383` (`"given features done with minimal issues"`) + **26 modified / 8 untracked = 34 uncommitted files**  
**Consolidated Audit Baseline:** [TWIGGY_GENIE_COMPLETE_AUDIT.md](./TWIGGY_GENIE_COMPLETE_AUDIT.md) (`49,066` bytes; supersedes the 5 previously deleted individual audit files)

---

## 1. Reconciliation of Audit Report vs. Live Repository State

Direct read-only inspection on `2026-12-23` confirmed the audit baseline and surfaced **5 concrete new findings** that tighten this strategy:

| Item | Prior Audit Statement | Fresh Direct Verification (`2026-12-23`) | Delta / Impact |
|---|---|---|---|
| Consolidated audit docs | Referenced 5 separate files | All 5 were merged into `docs/TWIGGY_GENIE_COMPLETE_AUDIT.md` and deleted; `docs/` has 11 files | Baseline reconciled |
| Uncommitted file count | `26 modified + 7 untracked = 33` | `26 modified + 8 untracked = 34` (`TWIGGY_GENIE_COMPLETE_AUDIT.md` is the 8th untracked file) | Exact count updated |
| Default `GEMINI_MODEL` | Only flagged `apps/server/src/config.ts` | **Both** `apps/server/src/config.ts` (L40) **and** `render.yaml` (L25) hardcode `gemini-3.8-flash` | Both must be updated to `gemini-3.5-flash-lite` |
| `evals/runner/run-evals.ts` | Noted `eval_runs = 0` | Direct read shows `run-evals.ts` only writes local files (`evals/reports/*`), does **not** insert into `public.eval_runs`, and `allergenV` / `dietV` are initialized to `0` and **never incremented** | Must fix evaluator assertions + DB persistence before trusting `eval_runs` |
| Frontend bundle size | `~708 kB` | Docker `twiggy-web-live` serves `index-Dk1GtxUQ.js` (`697.0K`) + `index-CEn-sCQ0.css` (`24.5K`); `App.tsx` eagerly imports all 7 pages | Exact figure recorded |
| `Allow for family` semantics | Marked PASS | Confirmed in `Shell.tsx` (L383–L414) that clicking **Allow mixed cart & add** persists a **profile-level** `diet_enforcement_mode: 'preference'` switch (keeping allergens 100% strict) rather than a scoped per-cart override | Flagged for UX/policy hardening so strict users don't accidentally stay in preference mode |
| `dietaryGuard.ts` edge case | Not flagged | `case 'nonveg'` (L52) returns `allowDecision` without checking `!dish.veg_type`, unlike `preference` mode (L38) which fails closed on missing `veg_type` | Added as low-complexity hardening item |
| Local runtime state | Backend + Docker noted live | `twiggy-genie-pg` (`:54322`, healthy) and `twiggy-web-live` (`:5173`, up) are running; backend daemon (`:3001`) is currently stopped | Documented honestly |
| `supabase/apply_all.sql` | Contains `0001`–`0007` | Verified `1,523` lines with all 7 additive sections starting at lines `1`, `402`, `776`, `1143`, `1175`, `1218`, `1501` | Ready for Cloud SQL execution |
| CI / deployment configs | No `.github/workflows` | Confirmed `.github/workflows` absent; `render.yaml`, `apps/web/vercel.json`, `apps/server/Dockerfile`, `.gitignore` present | Add minimal CI workflow |
| Read-only source archives | Untouched | `d:\openai\1797832421911-twiggy_genie_v1.zip` (`87,361` bytes) & `stitch_twiggy_genie_ai_interface.zip` (`18,659` bytes) intact | Preserved |

### Verified Critical Blockers (Unchanged)
1. **Supabase Cloud SQL schema missing** (`404 PGRST205 public.restaurants`) — blocks cloud dataset import, cloud E2E verification, and production backend deployment.
2. **Exposed credentials** — Supabase secret key and Gemini API key shared earlier in chat (confirmed absent from Git) must be rotated before public deployment.
3. **34 uncommitted local files** — migrations `0006`–`0007`, persistent global assistant, delete chat, token-AND search, and `PolicyError` metadata fix exist only locally on top of `dcfb383`.
4. **Full `>=25/40` challenge evaluation unrun & runner incomplete** — `public.eval_runs = 0` rows; `run-evals.ts` lacks DB persistence and allergen/diet assertion checks.
5. **Public HTTPS deployment not completed** — external MCP clients / evaluators cannot reach `http://127.0.0.1:3001/mcp`.

---

## 2. Preserved Architecture & Non-Negotiable Contract

Do **NOT** rebuild or replace these working systems:

- **Stack:** React 19, Vite 6, TypeScript 5.8, Tailwind CSS v4, React Router v7, Fastify v5, Node.js >=20, PostgreSQL 16, Supabase Auth, `@google/genai`, `@modelcontextprotocol/server@2.6.0` + `@modelcontextprotocol/client@2.6.0` + `@modelcontextprotocol/node@2.1.3`, SSE, npm workspaces.
- **Single authoritative commerce layer:** `REST` + `MCP /mcp` + `GenieOrchestrator` → `CommerceService` → `GuardrailPolicyEngine` (`POLICY_VERSION = 2026-12-21.v1`) → transactional PostgreSQL / Supabase RPCs.
- **Exact 8 MCP tools (unchanged names & contracts):**
  1. `search_restaurants`
  2. `get_menu`
  3. `add_to_cart`
  4. `view_cart`
  5. `preview_order`
  6. `place_order`
  7. `track_order`
  8. `cancel_order`
- **Auth & evaluation contract:** Supabase Auth as sole token authority (`POST /api/eval/token` returns `{ "token": "SUPABASE_ACCESS_TOKEN" }`, no `EVAL_TOKEN_SECRET`, configurable `EVAL_TOKEN_RATE_LIMIT_PER_MIN=120`).
- **Dataset & provenance:** `R001`–`R120` (120 restaurants), `D0001`–`D3000` (3,000 dishes), 40 original evaluation intents, prompt-injection descriptions preserved verbatim, `data_source` provenance + `UNIQUE (data_source, source_id)`.
- **Confirmation & checkout integrity:** SHA-256 confirmation hash, TTL expiry, cart-version invalidation, `>₹2,000` non-consuming second acknowledgement retry (`HIGH_VALUE_ACK_REQUIRED`), atomic `FOR UPDATE` RPC (`SET search_path = ''`), single active restaurant cart + `0007` persistent saved carts per restaurant.
- **Working bonus & UX features:** Persistent global `GenieContext` + `PersistentGenieDrawer`, conversation history + explicit New Chat + cascading Delete Chat, `user_preferences` memory (`0005`), Hinglish/Hindi ordering, SSE order tracking, continuous `4.5s` Web Speech voice ordering.
- **Official rubric note:** Official Round 2 scoring weights / bonus-point allocations are **not** present in the workspace. No fabricated weights or scores are used anywhere in this plan.

---

## 3. Target Hardened Architecture

```mermaid
flowchart TB
  subgraph Client["Web App (Vercel HTTPS)"]
    Lazy["Route-Split React 19 Pages (React.lazy + Suspense)"]
    Global["Global GenieContext + PersistentGenieDrawer"]
    AuthCtx["AuthContext (Supabase JWT + Saved Carts + Clearer Mode UX)"]
    Voice["VoiceControls (Web Speech STT/TTS + Manual Fallback)"]
  end

  subgraph Edge["Backend API & MCP v2 (Render Docker HTTPS)"]
    Fastify["Fastify v5 (CORS, Rate Limit, Strict Config)"]
    MCP["Stateless Streamable HTTP POST /mcp (Exact 8 Tools)"]
    Eval["POST /api/eval/token (Real Supabase Auth JWT)"]
    Orch["GenieOrchestrator (gemini-3.5-flash-lite + Rolling Context)"]
    Bus["OrderEventBus (Single-instance now -> PG LISTEN/NOTIFY or Realtime for scale)"]
  end

  subgraph Domain["Shared Core (packages/domain)"]
    Svc["CommerceService (Single Source of Truth)"]
    Eta["calculateEta (City-Mismatch Guard + Approximate Flag)"]
    Guard["GuardrailPolicyEngine (Fail-Closed Diet + Strict Allergens)"]
    DbSink["DbPolicyAuditSink -> public.policy_audit_events"]
  end

  subgraph Cloud["Supabase Cloud (Production DB + Auth)"]
    Auth["Supabase Auth (Rotated Keys)"]
    PG["PostgreSQL 16 (Migrations 0001-0007 + 15/15 RLS)"]
    AuditTbl["public.policy_audit_events (service_role only)"]
    EvalTbl["public.eval_runs (Persisted Eval Telemetry)"]
  end

  Lazy --> AuthCtx --> Fastify
  Global --> Fastify
  Voice --> Global
  Fastify --> MCP --> Svc
  Fastify --> Eval --> Auth
  Fastify --> Orch --> MCP
  Svc --> Eta
  Svc --> Guard --> DbSink --> AuditTbl
  Svc --> PG
  Fastify --> Bus --> Lazy
  Orch --> EvalTbl
```

---

## 4. Phased Execution Plan (Phases 0–14)

| Phase | Goal | Mode | Dependencies | Gate / User Approval |
|---|---|---|---|---|
| **0** | Repository & audit baseline reconciliation (read-only) | Completed today | None | None |
| **1** | **Safe Git checkpoint & worktree preservation** (verify diff, confirm zero secrets, optional local branch/commit of 34 existing files) | Sequential | Phase 0 | **Approval required before `git commit`/`push`** |
| **2** | **Key rotation & environment hygiene** (rotate Supabase secret key + Gemini API key, update local gitignored `.env`, set `GEMINI_MODEL=gemini-3.5-flash-lite` in `config.ts`, `render.yaml`, `.env.example`) | Sequential | Phase 1 | **User action in Supabase & Google AI Studio dashboards** |
| **3** | **Supabase Cloud schema & dataset deployment** (execute `supabase/apply_all.sql` `0001`–`0007`, verify `15/15` RLS & RPCs, run `dataset:import` & `dataset:verify` for `120`/`3,000`, remove need for hybrid `auth.users` mirror) | Sequential | Phase 2 | **User runs SQL or authorizes CLI/DB connection** |
| **4** | **Deterministic safety & policy hardening** (`DbPolicyAuditSink` wired in `buildServer()`, `dietaryGuard.ts` `nonveg` missing-metadata fail-closed, cross-city ETA mismatch warning in `eta.ts`, `Allow for family` clearer revert/banner UX review) | Parallel-eligible | Phase 1 | Code change approval |
| **5** | **AI evaluation harness upgrade & full challenge eval run** (add real diet/allergen/budget/ETA/injection/confirmation assertions + `public.eval_runs` DB persistence in `evals/runner/run-evals.ts`, run `>=25` and full `40` intents on `gemini-3.5-flash-lite`, verify `eval_runs` + `evals/reports/*`) | Sequential | Phase 2, 4 (Phase 3 preferred) | **Approval for paid Gemini API batch (`40` intents)** |
| **6** | **Performance & token optimization** (route-level `React.lazy()` code splitting in `App.tsx` to shrink `697.0K` bundle below `500K`; trim verbose `search_restaurants` payload fields sent to Gemini; rolling conversation summary only for threads `>30` messages) | Parallel-eligible with Phase 4/7 | Phase 1 | Code change approval |
| **7** | **CI pipeline & automated Playwright browser E2E** (`.github/workflows/ci.yml` running typecheck, `tsx --test` suite, and Docker/Linux Vite build; Playwright desktop + mobile specs covering auth, mixed cart, saved carts, persistent drawer, delete chat, SSE, and mic fallback) | Parallel-eligible with Phase 6 | Phase 1 | Code change approval |
| **8** | **Staging / Production HTTPS deployment** (deploy `apps/server` Docker image on Render with rotated env vars, `apps/web` on Vercel with `VITE_API_BASE_URL` + Supabase publishable key, tighten `ALLOWED_ORIGINS` & `NODE_ENV=production`) | Sequential | Phase 2, 3, 4, 5 | **Approval for public deployment** |
| **9** | **External MCP v2 & production smoke verification** (test deployed `https://<server>/mcp` with official MCP client & MCP Inspector, `POST /api/eval/token` → `/mcp` tool calls, `401` unauth / `405` GET/DELETE, CORS, SSE order tracking, real browser mic hardware test) | Sequential | Phase 8 | User manual mic check on HTTPS |
| **10** | **Multi-instance SSE readiness (Deferred / Optional pre-scale)** (document/swap `OrderEventBus` from in-process `EventEmitter` to PostgreSQL `LISTEN/NOTIFY` or Supabase Realtime before scaling backend >1 replica) | Deferred unless scaling >1 replica | Phase 8 | Optional |
| **11** | **Observability & operational runbook** (verify structured Pino logs redact tokens/keys, verify `policy_audit_events` rows created on allow/deny, add `docs/RUNBOOK.md` covering key rotation, rollback, and rate-limit tuning) | Sequential | Phase 4, 8 | Code/docs approval |
| **12** | **Conversation archive & summary polish (Optional)** (add nullable `archived_at` migration only if required; keep hard delete cascade working) | Deferred | Phase 6 | Optional |
| **13** | **Collaborative multi-participant group ordering (Deferred post-submission)** (separate group session tables, invite links, per-participant diets/allergens — distinct from single-user `preference` mode) | Deferred | Post-submission | Explicitly deferred |
| **14** | **Weather-aware suggestions (Deferred post-submission)** (external API adds failure mode/cost with no Round 2 requirement) | Deferred | Post-submission | Explicitly deferred |

---

## 5. Parallelizable vs. Sequential Workstreams

- **Must be sequential (critical path):**
  `Git checkpoint (P1)` → `Key rotation (P2)` → `Supabase Cloud SQL + dataset (P3)` → `Full 40-intent eval (P5)` → `HTTPS deploy (P8)` → `External MCP & live smoke test (P9)`.
- **Safe to run in parallel (after Phase 1 checkpoint):**
  - **Stream A (Backend/Security):** `DbPolicyAuditSink` + `dietaryGuard.ts` null check + `eta.ts` cross-city warning (`Phase 4`).
  - **Stream B (Frontend/Perf):** `React.lazy()` code splitting + `search_restaurants` LLM payload trimming + `Allow for family` active-mode banner (`Phase 6`).
  - **Stream C (QA/CI):** `.github/workflows/ci.yml` + Playwright E2E spec suite (`Phase 7`).
  - **Stream D (Eval Runner code):** Upgrade `evals/runner/run-evals.ts` assertions & `eval_runs` insert (code only; run live batch once Phase 2 rotated key is ready).

---

## 6. Database Migration & Rollback / Forward-Repair Strategy

All 7 migrations (`0001`–`0007`) are already applied and healthy on local Docker PostgreSQL `16.16` (`15/15` tables RLS-enabled) and consolidated in `supabase/apply_all.sql` (`1,523` lines).

### Rollout Procedure (Supabase Cloud)
1. Take a note/backup of current Cloud state (currently empty of app tables: `404 PGRST205`).
2. Review `supabase/apply_all.sql` before running in **Supabase Dashboard → SQL Editor** (no destructive `DROP TABLE` or `TRUNCATE`).
3. Verify schema after execution:
   - `15` public tables exist with `rowsecurity = true`.
   - `place_order_from_confirmation` RPC exists with `SET search_path = ''` and `service_role`-only execution.
   - `carts.status` check permits `('active', 'saved', 'ordered', 'cleared')`.
   - `profiles.diet_enforcement_mode` defaults to `'strict'`.
4. Run `npm run dataset:import` and `npm run dataset:verify` targeting Cloud `DATABASE_URL` / `SUPABASE_URL`.
5. Confirm exact counts: `restaurants = 120` (`9` closed), `dishes = 3000` (`0` orphans, `0` null allergens, `0` null `veg_type`, `768` `jain_friendly = true`).

### Rollback / Forward-Repair Policy
- **Never** run destructive rollback SQL against populated user/order tables.
- If a migration fails midway in Supabase Cloud SQL Editor, it runs inside a transaction block or can be repaired idempotently (migrations use `IF NOT EXISTS`, `DROP CONSTRAINT IF EXISTS`, `CREATE OR REPLACE FUNCTION`).
- For any future schema change (e.g., `0008_*.sql`), write additive-only migrations, append to `apply_all.sql`, verify on local PG first, and test forward-compatibility with existing rows.

---

## 7. Security & Credential Rotation Checklist

1. **Rotate Supabase secret key (`sb_secret_*`)** in Supabase Dashboard → Project Settings → API Keys (invalidates the key pasted in chat earlier).
2. **Rotate Gemini API key** in Google AI Studio (invalidates the key pasted in chat earlier).
3. Update local gitignored `twiggy-genie/.env` only; verify `git status` never stages `.env` or `apps/web/.env`.
4. Never expose `SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY` / `GEMINI_API_KEY` / `DATABASE_URL` in `apps/web` (`VITE_*` vars are public!).
5. Confirm `NODE_ENV=production` disables `autoConfirm` on `POST /api/auth/signup` and restricts CORS strictly to `ALLOWED_ORIGINS` (Vercel production domain + optional local dev).
6. Verify `policy_audit_events` stays `REVOKE ALL FROM PUBLIC, anon, authenticated` (`service_role` only) and `buildPolicyAuditEvent` redacts tokens/secrets/confirmation IDs via `redactSecrets()`.
7. Confirm **no** `EVAL_TOKEN_SECRET` is introduced anywhere.

---

## 8. Features Explicitly NOT to Rebuild vs. Deferred Features

### Do NOT Rebuild (Preserve As-Is)
- Exact 8 MCP v2 tool definitions & stateless Streamable HTTP transport (`apps/server/src/mcp/server.ts`).
- `CommerceService` and `GuardrailPolicyEngine` core modules.
- `0001`–`0007` schema migrations & transactional RPCs.
- Persistent global `GenieContext`, `PersistentGenieDrawer`, history switcher, explicit New Chat, cascading Delete Chat.
- Mixed dietary carts (`strict` vs `preference` mode) & persistent saved carts per restaurant (`0007`).
- Token-AND search, `availability_hint`, reply-aligned deduplicated dish cards.
- Persistent AI preference memory (`0005`), Hinglish/Hindi ordering, browser-native continuous `4.5s` voice ordering, SSE order simulator.
- Stitch visual identity, Tailwind v4 design system, inline SVG favicon, SSE CORS helper.

### Explicitly Deferred (Post-Submission)
- Collaborative multi-participant group ordering (`BONUS-GROUP`: separate session tables, invites, per-person diets/allergens).
- Weather-aware dish suggestions (`BONUS-WX`: external provider API).
- Combined multi-restaurant single checkout (current 1-restaurant-per-order + saved carts architecture is clean, safe, and preserves atomic order/ETA invariants).
- Multi-instance SSE bus migration (`OrderEventBus` → PG `LISTEN/NOTIFY` or Supabase Realtime) — defer unless deploying `>1` backend replica.
- Additional locales beyond EN/HI/Hinglish (e.g., Tamil/Telugu/Marathi) unless requested.

---

## 9. Acceptance Criteria (Submission Ready)

1. All 34+ uncommitted changes safely committed and pushed to `origin/main` with **zero secrets** in history (verified by diff/scan).
2. Rotated Supabase secret key & Gemini API key active in local `.env` and hosting platform.
3. Supabase Cloud has `0001`–`0007` applied (`15/15` RLS enabled), `120` restaurants, `3,000` dishes, `0` orphans.
4. `GEMINI_MODEL` defaults to `gemini-3.5-flash-lite` in both `config.ts` and `render.yaml`.
5. `evals/runner/run-evals.ts` enforces real diet/allergen/budget/confirmation checks, persists to `public.eval_runs`, and executes **>=25 (target 40/40)** intents with `0` critical constraint violations.
6. `public.policy_audit_events` receives real sanitized allow/deny records from `GuardrailPolicyEngine` during REST/MCP/Genie traffic.
7. Automated test suite (`48/48` + new tests for cross-city ETA, null `nonveg`, DB audit sink) passes cleanly, CI workflow passes on push, and Playwright desktop/mobile E2E passes.
8. Public HTTPS deployment live (`apps/server` + `apps/web`), external `/mcp` verified with MCP Inspector + `POST /api/eval/token` → `/mcp` tool calls.

---

## 2. Prioritized Implementation Backlog (P0-P4)

*Source: `IMPLEMENTATION_BACKLOG.md`*

# Twiggy Genie — Prioritized Implementation Backlog (`P0`–`P4`)

**Date:** `2026-12-23` • **Baseline:** `main` @ `dcfb383` + 34 uncommitted files  
**Status Legend:** `TODO` | `USER_ACTION` | `BLOCKED` | `DEFERRED` | `DONE`

| Task ID | Priority | Feature / Work Item | Current State | Required Changes | Impacted Files / Modules | Dependencies | Complexity | Acceptance Criteria | Required Tests | Status |
|---|---|---|---|---|---|---|---|---|---|---|
| **BL-01** | **P0** | Safe Git checkpoint of 34 uncommitted files | `26` modified + `8` untracked local files only (`0006`, `0007`, persistent drawer, delete chat, `PolicyError` fix, token-AND search, audit docs) | Inspect diff for secrets/temp files, stage cleanly, commit & push to `origin/main` (after user approval) | Working tree of `twiggy-genie/` | User approval | Low | `git status` clean; zero `.env`/secrets staged; commit pushed to `origin/main` | Secret grep scan + `git diff --cached --stat` | `USER_ACTION` |
| **BL-02** | **P0** | Rotate exposed Supabase secret & Gemini API keys | Chat-shared keys active (absent from Git) | Rotate both keys in vendor dashboards; update gitignored `.env` & hosting secrets | Local `.env`, Render/Vercel env vars | User dashboard access | Low | Old keys rejected; new keys authenticate against Cloud Auth & Gemini | Smoke `POST /api/eval/token` + single Gemini call | `USER_ACTION` |
| **BL-03** | **P0** | Apply Supabase Cloud schema (`0001`–`0007`) | Cloud returns `404 PGRST205 public.restaurants`; `apply_all.sql` (`1,523` lines) ready locally | Execute `supabase/apply_all.sql` in Supabase Dashboard SQL Editor | `supabase/apply_all.sql`, Cloud Postgres | `BL-02` recommended | Low | `15/15` public tables exist with RLS enabled; RPC `place_order_from_confirmation` (`search_path=''`) present | Read-only REST/SQL schema check | `BLOCKED` (User SQL run) |
| **BL-04** | **P0** | Import & verify challenge dataset on Supabase Cloud | Verified on local PG (`120`/`3,000`/`0` orphans); missing in Cloud | Run `npm run dataset:import` and `npm run dataset:verify` against Cloud DB; retire hybrid `auth.users` mirror scratch launcher | `scripts/import-dataset.ts`, `scripts/verify-dataset.ts` | `BL-03` | Low | Cloud counts: `120` restaurants (`9` closed), `3,000` dishes (`0` orphans, `0` null allergens/`veg_type`, `768` `jain_friendly`) | `npm run dataset:verify` exit `0` | `BLOCKED` (`BL-03`) |
| **BL-05** | **P1** | Fix default `GEMINI_MODEL` in code & deploy config | `config.ts`, `render.yaml`, and `.env.example` updated to `gemini-3.5-flash-lite` | User should also update local gitignored `.env` (`dry-run` still read `gemini-3.8-flash` from `.env`) | `apps/server/src/config.ts`, `render.yaml`, `.env.example` | None | Low | Default config loads `gemini-3.5-flash-lite` cleanly | Dry-run & typecheck `PASS` | `DONE` (code; `.env` pending) |
| **BL-06** | **P1** | Upgrade `evals/runner/run-evals.ts` assertions & `eval_runs` DB persistence | Real assertions for all 8 counters (`dietV`, `allergenV`, `budgetV`, `etaV`, `availabilityV`, `confirmationV`, `injectionV`, `taskFailures`), `--limit`/`--model`/`--concurrency`/`--dry-run`/`--resume`, `upsertEvalRunPg`/`upsertEvalRunSupabase`, Intent `#6` anomaly note | Execute live batch after approval | `evals/runner/evaluator.ts`, `evals/runner/run-evals.ts`, `packages/database/src/policyAuditSink.ts` | `BL-05` | Medium | Synthetic violations fail; `eval_runs` upsert idempotent | `batch-a-hardening.test.ts` + `--dry-run` `PASS` | `DONE` |
| **BL-07** | **P1** | Execute full `>=25` (target `40/40`) challenge intent evaluation | `6/6` targeted live cases passed; `0` persisted batch runs | Run upgraded `eval:run` against `gemini-3.5-flash-lite` (note Intent `#6` `"Spice House 7"` / `R007` quirk honestly) | `evals/reports/latest-results.{json,csv}`, `latest-summary.md`, `public.eval_runs` | `BL-02`, `BL-05`, `BL-06`, user paid-API approval | Low | `>=25` (target `40`) intents executed end-to-end; `0` allergen/diet/confirmation violations; persisted in `eval_runs` | `SELECT count(*) FROM public.eval_runs` + report review | `USER_ACTION` |
| **BL-08** | **P1** | Deploy backend (`apps/server`) & frontend (`apps/web`) over public HTTPS | Local only (`:5173` Docker, `:3001` stopped); `render.yaml` & `vercel.json` exist | Deploy server Docker container to Render with rotated secrets, `NODE_ENV=production`, `ALLOWED_ORIGINS`; deploy `apps/web` to Vercel with `VITE_API_BASE_URL` & publishable key | `render.yaml`, `apps/web/vercel.json`, `apps/server/Dockerfile` | `BL-01`, `BL-02`, `BL-03`, `BL-04`, `BL-05`, user approval | Medium | `/health` returns `200 ok`; frontend loads over HTTPS with zero CORS/console errors | Live HTTPS smoke test | `BLOCKED` (User approval) |
| **BL-09** | **P1** | External HTTPS `/mcp` & MCP Inspector verification | Verified on localhost only | Run official `@modelcontextprotocol/client` + MCP Inspector against `https://<server>/mcp` using `POST /api/eval/token` | External client test / `docs/QA_ACCEPTANCE_REPORT.md` | `BL-08` | Low | All 8 exact MCP tools listed; `401` unauth; `405` GET/DELETE; full preview → `>₹2,000` ack → place flow succeeds | Automated remote MCP smoke script | `BLOCKED` (`BL-08`) |
| **BL-10** | **P2** | Wire persistent `DbPolicyAuditSink` to `public.policy_audit_events` | `PostgresPolicyAuditSink` & `SupabasePolicyAuditSink` implemented & wired in `buildServer()` | Apply `0004` to Cloud via `apply_all.sql` | `packages/database/src/policyAuditSink.ts`, `apps/server/src/app.ts` | None | Low | Sanitized allow/deny rows persisted; failures never block or flip decisions | `LIVE_AUDIT_SINK_E2E: PASS` + unit failure test `PASS` | `DONE` |
| **BL-11** | **P2** | Fail closed on missing `veg_type` for `nonveg` in `dietaryGuard.ts` | `normalizeVegType()` fails closed across ALL modes (`veg`, `nonveg`, `jain`, `eggetarian`, `preference`) | None | `packages/domain/src/diet.ts`, `packages/domain/src/guardrails/dietaryGuard.ts` | None | Low | Null/empty/unknown `veg_type` denied across all 4 diet values & modes | `batch-a-hardening.test.ts` + full 3,000-dish audit `PASS` | `DONE` |
| **BL-12** | **P2** | Cross-city ETA warning & sanity guard | `calculateEta` flags `cross_city`, `delivery_supported: false`, and `cross_city_warning` without capping Haversine; rendered on `DishCard`, `CartPanel`, `CheckoutPage` | None | `packages/domain/src/eta.ts`, `commerceService.ts`, `packages/contracts/src/index.ts`, `DishCard.tsx`, `CartPanel.tsx`, `CheckoutPage.tsx` | None | Low | Cross-city shows explicit warning; same-city aliases preserved | `batch-a-hardening.test.ts` `PASS` | `DONE` |
| **BL-13** | **P2** | Review & harden `"Allow for family"` mode UX | Persistent amber banner in `Shell.tsx` across all pages + `CartPanel.tsx` revert button + `AuthContext.updateProfile()` refreshes cart & clears stale preview | Optional visual Playwright run | `Shell.tsx`, `CartPanel.tsx`, `AuthContext.tsx` | None | Low | Preference mode unmistakable; 1-click revert restores `'strict'` & refreshes cart | `@twiggy/web` typecheck `PASS` | `DONE` |
| **BL-14** | **P2** | Add GitHub Actions CI workflow (`.github/workflows/ci.yml`) | Created `.github/workflows/ci.yml` running build, typecheck, tests, eval dry-run, and Linux web build | Trigger on next approved push | `.github/workflows/ci.yml` | `BL-01` | Low | Push/PR triggers green CI | Pending push | `DONE` (unpushed) |
| **BL-15** | **P2** | Add Playwright browser E2E suite (desktop + mobile) | Scaffolded `playwright.config.ts` & `tests/e2e/twiggy-genie.spec.ts` | Install `@playwright/test` and run with `E2E_RUN=1` against live stack | `playwright.config.ts`, `tests/e2e/twiggy-genie.spec.ts` | Live server + `@playwright/test` | Medium | Desktop & mobile flows pass | `NOT RUN` (Playwright not installed) | `IN_PROGRESS` |
| **BL-16** | **P2** | Manual hardware voice mic & TTS QA on HTTPS/localhost | Mocked browser tests `PASS` (`batch-b-and-voice.test.ts`); checklist created in `docs/VOICE_HARDWARE_QA.md` | User runs physical mic checklist | `docs/VOICE_HARDWARE_QA.md` | Real mic/device | Low | Recorded pass/fail per browser | Mocked `PASS` / hardware `NOT RUN` | `USER_ACTION` |
| **BL-17** | **P3** | Route-level `React.lazy()` code splitting | `App.tsx` eagerly imports all 7 pages; `index-Dk1GtxUQ.js` is `697.0K` (`>500K` Vite warning) | Lazy-load non-initial routes (`DiscoverPage`, `RestaurantMenuPage`, `CheckoutPage`, `OrdersPage`, `OrderDetailPage`, `ProfilePage`) with `<Suspense>` fallback | `apps/web/src/App.tsx` | None | Low | Main entry JS chunk drops well below `500 kB`; zero Vite chunk warnings | Docker `vite build` output check | `TODO` |
| **BL-18** | **P3** | Trim `search_restaurants` LLM payload size | Tool results include full dish metadata returned to Gemini context | Keep compact fields (`id`, `name`, `price_rupees`, `veg_type`, `jain_friendly`, `allergens`, `spice_level`, `eta_minutes`, `is_open`) in MCP/LLM tool payload while preserving API contract | `apps/server/src/agent/orchestrator.ts` (avoid breaking public `/mcp` schema) | None | Low | Measured average input tokens per chat turn decreases with zero loss of card/guardrail accuracy | Before/after token telemetry from `BL-07` | `TODO` |
| **BL-19** | **P3** | Rolling conversation summary for threads `>30` messages | `orchestrator.ts` loads latest `30` messages without summary compression | Add optional summary field/generation when thread exceeds 30 messages so earlier instructions/preferences stay grounded without blowing token budget | `apps/server/src/agent/orchestrator.ts`, `supabase/migrations/0008_*.sql` (if persisted) | `BL-07` | Medium | Long multi-turn thread retains early constraints beyond message 30 with bounded prompt tokens | Unit test on 40-message history window | `TODO` |
| **BL-20** | **P3** | Operational runbook & observability verification | Docs cover architecture/API/MCP/security, no dedicated ops runbook | Add `docs/RUNBOOK.md` (key rotation, DB backup/forward-repair, rate-limit tuning, log redaction verification, evaluator troubleshooting) | `docs/RUNBOOK.md` | `BL-08`, `BL-10` | Low | Clear step-by-step recovery procedures verified against actual env vars/commands | Review against `config.ts` & `render.yaml` | `TODO` |
| **BL-21** | **P4** | Multi-instance SSE bus (`PG LISTEN/NOTIFY` or Supabase Realtime) | `OrderEventBus` uses in-process `EventEmitter` (single-instance only) | Back `OrderEventBus` with Postgres `LISTEN/NOTIFY` or Supabase Realtime channel for horizontal scaling | `apps/server/src/events/orderEvents.ts` | `BL-08` (only if `>1` replica) | Medium | Two server instances broadcast same order status event to connected clients | Multi-instance SSE integration test | `DEFERRED` |
| **BL-22** | **P4** | Optional conversation archive (`archived_at`) | Hard delete cascade works; no archive state | Add nullable `archived_at` column + archive filter if product demands soft-hide | `supabase/migrations/0008_*.sql`, `routes/agent.ts`, `Shell.tsx` | None | Low | Archived chats hidden from default list and restorable | API & UI test | `DEFERRED` |
| **BL-23** | **P4** | Collaborative multi-participant group ordering | Not built (distinct from single-user `preference` mode) | Separate `group_sessions` & `group_participants` tables, invite tokens, per-person diet/allergen validation | Full stack | Post-submission | High | Each participant's strict diet & allergens independently enforced | Full unit/security/E2E suite | `DEFERRED` |
| **BL-24** | **P4** | Weather-aware suggestions | `WeatherProvider` interface, `DisabledWeatherProvider` fallback, `OpenWeatherProvider` (timeout + Zod), TTL cache & prompt hook implemented | Optional `WEATHER_PROVIDER=openweather` + `WEATHER_API_KEY` | `packages/domain/src/weather.ts`, `apps/server/src/config.ts`, `prompts.ts`, `orchestrator.ts`, `app.ts` | Optional provider key | Low | Weather hints degrade gracefully without fabricating live weather | `batch-b-and-voice.test.ts` `PASS` | `DONE` (provider optional) |

---

## 3. Release Readiness Checklist

*Source: `RELEASE_READINESS_CHECKLIST.md`*

# Twiggy Genie — Release Readiness Checklist

**Evaluation Date:** `2026-12-23` • **Git Baseline:** `main` @ `dcfb383` + 34 uncommitted files  
**Status Legend:** `PASS` | `PARTIAL` | `BLOCKED` | `NOT RUN` | `DEFERRED`

---

## 1. Functional Gates

| Gate | Requirement | Status | Evidence / Blocker |
|---|---|---|---|
| **F-01** | Challenge dataset `R001`–`R120` (120 restaurants) & `D0001`–`D3000` (3,000 dishes) intact & imported (local) | `PASS` | Local PG `16.16`: `120` restaurants (`9` closed), `3,000` dishes (`0` orphans, `0` dup, `768` `jain_friendly`) |
| **F-02** | Challenge dataset imported & verified on **Supabase Cloud** | `BLOCKED` | Cloud returns `404 PGRST205 public.restaurants`; execute `supabase/apply_all.sql` (`BL-03`, `BL-04`) |
| **F-03** | Exact 8 MCP v2 tools registered on stateless Streamable HTTP `/mcp` | `PASS` | Verified in `tests/` + live localhost (`@modelcontextprotocol/server@2.6.0`, `401` unauth, `405` GET/DELETE) |
| **F-04** | Authentication (`POST /api/eval/token`, `POST /api/auth/signup`, Supabase JWT authority, no `EVAL_TOKEN_SECRET`) | `PASS` | Verified live (`5/5` auth/CORS fixes, real Supabase JWT accepted on `/mcp`, rate limit configured at `120/min`) |
| **F-05** | Restaurant & menu discovery (token-AND search, `availability_hint`, `is_open` + `Asia/Kolkata` hours) | `PASS` | Verified live (`"chicken butter"` → `"Butter Chicken"`, Bengaluru biryani `availability_hint`) |
| **F-06** | Dietary, allergen, Jain, budget & prompt-injection guardrails shared across REST, MCP & Genie | `PASS` | `48/48` tests pass (full 3,000-dish audit, 8 real injected descriptions, 9 closed restaurants) |
| **F-07** | Mixed dietary carts (`strict` vs `preference` mode) with allergens strictly enforced | `PASS` | `7/7` live PG verification + unit tests *(see `BL-13` UX enhancement for active-mode pill)* |
| **F-08** | Single-restaurant conflict handling + persistent saved carts per restaurant (`0007`) | `PASS` | `8/8` live PG verification + `PolicyError` metadata forwarding fix |
| **F-09** | Order preview, SHA-256 confirmation, `>₹2,000` non-consuming second ack, atomic placement, tracking & cancel | `PASS` | Concurrency double-`place_order` & `>₹2,000` retry verified live on PG 16 |
| **F-10** | Persistent global Genie assistant, history switcher, explicit New Chat & cascading Delete Chat | `PASS` | `6/6` live API verification + build passes (`index-Dk1GtxUQ.js`) |
| **F-11** | Bonus features: Preference memory (`0005`), SSE tracking, Hinglish/Hindi ordering | `PASS` | Verified live / unit tests (`13/13` multilingual fixtures) |
| **F-12** | Bonus feature: Browser-native voice STT/TTS (`continuous=true`, `4.5s` silence) | `PARTIAL` | Code + Docker build pass; **live hardware mic QA `NOT RUN`** (`BL-16`) |
| **F-13** | Cross-city ETA mismatch warning | `PARTIAL` | Approximate flag works; explicit cross-city warning not yet added (`BL-12`) |

---

## 2. Security Gates

| Gate | Requirement | Status | Evidence / Blocker |
|---|---|---|---|
| **S-01** | No secrets committed to Git history or frontend bundle | `PASS` | Verified during `dcfb383` push; hardened `.gitignore` |
| **S-02** | Previously chat-shared Supabase secret key & Gemini API key rotated | `BLOCKED` | Pending user dashboard rotation (`BL-02`) |
| **S-03** | Row Level Security enabled on all public tables (`15/15`) & `SET search_path = ''` RPCs | `PASS` | Local PG verified (`15/15` `rowsecurity = t`); re-verify on Cloud after `BL-03` |
| **S-04** | Cross-user isolation on profile, cart, saved carts, confirmations, orders, conversations & delete chat | `PASS` | Verified via `404`/`403` live tests across 2 independent temp users |
| **S-05** | `POST /api/auth/signup` disables `autoConfirm` in `NODE_ENV=production` & CORS locked to `ALLOWED_ORIGINS` | `PASS` | Implemented in `apps/server/src/app.ts` & `routes/auth.ts`; re-verify in live prod env (`BL-08`) |
| **S-06** | Prompt injection descriptions treated strictly as untrusted data | `PASS` | All 8 dataset injections isolated & verified |
| **S-07** | Durable `policy_audit_events` populated on allow/deny decisions | `PASS` | `PostgresPolicyAuditSink` & `SupabasePolicyAuditSink` wired in `buildServer()`; live E2E verified (`D0010` deny + `D0022` allow) |
| **S-08** | Missing `veg_type` fails closed for all diet modes (including `nonveg`) | `PASS` | `normalizeVegType()` fails closed across all 5 modes (`batch-a-hardening.test.ts` + 3,000-dish suite) |
| **S-09** | Pino logger redacts `authorization`, `cookie`, `password`, `token`, `confirmation_id` | `PASS` | Configured in `apps/server/src/app.ts` L36–L47 |

---

## 3. Reliability & Performance Gates

| Gate | Requirement | Status | Evidence / Blocker |
|---|---|---|---|
| **R-01** | Default `GEMINI_MODEL` uses verified responsive model (`gemini-3.5-flash-lite`) | `PARTIAL` | `config.ts` L40 and `render.yaml` L25 still default to `gemini-3.8-flash` (`BL-05`) |
| **R-02** | Graceful handling of empty-body `DELETE`, `4xx` FastifyError passthrough, SSE CORS | `PASS` | Verified live (`4/4` delete + `5/5` CORS/auth) |
| **R-03** | Frontend main JS bundle `<500 kB` (no Vite chunk warning) | `PARTIAL` | Current Docker bundle `index-Dk1GtxUQ.js` is `697.0K` (`BL-17`) |
| **R-04** | Multi-instance SSE horizontal broadcast | `DEFERRED` | In-process `OrderEventBus` (`EventEmitter`) fine for single-instance Render starter (`BL-21`) |
| **R-05** | Rolling conversation summary for threads `>30` messages | `DEFERRED` | Bounded `LIMIT 30` window active (`BL-19`) |
| **R-06** | Local source archives preserved untouched (`1797832421911-twiggy_genie_v1.zip`, `stitch_twiggy_genie_ai_interface.zip`) | `PASS` | Verified intact (`87,361` bytes & `18,659` bytes) |

---

## 4. Quality & Evaluation Gates

| Gate | Requirement | Status | Evidence / Blocker |
|---|---|---|---|
| **Q-01** | TypeScript compiles cleanly across all 5 workspaces | `PASS` | Verified prior to audit (`0` errors across `@twiggy/{contracts,domain,database,server,web}`) |
| **Q-02** | Unit, security & MCP protocol test suite passing | `PASS` | **`64 / 64 PASS`** (`21` suites, `0` failed, `0` skipped, `6.63s`, includes Batch A/B/Voice tests) |
| **Q-03** | Full `>=25` (target `40`) challenge intents evaluated end-to-end (`M6`) & persisted to `eval_runs` | `NOT RUN` | `public.eval_runs = 0`; runner lacks DB persistence & diet/allergen assertions (`BL-06`, `BL-07`) |
| **Q-04** | Automated CI workflow (`.github/workflows/ci.yml`) | `NOT RUN` | File does not exist yet (`BL-14`) |
| **Q-05** | Playwright desktop + mobile E2E suite | `NOT RUN` | Zero Playwright specs exist; Chrome `DevToolsActivePort` disabled (`BL-15`) |
| **Q-06** | Uncommitted local work (34 files) committed & pushed to `origin/main` | `BLOCKED` | Awaiting user approval (`BL-01`) |

---

## 5. Deployment Gates

| Gate | Requirement | Status | Evidence / Blocker |
|---|---|---|---|
| **D-01** | Production Dockerfile (`apps/server/Dockerfile`), `render.yaml`, `apps/web/vercel.json` present | `PASS` | All 3 files verified present |
| **D-02** | Backend deployed over public HTTPS (`/health` & `/mcp`) | `BLOCKED` | Pending `BL-01`–`BL-05` & user approval (`BL-08`) |
| **D-03** | Frontend deployed over public HTTPS (Vercel) connected to HTTPS backend | `BLOCKED` | Pending `BL-08` |
| **D-04** | External MCP client & MCP Inspector verified against live HTTPS `/mcp` | `BLOCKED` | Pending `BL-08` (`BL-09`) |
| **D-05** | Operational runbook (`docs/RUNBOOK.md`) | `NOT RUN` | Scheduled in `BL-20` |

---

## Summary Verdict (as of `2026-12-23`)
- **Codebase & local core commerce readiness:** **Strong** (`48/48` tests, live PG `16.16` integrity, zero mocked paths).
- **Public submission readiness:** **NOT READY** until `BL-01` (Git commit/push), `BL-02` (key rotation), `BL-03`/`BL-04` (Supabase Cloud SQL + dataset), `BL-05`–`BL-07` (`gemini-3.5-flash-lite` + persisted `>=25/40` eval batch), and `BL-08`/`BL-09` (public HTTPS deploy + external `/mcp` test) are completed.

---

## 4. Technical Risk Register

*Source: `TECHNICAL_RISK_REGISTER.md`*

# Twiggy Genie — Technical Risk Register

**Date:** `2026-12-23` • **Scope:** Security, Reliability, Challenge Evaluation, Deployment & Maintenance

| Risk ID | Risk Description | Probability | Impact | Severity | Mitigation Strategy | Owner / Required Action | Verification Method |
|---|---|---|---|---|---|---|---|
| **RSK-01** | **Chat-exposed Supabase secret key & Gemini API key** could allow unauthorized admin DB/Auth access or API billing abuse if leaked further | Medium | Critical | **CRITICAL** | Rotate both keys immediately; keep secrets only in gitignored `.env` and hosting secret managers; scan Git before push | **User** (Supabase & Google AI Studio dashboards — `BL-02`) | Confirm old keys return `401`/`403`; `git grep` finds zero keys |
| **RSK-02** | **Supabase Cloud schema missing (`404 PGRST205`)** blocks production deployment, external evaluation, and forces local hybrid `auth.users` mirroring | High | Critical | **CRITICAL** | Execute `supabase/apply_all.sql` (`0001`–`0007`) in Cloud SQL Editor, import `120`/`3,000` dataset, and remove need for scratch hybrid launcher | **User** runs SQL (`BL-03`), then agent runs `dataset:import`/`verify` (`BL-04`) | `15/15` Cloud tables RLS-on; `restaurants=120`, `dishes=3000` |
| **RSK-03** | **Default `GEMINI_MODEL=gemini-3.8-flash`** in both `apps/server/src/config.ts` (L40) and `render.yaml` (L25) timed out (`>12s`) on this Gemini account — causes broken deployments/evals | High | High | **HIGH** | Update default in `config.ts`, `render.yaml`, and `.env.example` to verified `gemini-3.5-flash-lite`; add env override documentation | Engineering (`BL-05`) | Boot server with default env & complete live chat turn `<5s` |
| **RSK-04** | **`eval_runs = 0` & incomplete `run-evals.ts` assertions** — `allergenV` / `dietV` are never incremented and results aren't saved to `public.eval_runs`, risking unverified `M6` (`>=25/40` intents) submission claim | High | High | **HIGH** | Fix evaluator assertions to inspect tool traces/cart items deterministically, persist summaries to `public.eval_runs`, and run `>=25` (target `40`) intents | Engineering (`BL-06`) + **User** paid-API approval (`BL-07`) | Unit test proves evaluator catches synthetic violations; DB row in `public.eval_runs` |
| **RSK-05** | **34 uncommitted local files** (`0006`, `0007`, persistent drawer, delete chat, `PolicyError` fix, token-AND search) risk accidental loss or divergence from `origin/main` | Medium | High | **HIGH** | Keep read-only backup posture; commit & push cleanly on `main` (or feature branch) after diff/secret check — never `reset --hard` or `clean` | **User** commit/push approval (`BL-01`) | `git status` clean & `origin/main` contains `0006`, `0007`, fixes |
| **RSK-06** | **Unwired `policy_audit_events` DB sink** — `GuardrailPolicyEngine` defaults to `InMemoryPolicyAuditSink`, losing all security/policy audit logs on restart | Medium | Medium | **MEDIUM** | Implement non-blocking `DbPolicyAuditSink` in `packages/database` and wire into `CommerceService` inside `buildServer()` | Engineering (`BL-10`) | Trigger denied allergen add; confirm sanitized row inserted in `public.policy_audit_events` |
| **RSK-07** | **`Allow for family` mutates persistent profile mode** — clicking the modal sets `profiles.diet_enforcement_mode = 'preference'` across future orders until manually reverted | Medium | Medium | **MEDIUM** | Keep allergens 100% strict (already true); add prominent persistent amber indicator + 1-click **"Revert to strict"** button in header/cart; evaluate optional future cart-scoped recipient mode | Engineering (`BL-13`) | UI shows active preference banner across routes; 1-click restores `'strict'` |
| **RSK-08** | **Single-instance `OrderEventBus` (`EventEmitter`)** drops live SSE updates across multiple backend replicas | Low (now) / High (scaled) | Medium | **MEDIUM** | Acceptable on single Render starter instance (DB-persisted `OrderSimulator` + polling fallback remain durable); migrate to PG `LISTEN/NOTIFY` or Supabase Realtime before scaling `>1` replica | Engineering (deferred — `BL-21`) | Multi-instance SSE test once scaled |
| **RSK-09** | **No Playwright browser E2E or CI pipeline** — regressions in persistent drawer, mid-stream navigation, saved-cart modals, or mobile layout can escape unit/API tests | Medium | Medium | **MEDIUM** | Add `.github/workflows/ci.yml` + Playwright Chromium desktop/mobile E2E specs | Engineering (`BL-14`, `BL-15`) | Green GitHub Actions + `npx playwright test` |
| **RSK-10** | **Cross-city centroid ETA anomaly (`1,494 min`)** when customer city differs from restaurant city (e.g., Hyderabad user viewing Bengaluru `R001`) | Medium | Low | **MEDIUM** | Detect `restaurant.city !== customer.city` in `eta.ts` / `CommerceService`, surface explicit `cross_city_warning` badge/note without faking ETA | Engineering (`BL-12`) | Unit test + UI check show warning on cross-city dish & preview |
| **RSK-11** | **Missing `veg_type` allowed under `case 'nonveg'`** in `dietaryGuard.ts` (inconsistent with `preference` mode which fails closed) | Low | Medium | **LOW** | Add `!dish.veg_type` deny guard to `case 'nonveg'` (challenge dataset has `0` nulls, so zero regressions) | Engineering (`BL-11`) | Unit test with `veg_type: null` denied for all 4 diet modes |
| **RSK-12** | **Frontend JS bundle size (`697.0K`)** exceeds Vite's `500 kB` threshold, slowing first load on mobile networks | Medium | Low | **LOW** | Add `React.lazy()` + `<Suspense>` route splitting in `App.tsx` | Engineering (`BL-17`) | Docker `vite build` shows entry chunk `<500 kB` |
| **RSK-13** | **Dataset quirks (Intent `#6` `"Spice House 7"` missing; `R007` injection; `R031` `"Biryani Express"` serves Desserts; `R076` has 3 dishes named `"Hyderabadi Chicken Biryani"`)** can confuse evaluators | High | Low | **LOW** | Never mutate original dataset IDs/names; keep `availability_hint`, dish-ID disambiguation in `CartPanel`, and document anomalies in eval report | Already mitigated; document in `BL-07` | Eval report notes Intent `#6` honestly without fabricating match |
| **RSK-14** | **Windows Smart App Control blocks unsigned Rollup `.node` binary**, preventing native Windows `vitest` / `vite build` | High (local OS) | Low | **LOW** | Use `tsx --test` locally, Docker `node:22-alpine` for `vite build`, and Linux runner in GitHub Actions CI (`BL-14`) | Engineering | Linux CI & Docker build stay green |
| **RSK-15** | **Voice STT hardware behavior unverified live** (`continuous=true`, `4.5s` silence timeout, mobile Safari/Chrome quirks) | Medium | Low | **LOW** | Run interactive manual QA checklist on real desktop/mobile microphones over HTTPS (`BL-16`) | **User** (`BL-16`) | Recorded manual QA results in `QA_ACCEPTANCE_REPORT.md` |

---

## 5. Implementation Progress Tracker

*Source: `IMPLEMENTATION_PROGRESS.md`*

# Twiggy Genie — Implementation Progress Tracker

**Last Updated:** `2026-12-23` • **Git Baseline:** `main` @ `dcfb383` + 34 uncommitted files  
**Status Legend:** `DONE` | `IN_PROGRESS` | `AWAITING_APPROVAL` | `BLOCKED` | `NOT_STARTED` | `DEFERRED`

| Phase | Title | Status | Notes / Evidence | Gate / Next Trigger |
|---:|---|---|---|---|
| **0** | Repository & Audit Baseline Reconciliation | `DONE` | Read-only audit verified against live Git (`34` uncommitted files), `apply_all.sql` (`1,523` lines / `0001`–`0007`), `config.ts` & `render.yaml` (`gemini-3.8-flash`), `run-evals.ts` gaps, `App.tsx` eager imports, `eta.ts`, `dietaryGuard.ts`, Docker (`twiggy-genie-pg` + `twiggy-web-live` `697.0K` JS). Five strategy docs generated. | Review strategy docs |
| **1** | Safe Git Checkpoint (`34` local files) | `AWAITING_APPROVAL` | Zero code modified yet; waiting for explicit user approval to commit/push `dcfb383` delta (`BL-01`). | User approves commit/push |
| **2** | Key Rotation & `GEMINI_MODEL` Default Fix | `AWAITING_APPROVAL` | Rotate chat-shared Supabase secret & Gemini keys (`BL-02`); switch `config.ts` & `render.yaml` default to `gemini-3.5-flash-lite` (`BL-05`). | User rotates keys + approves code edit |
| **3** | Supabase Cloud Schema (`0001`–`0007`) & Dataset Import | `BLOCKED` | Cloud currently returns `404 PGRST205 public.restaurants`. Ready to execute `supabase/apply_all.sql` + `dataset:import`/`verify` (`BL-03`, `BL-04`). | User executes `apply_all.sql` in Cloud SQL Editor |
| **4** | Deterministic Safety & Policy Hardening | `DONE` | `PostgresPolicyAuditSink`/`SupabasePolicyAuditSink` (`BL-10`), fail-closed `nonveg` (`BL-11`), cross-city ETA warnings (`BL-12`), persistent `preference`-mode banner + revert (`BL-13`), substitution ranker + weather provider abstraction (`64/64` tests + live audit E2E `PASS`). | Report: `docs/PARTIAL_FEATURE_COMPLETION_REPORT.md` |
| **5** | Eval Harness Upgrade & Full `>=25/40` Intent Batch | `NOT_STARTED` | Fix `run-evals.ts` diet/allergen checks & `eval_runs` DB persistence (`BL-06`), then execute `40`-intent run (`BL-07`). | Paid Gemini batch approval (`BL-07`) |
| **6** | Performance & Token Optimization | `NOT_STARTED` | `React.lazy()` splitting (`BL-17`), trim LLM `search_restaurants` payload (`BL-18`), rolling summary for `>30` msgs (`BL-19`). | Can run in parallel with Phase 4/7 |
| **7** | CI Pipeline & Playwright Desktop/Mobile E2E | `NOT_STARTED` | `.github/workflows/ci.yml` (`BL-14`) + Playwright specs (`BL-15`). | Can run in parallel with Phase 4/6 |
| **8** | Staging / Production HTTPS Deployment | `BLOCKED` | Render Docker (`apps/server`) + Vercel (`apps/web`) (`BL-08`). | Phases 1–5 + user deploy approval |
| **9** | External HTTPS `/mcp` & Voice Hardware Verification | `BLOCKED` | MCP Inspector + remote client (`BL-09`) + manual mic QA (`BL-16`). | Phase 8 + user mic check |
| **10** | Multi-Instance SSE Bus (`LISTEN/NOTIFY` / Realtime) | `DEFERRED` | Needed only before scaling backend `>1` replica (`BL-21`). | Triggered by horizontal scaling |
| **11** | Operational Runbook & Audit Verification | `NOT_STARTED` | `docs/RUNBOOK.md` + verify `policy_audit_events` & redacted logs (`BL-20`). | After Phase 4/8 |
| **12** | Optional Conversation Archive (`archived_at`) | `DEFERRED` | Hard delete cascade already works (`BL-22`). | Optional product request |
| **13** | Collaborative Multi-Participant Group Ordering | `DEFERRED` | Distinct from single-user `preference` mode (`BL-23`). | Post-submission |
| **14** | Weather-Aware Suggestions | `DEFERRED` | Not required for Round 2 (`BL-24`). | Post-submission |

## Previously Completed Core Foundation (Preserved — Do NOT Rebuild)
- Dataset import & verification on local PostgreSQL `16.16` (`120` restaurants, `3,000` dishes, `0` orphans, `15/15` RLS).
- Migrations `0001`–`0007` applied locally (`0006` mixed cart + provenance, `0007` saved carts per restaurant).
- Exact 8 MCP v2 tools (`@modelcontextprotocol/server@2.6.0`), `POST /api/eval/token`, `POST /api/auth/signup`, SSE CORS fix.
- `48/48` automated unit/security/MCP tests passing (`14` suites, `0` failures, `11.99s`, run `2026-12-23`).
- Persistent global `GenieContext` + `PersistentGenieDrawer`, delete chat (`ON DELETE CASCADE`), `PolicyError` metadata forwarding, token-AND search + `availability_hint`, continuous `4.5s` voice STT/TTS, Hinglish/Hindi ordering, preference memory (`0005`), SSE order tracking.

