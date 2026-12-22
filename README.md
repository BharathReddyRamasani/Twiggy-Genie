# Twiggy Genie

**India AI Open — Round 2 (AI Engineer — Build)**  
An MCP-enabled Indian food-commerce platform with a deterministic safety layer, remote Streamable HTTP MCP server, and a Stitch-derived conversational AI ordering assistant (**Genie**).

---

## Architecture Overview

```mermaid
flowchart LR
  Web["apps/web (React + Vite + Tailwind + Stitch Tokens)"]
  Ext["External MCP Clients (Inspector / Claude / ChatGPT / Gemini / Cursor)"]
  API["apps/server (Fastify REST API)"]
  MCP["/mcp (Official MCP SDK Streamable HTTP)"]
  Agent["/api/agent/* (Genie Orchestrator + MCP Client)"]
  Domain["packages/domain (Guardrails, Pricing, ETA, Hours, Lifecycle)"]
  Contracts["packages/contracts (Shared Zod Schemas & Exact 8 Tool Contracts)"]
  DB["Supabase PostgreSQL (RLS + Atomic SECURITY DEFINER RPCs)"]
  Auth["Supabase Auth / Verified Bearer JWT"]
  LLM["Configurable LLM Adapter (@google/genai)"]

  Web -->|"REST + SSE + Bearer JWT"| API
  Web -->|"Streaming chat + Tool Trace"| Agent
  Ext -->|"Streamable HTTP + Bearer JWT"| MCP
  Agent -->|"Official MCP Client + User Bearer JWT"| MCP
  Agent --> LLM
  API --> Domain
  MCP --> Domain
  Domain --> Contracts
  Domain --> DB
  API --> Auth
  MCP --> Auth
```

**Single authoritative business-logic layer:** Both REST endpoints (`/api/*`) and MCP tools (`/mcp`) invoke `CommerceService` inside `packages/domain`. Genie connects through the real `@modelcontextprotocol/sdk` Streamable HTTP client to `/mcp` using the authenticated user's Bearer token — zero duplicated commerce logic.

---

## Repository Structure

```text
twiggy-genie/
  apps/
    web/                 # React 19 + Vite + Tailwind v4 frontend (exact Stitch design tokens)
    server/              # Fastify REST API + Streamable HTTP /mcp + Genie AI orchestrator
  packages/
    contracts/           # Shared Zod schemas, types & exact 8 MCP tool schemas
    domain/              # Authoritative commerce rules, guards, pricing, ETA, lifecycle
    database/            # PgCommerceRepository & SupabaseCommerceRepository
  supabase/
    migrations/          # 0001_init.sql (schema + RLS) & 0002_rpc.sql (atomic RPCs)
  scripts/               # inspect-dataset.ts, import-dataset.ts, verify-dataset.ts
  evals/                 # Normalized 40 intents & reproducible evaluation runner
  tests/                 # unit/ (node:test) & integration/ (real Postgres + MCP)
  docs/                  # ARCHITECTURE, API, MCP, SECURITY, EVALUATION, ASSET_INVENTORY
```

> Original read-only source archives in `d:\openai\` are never modified. Working copies live under gitignored `.work/`.

---

## Quick Start

### Prerequisites
- Node.js `>= 20` (tested on `v24.11.1`)
- npm workspaces (`npm >= 10`)
- Supabase project (recommended) **or** Docker Desktop for local PostgreSQL testing

### 1. Install dependencies
```bash
npm install
```

### 2. Configure environment
```bash
cp .env.example .env
```
Fill in:
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (from Supabase Dashboard → Project Settings → API)
- `DATABASE_URL` (from Supabase Dashboard → Project Settings → Database → Connection string)
- `GEMINI_API_KEY` (from Google AI Studio — server-only; never placed in `VITE_*`)
- `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (public frontend values only)

### 3. Apply SQL migrations
Run `supabase/migrations/0001_init.sql` then `supabase/migrations/0002_rpc.sql` against your Supabase Postgres database (or start local Docker Postgres via `docker compose -f docker-compose.local.yml up -d`, which automatically runs `scripts/local-pg-bootstrap.sql`, `0001_init.sql`, and `0002_rpc.sql`).

### 4. Inspect, import & verify dataset
```bash
npm run dataset:inspect   # Verifies counts, duplicates, orphans, closed rows & prompt injections
npm run dataset:import    # Idempotently upserts R001..R120 & D0001..D3000 + exports intents.v1.json
npm run dataset:verify    # Queries live DB to confirm row counts & R001/D0001 integrity
```

Verified source archive inspection counts (`1797832421911-twiggy_genie_v1.zip`):
- Restaurants: **120** (`R001`–`R120`, 20 per city across 6 cities; 9 with `is_open: false`)
- Dishes: **3,000** (`D0001`–`D3000`, 25 per restaurant, 0 orphans)
- Intents: **40** (13 unique templates; not imported as catalogue rows)
- Prompt-injection descriptions detected & preserved as untrusted data: **8** (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`)

### 5. Build & run locally
```bash
npm run build
npm run dev      # Starts API + /mcp + Genie server at http://localhost:3001
npm run dev:web  # Starts Stitch-derived React frontend at http://localhost:5173
```

---

## Exact Evaluation Token Endpoint

```http
POST /api/eval/token
Content-Type: application/json

{
  "diet": "veg",
  "allergens": ["peanuts"],
  "city": "Hyderabad",
  "budget": 500
}
```
Supported `diet` values: `veg`, `jain`, `eggetarian`, `nonveg`.  
Response:
```json
{
  "token": "VALID_BEARER_TOKEN"
}
```
Every call creates a fresh isolated user + profile and returns a real verified Bearer token accepted by both REST routes and `/mcp`.

---

## Remote MCP Server (`/mcp`)

Transport: **Streamable HTTP** (`@modelcontextprotocol/sdk` `StreamableHTTPServerTransport`).  
Authentication: `Authorization: Bearer <token>` verified on every request; sessions (`mcp-session-id`) are strictly bound to the authenticated `user_id`.

Exact 8 tools exposed:
1. `search_restaurants`
2. `get_menu`
3. `add_to_cart`
4. `view_cart`
5. `preview_order`
6. `place_order`
7. `track_order`
8. `cancel_order`

Connect with MCP Inspector:
```bash
npx @modelcontextprotocol/inspector
```
Choose **Streamable HTTP**, URL `http://localhost:3001/mcp`, and add header `Authorization: Bearer <token_from_eval_endpoint>`.

---

## Testing & Evaluation

```bash
npm run test:unit         # Pure domain, guardrail, money, ETA, hours, lifecycle tests
npm run test:integration  # Real Postgres + REST + Streamable HTTP /mcp + security tests
npm run eval:run          # Runs evals/fixtures/intents.v1.json & writes evals/reports/latest-*
```

---

## Deployment Notes

- **Backend (`apps/server`):** Persistent Node container (`apps/server/Dockerfile`, `render.yaml`) — supports long-lived Streamable HTTP MCP sessions and SSE streaming.
- **Frontend (`apps/web`):** Static SPA hosting (`apps/web/vercel.json`).
- **Database/Auth:** Managed Supabase PostgreSQL + Supabase Auth.

---

## Known Limitations / Pending External Credentials

- Live Supabase cloud credentials (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`) and `GEMINI_API_KEY` are not pre-configured in this workspace environment. Configure them in `.env` to run live Supabase Auth, DB import/verification, and full Gemini LLM natural-language evaluations.
- On Windows machines enforcing Smart App Control against unsigned native `.node` addons (e.g. `@rollup/rollup-win32-x64-msvc`), `vitest` and native `vite build` are blocked by OS policy. Unit/MCP/agent tests run natively via `tsx --test` (`node:test`), and `apps/web` production bundling should be run in Linux/Docker CI or on an environment permitting Rollup binaries.
