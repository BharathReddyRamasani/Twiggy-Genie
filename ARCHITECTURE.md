# Architecture — Twiggy Genie

> Canonical full architecture reference: [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md).

## 1. System Diagram

```mermaid
flowchart LR
  Web["apps/web (React 19 + Vite 6 + Tailwind v4)"]
  Ext["External MCP Clients (Inspector / Claude / ChatGPT / Gemini / Cursor)"]
  API["apps/server (Fastify v5 REST + SSE)"]
  MCP["/mcp (Stateless Streamable HTTP v2 — 8 Typed Tools)"]
  Agent["GenieOrchestrator (Gemini -> Groq Failover + Official MCP Client)"]
  Domain["packages/domain (CommerceService + GuardrailPolicyEngine)"]
  DB["PostgreSQL 16 / Supabase (Migrations 0001-0011, RLS)"]
  Auth["Supabase Auth (Sole JWT Authority)"]

  Web -->|"REST + SSE + Bearer JWT"| API
  Web -->|"Global Drawer + Token Stream"| Agent
  Ext -->|"POST /mcp + Bearer JWT"| MCP
  Agent -->|"MCP Client + User Bearer JWT"| MCP
  API --> Domain --> DB
  MCP --> Domain
  API --> Auth
  MCP --> Auth
```

## 2. Data Model Summary (`0001`–`0011`)

- **Catalogue:** `restaurants` (`R001`–`R120`, `data_source` provenance) → `dishes` (`D0001`–`D3000`, integer `price_paise`, `veg_type`, `jain_friendly`, `allergens[]`, `spice_level`).
- **Identity & Personalization:** `profiles` (`1:1` `auth.users`, `diet`, `diet_enforcement_mode`, `allergens[]`, `default_budget_paise`, auto-incrementing `policy_version`), `user_preferences`.
- **Multi-Restaurant Cart & Checkout:** `carts` (unique active per `(user_id, restaurant_id)` + `saved` carts), `cart_items`, `cart_idempotency_keys`, `checkout_confirmations` (SHA-256 `token_hash` only, bound to `cart_refs`, `policy_version`, `basket_revision`, `clock_timestamp()` TTL), `checkout_budget_authorizations`.
- **Orders & Audit:** `order_groups` (parent) → `orders` (per-restaurant child lifecycle + `next_transition_at`), `order_items`, `order_status_events`, `conversations` (`pending_confirmation_id` AES-256-GCM encrypted + column `SELECT` revoked), `messages`, `tool_execution_events`, `policy_audit_events`, `eval_runs`.

## 3. Core Architectural Trade-Offs

- **Code-enforced guardrails & SQL `FOR UPDATE` vs prompt-only checks:** Deterministic safety (`GuardrailPolicyEngine` + atomic `place_order_group_from_confirmation` RPC) eliminates prompt-injection bypasses (`R007`–`R118`), race conditions, and stale totals at the cost of extra server state plumbing.
- **Stateless `/mcp` Streamable HTTP vs sticky SSE sessions:** Horizontally scalable per-request `McpServer` + Bearer auth works cleanly on single/multi-instance containers; `GET /mcp` returns `405` and Genie opens a loopback MCP connection per turn.
- **LLM context compaction vs raw MCP payloads:** `compactToolPayloadForModel()` cuts LLM turn tokens ~4–5× (`17.9k → ~3.5–4.6k`) to stay within free-tier TPM limits while preserving full typed schemas for external MCP clients.
- **Multi-provider failover (`Gemini → Groq`) & PG `LISTEN/NOTIFY` vs paid queues/Redis:** Zero extra infra cost with graceful degradation on quota/network errors.
- **Auto-confirm signup flag (`AUTH_AUTO_CONFIRM_EMAIL=true`) vs SMTP wait:** Prevents Supabase free-tier email rate limits from blocking incognito evaluators; easily toggled to `false` with custom SMTP.

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the complete ER diagram, state machine, and module boundaries.
