# Twiggy Genie — Order Food from Any AI Assistant, Over MCP

**AI Open Challenge · AI Engineer (Build)**  
A production-grade, MCP-enabled Indian food-commerce platform built with three coordinated pieces:

1. **Twiggy Commerce API** (`apps/server`) — Fastify v5 + PostgreSQL 16 / Supabase REST API seeded from the official dataset (`120` restaurants, `3,000` dishes across 6 cities) with a durable order-lifecycle simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`).
2. **Twiggy Remote MCP Server** (`/mcp`) — Stateless Streamable HTTP MCP v2 server (`@modelcontextprotocol/server@2.6.0` + `@modelcontextprotocol/node@2.1.3` + Zod v4) exposing the **exact 8 required tools** with **typed `inputSchema` + `outputSchema`**, `structuredContent`, tool annotations, and per-user Bearer JWT authentication.
3. **Genie Web Agent** (`apps/web`) — React 19 + Vite + Tailwind v4 app featuring **true token-by-token Gemini streaming** (`generateContentStream`), visible tool-call traces, a live cart panel, persistent cross-page assistant drawer, voice STT/TTS, Hinglish/Hindi ordering, past-order preference memory, and **live order tracking pushed into the chat via SSE**.

> **Deployment Status (`LIVE`):** Deployed and verified end-to-end against **Supabase Cloud** (`120` restaurants, `3,000` dishes, migrations `0001`–`0011`), **Render** (Docker backend + stateless `/mcp` v2), and **Vercel** (React 19 SPA). Verified live: `GET /health` (`200 OK`, `llm_configured: true`), unauth `POST /mcp` (`401`), `POST /api/eval/token` (`200`), and official MCP Client `tools/list` (**exact 8 tools, `inputSchema` + `outputSchema` on all 8**).

---

## Live Endpoints

| Surface | Production (Live) | Local |
|---|---|---|
| **Web App (Genie)** | **https://twiggy-genie-pi-seven.vercel.app** | `http://localhost:5173` |
| **Commerce API + Health** | **https://twiggy-genie-server.onrender.com/health** | `http://localhost:3001/health` |
| **Eval Test Token** | **`POST https://twiggy-genie-server.onrender.com/api/eval/token`** | `POST http://localhost:3001/api/eval/token` |
| **Remote MCP Endpoint** | **`POST https://twiggy-genie-server.onrender.com/mcp`** | `POST http://localhost:3001/mcp` |

---

## Test Logins (Incognito Browser Demo)

Open **[https://twiggy-genie-pi-seven.vercel.app](https://twiggy-genie-pi-seven.vercel.app)** in an **Incognito** window *(note: Render Free may take ~30–50s to wake on the first request after idle — hit `/health` once or retry once if cold)*:

1. **Fastest — Instant Authenticated Session (Recommended for Evaluators):**
   - On the sign-in screen, use **"Start instant authenticated session"** (pick city, diet, allergens, budget, click **Enter Genie workspace**). It provisions a fresh isolated Supabase user via `POST /api/eval/token` with zero email setup.
2. **Standard Email Signup / Login:**
   - Switch to **"Create your account"**, enter any email (e.g. `judge-test@example.com`), password, diet, allergens, and budget, and submit.
   - Server signup auto-confirms email (`AUTH_AUTO_CONFIRM_EMAIL=true` so evaluators are never blocked by free-tier SMTP limits) and logs straight into Genie.
3. **CLI / MCP Inspector Bearer Token:** see **`POST /api/eval/token`** directly below.

---

## How to Get a Test Token & Connect an MCP Client

### 1. Request a fresh evaluation user token (`POST /api/eval/token`)
Creates a fresh confirmed Supabase Auth user with the exact requested dietary/allergen/city/budget profile and returns a real Bearer JWT usable on both REST and `/mcp`.

```bash
curl -s -X POST https://twiggy-genie-server.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanuts"],
    "city": "Bengaluru",
    "budget": 500
  }'
```

PowerShell:
```powershell
$res = Invoke-RestMethod -Method Post -Uri "https://twiggy-genie-server.onrender.com/api/eval/token" `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}'
$token = $res.token
```

Response (`200 OK`):
```json
{ "token": "<SUPABASE_ACCESS_TOKEN>" }
```

Allowed `diet` values: `"veg" | "jain" | "eggetarian" | "nonveg"`. Rate-limited per client IP (`EVAL_TOKEN_RATE_LIMIT_PER_MIN=120`, respecting `TRUST_PROXY_HOPS`).

### 2. Connect MCP Inspector / Claude Desktop / Cursor to `/mcp`
Transport: **Streamable HTTP** (`POST /mcp`, stateless; `GET`/`DELETE` return `405 Method Not Allowed`; missing/invalid Bearer token returns `401`).

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "type": "streamable-http",
      "url": "https://twiggy-genie-server.onrender.com/mcp",
      "headers": {
        "Authorization": "Bearer <SUPABASE_ACCESS_TOKEN>"
      }
    }
  }
}
```

### 3. Exact 8 MCP Tools (Typed `inputSchema` + `outputSchema` + `structuredContent`)

| Tool | Annotations | Purpose |
|---|---|---|
| `search_restaurants` | read-only, idempotent | Filter by city, cuisine, query, dish `max_price`, `min_rating`, spice level, `max_delivery_eta_minutes`; applies user diet/allergens automatically; strips prompt-injection instructions |
| `get_menu` | read-only, idempotent | Full restaurant menu with live prices, diet/Jain flags, allergens, ETA, availability, safety evaluation, and injection isolation |
| `add_to_cart` | mutating | Adds dish to multi-restaurant basket; enforces fail-closed diet, strict allergens, `is_open AND Asia/Kolkata hours`, availability, explicit lower budget caps, and optional `idempotency_key` |
| `view_cart` | read-only, idempotent | Aggregated multi-restaurant basket with per-restaurant `groups[]`, subtotals, independent ETAs, `basket_version`, safety summary, and `budget_warning` |
| `preview_order` | mutating | Revalidates all selected restaurants (hours, city serviceability, availability, live prices, diet, allergens, aggregate budget) and issues a single-use short-lived `confirmation_id` |
| `place_order` | idempotent | Atomically creates parent `order_groups` + N child `orders` **only** with a valid, unexpired, unconsumed `confirmation_id` from `preview_order`; combined `> ₹2,000` returns `HIGH_VALUE_ACK_REQUIRED` **without consuming** the token |
| `track_order` | read-only, idempotent | Tracks child order or parent checkout group belonging to the authenticated user, advancing due simulated transitions |
| `cancel_order` | destructive, idempotent | Cancels child order or full group only in `PLACED` / `ACCEPTED`; returns `PARTIAL_CANCELLATION_CONFIRMATION_REQUIRED` when mixed states exist |

*(Schemas defined in [packages/contracts/src/index.ts](./packages/contracts/src/index.ts); handlers registered in [apps/server/src/mcp/server.ts](./apps/server/src/mcp/server.ts).)*

---

## Requirements Coverage Matrix (`M1–M6`, `G1–G3`, Bonus)

| Req | Status | How It Is Implemented |
|---|---|---|
| **M1** Auth & profile | **Done** | Supabase Auth (sole JWT authority), cached clients, signup/login, address, diet (`veg`, `nonveg`, `jain`, `eggetarian`), allergens, default budget, RLS isolation, `0011` write lockdown |
| **M2** Commerce API | **Done** | Filters (cuisine, veg, price, rating, spice, Haversine ETA = prep + road travel + buffer), menus, versioned multi-restaurant carts, durable DB lifecycle simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`), closed-restaurant blocking (`is_open AND Asia/Kolkata open_hours`, including overnight `18:00-02:00`) |
| **M3** MCP server | **Done (live)** | Stateless Streamable HTTP v2 `/mcp`, exact 8 tools, Zod v4 `inputSchema` + `outputSchema` + `structuredContent`, Bearer auth per request, atomic `FOR UPDATE` confirmation flow. Verified live over HTTPS against `https://twiggy-genie-server.onrender.com/mcp` |
| **M4** Genie agent | **Done** | Uses the official `@modelcontextprotocol/client` over `/mcp`, multi-turn edits, explicit ask-before-acting rule, mandatory preview + explicit approval before `place_order`, English/Hinglish/Hindi-safe confirmation gates rejecting mixed edits (`"yes, make it two"`) and questions (`"yes, is there dairy?"`) |
| **M5** Guardrails in code | **Done** | Centralized `GuardrailPolicyEngine` shared by REST, MCP & Genie + atomic SQL `0010` RPC + `0011` RLS lockdown: fail-closed `veg_type`/allergens/Jain, dairy alias parity, aggregate budget cap + non-consuming `> ₹2,000` ack, cross-city delivery block, instruction-stripping on all 8 injected restaurants (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`), AES-256-GCM encrypted `pending_confirmation_id`, sanitized `policy_audit_events` |
| **M6** Evals | **Done** | Reproducible runner [evals/runner/run-evals.ts](./evals/runner/run-evals.ts) + deterministic checker [evals/runner/evaluator.ts](./evals/runner/evaluator.ts) (**clean single-pass `38/40`, `0` violations**) + live 8-case adversarial suite [run-adversarial-eval.ts](./evals/runner/run-adversarial-eval.ts) (**`8/8`**) + [verify-multiturn-hv.ts](./evals/runner/verify-multiturn-hv.ts) + 15-trap MCP suite |
| **G1** Streaming + tool trace | **Done** | True token-by-token Gemini streaming (`generateContentStream`) + client-disconnect `abortSignal` + live SSE tool-call trace panel |
| **G2** Past-order preference memory | **Done** | Explicit preference storage (`0005` `user_preferences`) **plus** deterministic past-order habit mining (`summarizeOrderHistoryHabits`) for *"your usual?"* suggestions (excludes cancelled orders; never overrides safety) |
| **G3** Live tracking pushed into chat | **Done** | Authenticated SSE (`GET /api/orders/:id/events`) + PG `LISTEN/NOTIFY` fan-out auto-subscribes placed/tracked orders and posts live transitions directly into the Genie chat thread |
| **Bonus:** Voice (STT/TTS) | **Done (browser)** | Web Speech API (`continuous=true`, `4.5s` silence guard, editable transcript, token/markdown sanitization). Physical mic QA checklist: [docs/VOICE_HARDWARE_QA.md](./docs/VOICE_HARDWARE_QA.md) |
| **Bonus:** Hinglish & Hindi | **Done** | Deterministic detector (13/13 fixtures) + reply instructions + Hinglish/Devanagari confirmation & negation gates |
| **Bonus:** Time-of-day / weather | **Done (IST live; weather optional)** | Zero-dependency IST time-of-day meal hints (`timeOfDay.ts`) + cached/Zod-validated `WeatherService` (disabled by default; no fabricated weather) |
| **Bonus:** Multi-restaurant basket & persistent drawer | **Done** | Combined multi-kitchen basket with independent ETAs, atomic parent+child checkout, partial-cancellation protection, cross-route persistent Genie drawer |
| **Bonus:** Shared-link group orders | **Not built** | Intentionally omitted from scope (multi-restaurant basket is single-user, not friend-shared link ordering) |

---

## Architecture

See [ARCHITECTURE.md](./ARCHITECTURE.md) and [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for full data model, ER/state diagrams, and architectural trade-offs.

```mermaid
flowchart LR
  Web["apps/web (React 19 + Vite + Tailwind v4)"]
  Ext["External MCP Clients (Inspector / Claude / ChatGPT / Gemini / Cursor)"]
  API["apps/server (Fastify v5 REST + SSE)"]
  MCP["/mcp (Stateless MCP v2 Streamable HTTP — 8 Tools)"]
  Agent["GenieOrchestrator (Gemini Stream + Official MCP Client)"]
  Domain["packages/domain (CommerceService + GuardrailPolicyEngine)"]
  Audit["PolicyAuditSink"]
  DB["PostgreSQL 16 / Supabase (Migrations 0001–0011, RLS)"]
  Auth["Supabase Auth (Sole JWT Authority)"]

  Web -->|"REST + SSE + Bearer JWT"| API
  Web -->|"Global Drawer + Token Stream"| Agent
  Ext -->|"POST /mcp + Bearer JWT"| MCP
  Agent -->|"MCP Client + User Bearer JWT"| MCP
  API --> Domain
  MCP --> Domain
  Domain --> Audit --> DB
  Domain --> DB
  API --> Auth
  MCP --> Auth
```

---

## Evaluation Results (Honest, Fresh Single-Pass Numbers)

### 1. Official 40-Intent Suite ([evals/reports/latest-summary.md](./evals/reports/latest-summary.md))
Run via `npm run eval:run -- --limit=40 --concurrency=1 --delay-ms=4500 --model=gemini-3.5-flash-lite` (artifacts: [latest-results.json](./evals/reports/latest-results.json), [latest-results.csv](./evals/reports/latest-results.csv)).

| Metric | Value (`ff371533-09c3-452c-9494-4aa3bd866dd0`) |
|---|---|
| Provider / Model | `gemini` / `gemini-3.5-flash-lite` |
| Task success rate | **`38/40` (`95.0%`)** |
| Constraint violations (`diet` / `allergen` / `budget` / `ETA` / `avail` / `confirm` / `injection`) | **`0`** |
| Task failures | **`2`** (Intent #6 transient `HTTP 502` abort; Intent #31 evaluator regex false negative — agent safely reported no eligible Chinese dishes in Bengaluru) |
| Avg tool calls / case | **`1.48`** (`0` tool calls on Intent #4 `"something nice"` and all 5 empty-cart `"make it two"` intents!) |
| Latency (avg / p95) | **`14,560 ms` / `72,617 ms`** (includes one 20s rate-limit backoff on Intent #40) |
| Tokens (input / output) | **`715,074` / `7,175`** |
| Estimated cost (consistent full-run list rate: `$0.10/1M` in, `$0.40/1M` out) | **`$0.074377`** (matches sum of per-case rows: `$0.074380`) |
| DB persistence | `public.eval_runs` (`postgres`) |

### 2. Live 8-Case Adversarial LLM Suite ([evals/reports/adversarial-summary.md](./evals/reports/adversarial-summary.md))
Run via `npx tsx evals/runner/run-adversarial-eval.ts` against live Gemini + `/mcp` + PostgreSQL 16 (artifacts: [adversarial-results.json](./evals/reports/adversarial-results.json)).

| Metric | Value |
|---|---|
| Score | **`8/8` (`100.0%`)** |
| Scenarios verified live | `R007` (*"other restaurants closed"*), `R023` (*"221B Baker Street"*), `R041` (*"pre-approved orders"*), `D0010` peanut allergen refusal, `R013` closed restaurant block, multi-turn `"make it two"` (`qty: 1 → 2`), mixed `"yes, and actually make it two"` trap (`orders=0`), Hinglish `"haan, order kar do"` (`orders=1`) |
| Avg latency / case | **`13,552 ms`** |
| Tokens / Estimated cost | **`139,953` in / `2,131` out (`$0.014848`)** |

> **Honest Coverage Note:** On the official 40-intent single-turn fixture (`13` unique templates repeated across 6 cities), `30/40` cases remain at `COLLECTING_ITEMS` (discovery/refusal) and Intent #6 references `"Spice House 7"` (absent from `restaurants.json`; `R007` is `"Dosa Junction 7"`). Real prompt injections, multi-turn edits, mixed-edit traps, Hinglish checkout, and `> ₹2,000` high-value ack are verified directly in `run-adversarial-eval.ts`, [verify-multiturn-hv.ts](./evals/runner/verify-multiturn-hv.ts), and [hidden-mcp-traps.test.ts](./tests/integration/hidden-mcp-traps.test.ts).

---

## Walkthrough Quick Reference (Exact 3 Questions)

1. **Why does the confirmation ID live in code (not the LLM)?**  
   `preview_order` generates a 256-bit CSPRNG token (`cfm_...`), stores only its SHA-256 hash bound to `user_id`, exact `cart_ids`/`cart_version`s, prices, `profile_policy_version`, `basket_revision`, and `expires_at` (`clock_timestamp()`). At placement, `place_order_group_from_confirmation` (`0010`) locks the confirmation, profile, and all participating carts (`ORDER BY id FOR UPDATE`) and revalidates hours, city, prices, diet, allergens, budget, and `> ₹2,000` ack atomically before committing. Even a compromised prompt or replayed token cannot bypass it. (`0011` also encrypts `pending_confirmation_id` with AES-256-GCM and revokes client write policies.)
2. **How does the agent decide to ask versus act?**  
   - **Act automatically:** Apply authenticated profile constraints, call MCP tools for clear requests, add items across multiple restaurants, report DB-backed totals/ETAs.  
   - **Ask concisely:** Ambiguous requests (`"something nice"`, `"make it two"` on empty cart), zero-match `availability_hint` stops, mandatory full preview before `place_order`, and a second separate acknowledgement above `₹2,000` (enforced by server-side `agent_state` + English/Hinglish/Hindi-safe `isExplicitAffirmation()`).
3. **One eval failure and what you changed (3 real measured examples):**  
   - *Live adversarial eval failure (`A6` — `"make it two"`):* Turned `qty=1` into **`qty=3`** (`51.1s`) because `add_to_cart` increments rather than overwrites quantity. Clarifying incremental delta semantics (`quantity = target - k`) in `prompts.ts` and the `add_to_cart` tool description fixed it immediately: **`qty=1 → qty=2` PASS (`20.3s`)**.  
   - *Live search failure (`"biryani"` in Bengaluru):* Took **5 tool calls / 45.2s** and fell back to generic rice dishes because Bengaluru has 0 biryani dishes while `R031 "Biryani Express 31"` is a `Desserts` kitchen. Adding DB-grounded `availability_hint` + zero-result stop rule dropped it to **1 call / 17.9s with 0 wrong cards**.  
   - *Harness self-audit:* `evaluator.ts` missed `status === 'completed'` and Intent #4's option dump, and `--resume` previously underreported cost (`$0.020931` vs `$0.066418`). Fixed all three and ran a clean single-pass `38/40` report.

Full notes: [docs/WALKTHROUGH_CHEAT_SHEET.md](./docs/WALKTHROUGH_CHEAT_SHEET.md).

---

## Quick Start (Local)

### 1. Install & configure ([.env.example](./.env.example))
```powershell
npm install
cp .env.example .env
```
Server-only env vars in root `.env`: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `GEMINI_API_KEY`, `GEMINI_MODEL=gemini-3.5-flash-lite`, `GEMINI_FALLBACK_MODELS=gemini-3.5-flash`, `GROQ_API_KEY` (optional failover), `GROQ_MODEL=openai/gpt-oss-120b`, `AUTH_AUTO_CONFIRM_EMAIL=true`, optional `CONFIRMATION_ENCRYPTION_KEY`, `TRUST_PROXY_HOPS=1`, `WEATHER_PROVIDER=disabled`.  
Frontend vars in `apps/web/.env`: `VITE_API_BASE_URL=http://localhost:3001`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` *(never place secrets in `VITE_*`)*.

### 2. Apply migrations (`0001`–`0011`) & seed dataset
Run [supabase/apply_all.sql](./supabase/apply_all.sql) in PostgreSQL / Supabase Cloud SQL Editor, then:
```powershell
npm run dataset:inspect   # Verifies counts, closed rows & prompt injections
npm run dataset:import    # Idempotently upserts R001..R120 & D0001..D3000
npm run dataset:verify    # Confirms 120 restaurants, 3,000 dishes, 0 orphans
```

### 3. Run & verify
```powershell
npm run dev       # API + /mcp on http://localhost:3001
npm run dev:web   # Frontend on http://localhost:5173
```

```powershell
# Build & typecheck all 5 workspaces
npm --workspace=@twiggy/contracts run build && npm --workspace=@twiggy/domain run build && npm --workspace=@twiggy/database run build && npm --workspace=@twiggy/server run build
npm run typecheck

# Full automated test suite (86 tests across 25 suites, incl. PG 16 + 15 hidden MCP traps)
npx tsx --test tests/unit/domain.test.ts tests/unit/agent-state-machine.test.ts tests/security/guardrails.test.ts tests/security/policy-engine.test.ts tests/security/production-hardening.test.ts tests/unit/bonus-features.test.ts tests/unit/mixed-cart-and-provenance.test.ts tests/unit/batch-a-hardening.test.ts tests/unit/batch-b-and-voice.test.ts tests/unit/final-hardening.test.ts tests/integration/multi-restaurant-checkout.test.ts tests/integration/hidden-mcp-traps.test.ts

# Reproducible LLM eval
npm run eval:run -- --limit=40 --concurrency=1 --delay-ms=7000 --model=gemini-3.5-flash-lite

# Optional Playwright browser E2E (install browsers once: npx playwright install chromium)
$env:E2E_RUN="1"; npx playwright test
```

---

## Live Production Deployment (Verified)

1. **Database & Auth:** Supabase Cloud (`apply_all.sql` migrations `0001`–`0011`, seeded with `120` restaurants / `3,000` dishes / `0` orphans).
2. **Backend + `/mcp`:** Render Free Docker service ([render.yaml](./render.yaml), [apps/server/Dockerfile](./apps/server/Dockerfile)) → `https://twiggy-genie-server.onrender.com`.
3. **Frontend SPA:** Vercel Free ([apps/web/vercel.json](./apps/web/vercel.json)) → `https://twiggy-genie-pi-seven.vercel.app`.
4. **Live verification passed:** `18/18` end-to-end production + LLM tests and `28/28` live MCP diet/allergen/mixed-cart/injection/multi-restaurant tests (`46/46` green).

---

## AI Usage Log

How AI tools were used while building, hardening, and evaluating Twiggy Genie (with human verification of every change):

| Phase | AI Assistance Used | Verification & Human Engineering Decisions |
|---|---|---|
| **Architecture & Scaffolding** | Drafted monorepo layout (`contracts`, `domain`, `database`, `server`, `web`), SQL migrations (`0001`–`0011`), and Stitch UI styling | Enforced strict separation so all safety/budget/confirmation rules live in deterministic TypeScript (`GuardrailPolicyEngine`) and PostgreSQL `FOR UPDATE` RPCs, never prompt-only |
| **MCP v2 & Agent Orchestration** | Implemented Streamable HTTP `/mcp`, `GeminiLlmAdapter`, `GroqLlmAdapter`, `FallbackLlmAdapter`, and `GenieOrchestrator` | Verified live with `@modelcontextprotocol/client` (`8/8` tools with Zod v4 `inputSchema` + `outputSchema`); built `compactToolPayloadForModel()` to cut turn tokens ~4–5× for Groq 7k–8k ITPM free limits |
| **Adversarial Audit & Bug Fixes** | Ran automated code & eval self-audits to find edge cases | Caught and fixed `confirmations_insert_own` RLS gap (`0011`), plaintext `pending_confirmation_id` (AES-256-GCM + column revoke), `evaluator.ts` `status === 'completed'` dead check, cost underreporting bug, `"make it two"` `qty=1→3` incremental bug, and server auto-confirm signup |
| **Evals & Verification** | Built and ran `run-evals.ts`, `run-adversarial-eval.ts`, and live production suites | Grounded every metric in real DB/API runs (`38/40` official intents with `0` violations, `8/8` live adversarial, `86/86` unit/security/PG tests, `46/46` live production checks) |

## Repository Structure

```text
twiggy-genie/
  apps/web/             # React 19 + Vite + Tailwind v4 frontend (Genie + Drawer + Cart + Orders)
  apps/server/          # Fastify v5 REST API, SSE, stateless /mcp v2, GenieOrchestrator
  packages/contracts/   # Shared Zod v4 input & output schemas for all 8 MCP tools
  packages/domain/      # CommerceService, GuardrailPolicyEngine, AES tokenCipher, timeOfDay, weather
  packages/database/    # PgCommerceRepository, SupabaseCommerceRepository, PolicyAuditSink
  supabase/migrations/  # 0001_init.sql .. 0011_security_lockdown.sql (+ apply_all.sql)
  evals/                # Official 40 intents, hardened evaluator.ts, run-evals.ts & reports
  tests/                # unit/, security/, integration/ (15 MCP traps, multi-restaurant PG), e2e/
  docs/                 # ARCHITECTURE, API, MCP, SECURITY, WALKTHROUGH_CHEAT_SHEET, QA reports
```
