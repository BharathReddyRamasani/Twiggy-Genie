# Architecture — Twiggy Genie

## System Diagram

```mermaid
flowchart LR
  Web["apps/web (React 19 + Vite 6 + Tailwind v4)"]
  Ext["External MCP Clients (Inspector / Claude / ChatGPT / Gemini / Cursor)"]
  API["apps/server (Fastify v5 REST + SSE)"]
  MCP["/mcp (Stateless Streamable HTTP v2 — 8 Typed Tools)"]
  Agent["GenieOrchestrator (Gemini -> Groq Failover + Official MCP Client)"]
  Domain["packages/domain (CommerceService + GuardrailPolicyEngine)"]
  Audit["PolicyAuditSink (Redacted DB Audit)"]
  DB["PostgreSQL 16 / Supabase (Migrations 0001-0011, RLS)"]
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

## Module Boundaries

- **`packages/contracts`**: Zod v4 schemas, exact challenge enums (`veg|nonveg|jain|eggetarian`, `strict|preference`, `data_source`, `OrderStatus`, `OrderGroupStatus`, agent state machine), and exact **8 MCP tool input AND output schemas** (`SearchRestaurantsOutputSchema`, `GetMenuOutputSchema`, `CartViewOutputSchema`, `PreviewOrderOutputSchema`, `OrderOrGroupOutputSchema`).
- **`packages/domain`**: Pure TypeScript authoritative commerce layer (zero HTTP/SDK coupling):
  - `clock.ts` — injectable `Clock` (`SYSTEM_CLOCK` in production, `createFixedClock(...)` in tests).
  - `money.ts` — integer paise math, INR formatting, configurable delivery fee/tax defaulting to `0`.
  - `allergens.ts` & `guardrails/allergenGuard.ts` — unified canonical normalizer + alias dictionary (`peanuts`/`groundnut` → `peanut`, `prawns` → `shellfish`, `paneer`/`ghee`/`butter` → `dairy`), conservative ambiguous rejection (`nuts`, `lactose intolerance`), and fail-closed null metadata handling.
  - `diet.ts` & `guardrails/dietaryGuard.ts` — upfront `normalizeVegType()` allow-set rejecting missing/null/empty/unknown `veg_type` across **all** modes (`veg`, `nonveg`, `jain`, `eggetarian`, `preference`).
  - `eta.ts` — Haversine × `1.25` road factor + `25 km/h` + `8m` buffer + `prep_minutes`, city alias normalization (`bangalore` ↔ `bengaluru`), `cross_city` & `delivery_supported` flags without artificially capping distances.
  - `hours.ts` — `can_accept_orders = is_open AND is_within_hours` in `Asia/Kolkata`, supporting overnight windows (`18:00-02:00`).
  - `confirmation.ts` & `tokenCipher.ts` — 256-bit CSPRNG `cfm_...` token generation, SHA-256 hashing, timing-safe comparison, TTL, plus AES-256-GCM encryption at rest for `pending_confirmation_id`.
  - `lifecycle.ts` — forward-only child `OrderStatus` machine (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, cancellable in `PLACED`/`ACCEPTED`) + deterministic `computeOrderGroupStatus()` parent aggregation (`PARTIALLY_*`, `DELIVERED`, `CANCELLED`).
  - `guardrails/` — centralized `GuardrailPolicyEngine` (`POLICY_VERSION = '2026-12-21.v1'`) covering identity, data quality, diet, allergens, budget & `₹2,000` boundary, availability, confirmation, prompt-injection isolation/stripping (`security.ts`), cart integrity, order authorization, and redacted audit events.
  - `preferences.ts`, `language.ts`, `timeOfDay.ts`, `weather.ts` — explicit preference extraction + past-order habit mining (`summarizeOrderHistoryHabits`), English/Hinglish/Hindi detection, IST time-of-day hints, and optional cached `WeatherService` (disabled by default).
  - `services/commerceService.ts` — single authoritative business-logic entry point invoked identically by REST, MCP v2, and Genie.
- **`packages/database`**:
  - `pgRepository.ts` & `supabaseRepository.ts` — identical repository contract covering multi-active restaurant carts (`idx_carts_one_active_per_user_restaurant`), saved carts (`0007`), `order_groups`, `checkout_confirmations`, `checkout_budget_authorizations`, `cart_idempotency_keys`, and atomic `SECURITY DEFINER` (`SET search_path = ''`) RPCs.
  - `policyAuditSink.ts` — non-blocking, secret-redacted `PostgresPolicyAuditSink` & `SupabasePolicyAuditSink` targeting `public.policy_audit_events` + idempotent `upsertEvalRunPg`/`upsertEvalRunSupabase` targeting `public.eval_runs`.
- **`apps/server`**: Fastify v5 server mounting REST (`/api/*`), **stateless MCP v2 Streamable HTTP** (`/mcp` via `@modelcontextprotocol/server@2.6.0` + `@modelcontextprotocol/node@2.1.3`), Genie orchestrator (`@modelcontextprotocol/client@2.6.0`, `GeminiLlmAdapter` streaming with daily-quota cooldown + `GroqLlmAdapter` automatic failover via `FallbackLlmAdapter`), SSE order tracking + chat push with `LISTEN/NOTIFY`, durable `OrderSimulator`, and `/health`.
- **`apps/web`**: React 19 + Vite 6 + Tailwind v4 SPA with global `GenieProvider` + `PersistentGenieDrawer`, live streaming token updates, inline chat SSE order status updates, grouped multi-restaurant `CartPanel`, consolidated `CheckoutPage`, parent/child `OrdersPage`, persistent amber `preference`-mode banner + 1-click revert, and browser-native continuous `4.5s` voice STT/TTS.

## Data Model & Migrations Sequence (`supabase/apply_all.sql`)

| Migration | Purpose |
|---|---|
| `0001_init.sql` | Core tables (`profiles`, `restaurants`, `dishes`, `carts`, `cart_items`, `order_confirmations`, `orders`, `order_items`, `order_status_events`, `conversations`, `messages`, `tool_execution_events`, `eval_runs`) + RLS |
| `0002_rpc.sql` | Atomic `place_order_from_confirmation`, `advance_order_status`, `cancel_order_atomic` |
| `0003_security_hardening.sql` | Hardened `SET search_path=''`, `FOR UPDATE` row locks, `service_role`-only RPC grants |
| `0004_policy_audit.sql` | `public.policy_audit_events` (`service_role`-only RLS) |
| `0005_bonus_features.sql` | `public.user_preferences` + `profiles.personalization_enabled` |
| `0006_mixed_cart_and_provenance.sql` | `profiles.diet_enforcement_mode`, `data_source` provenance + `UNIQUE (data_source, source_id)`, nullable external lat/lng/rating |
| `0007_saved_carts_per_restaurant.sql` | `carts.status` expanded to `('active','saved','ordered','cleared')` |
| `0008_multi_restaurant_checkout.sql` | `idx_carts_one_active_per_user_restaurant`; `public.order_groups`, `orders.order_group_id`, `public.checkout_confirmations`, atomic `place_order_group_from_confirmation` & `cancel_order_group_atomic` |
| `0009_budget_authorization_and_db_clock.sql` | `public.checkout_budget_authorizations`, `AWAITING_BUDGET_AUTHORIZATION` state, PostgreSQL `clock_timestamp()` authority |
| `0010_hardening_policy_version_and_idempotency.sql` | `profiles.policy_version` trigger, `public.cart_idempotency_keys`, active-cart-set lock in atomic checkout |
| `0011_security_lockdown.sql` | Drops `confirmations_insert_own` & client cart/tool-event write policies (`SELECT`-only for `authenticated`), revokes column-level `SELECT (pending_confirmation_id)` on `conversations` |

## Confirmation & Multi-Restaurant State Machine

```mermaid
stateDiagram-v2
  [*] --> IDLE
  IDLE --> COLLECTING_ITEMS: search_restaurants / get_menu
  COLLECTING_ITEMS --> CART_READY: add_to_cart (1..N restaurants in same city)
  CART_READY --> CART_READY: mutate ANY cart (invalidates checkout_confirmations)
  CART_READY --> AWAITING_USER_CONFIRMATION: preview_order (aggregate validation)
  AWAITING_USER_CONFIRMATION --> AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT: user affirms & combined total > ₹2,000
  AWAITING_USER_CONFIRMATION --> ORDER_PLACED: user affirms & combined total <= ₹2,000
  AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT --> ORDER_PLACED: second explicit ack (same token)
  AWAITING_USER_CONFIRMATION --> PREVIEW_EXPIRED: TTL elapsed
  AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT --> PREVIEW_EXPIRED: TTL elapsed
  ORDER_PLACED --> [*]
```

## Database Entity Relationships (RLS Enabled Across All Tables)

```mermaid
erDiagram
  AUTH_USERS ||--|| PROFILES : has
  AUTH_USERS ||--o{ USER_PREFERENCES : saves
  AUTH_USERS ||--o{ CARTS : owns
  AUTH_USERS ||--o{ CART_IDEMPOTENCY_KEYS : deduplicates
  AUTH_USERS ||--o{ ORDER_GROUPS : checks_out
  AUTH_USERS ||--o{ ORDERS : receives
  AUTH_USERS ||--o{ CHECKOUT_CONFIRMATIONS : previews
  AUTH_USERS ||--o{ CHECKOUT_BUDGET_AUTHORIZATIONS : authorizes
  AUTH_USERS ||--o{ CONVERSATIONS : starts
  AUTH_USERS ||--o{ POLICY_AUDIT_EVENTS : audited_for
  RESTAURANTS ||--|{ DISHES : offers
  CARTS ||--o{ CART_ITEMS : contains
  DISHES ||--o{ CART_ITEMS : referenced_by
  ORDER_GROUPS ||--|{ ORDERS : groups_children
  ORDERS ||--|{ ORDER_ITEMS : snapshots
  ORDERS ||--|{ ORDER_STATUS_EVENTS : tracks
  CONVERSATIONS ||--|{ MESSAGES : stores
  CONVERSATIONS ||--o{ TOOL_EXECUTION_EVENTS : audits
```

## Key Architectural Trade-Offs

1. **Deterministic code + PostgreSQL locks over LLM-only confirmation:** Confirmation tokens (`cfm_...` SHA-256 hashed), AES-256-GCM state encryption, dietary/allergen checks, `> ₹2,000` second-ack gating, and `ORDER BY id FOR UPDATE` locks live in `GuardrailPolicyEngine` + SQL RPCs (`0010`/`0011`) rather than prompt instructions — preventing prompt injections (`R007`–`R118`), race conditions, or stale prices from causing unsafe orders. *Trade-off:* slightly more state plumbing between MCP and `GenieOrchestrator`.
2. **Stateless Streamable HTTP `/mcp` over stateful SSE sessions:** Each `POST /mcp` authenticates the Bearer JWT and spins up a lightweight per-request `McpServer` + `NodeStreamableHTTPServerTransport` (no sticky sessions or in-memory session map required on Render). *Trade-off:* `GET /mcp` returns `405`, and Genie opens a loopback MCP connection per turn instead of sharing a persistent pool.
3. **Model-context compaction without altering MCP contracts:** `compactToolPayloadForModel()` strips verbose boilerplate and caps list sizes strictly inside `GenieOrchestrator`'s LLM context (`17.9k → ~3.5–4.6k` tokens), leaving real MCP `structuredContent`, UI dish cards, and DB snapshots untouched. *Trade-off:* Genie inspects top 10–15 menu matches per call unless it passes a narrower `query` filter.
4. **Multi-provider failover (`Gemini → Groq`) & PG `LISTEN/NOTIFY` over external Redis/Kafka:** Keeps deployment zero-cost on Render Free + Supabase Session Pooler (`:5432`) with automatic failover across daily-quota / 404 model failures and multi-instance SSE delivery. *Trade-off:* free-tier provider rate caps (500 RPD Gemini / 8k TPM Groq) add backoff latency under burst traffic.
5. **Auto-confirmed server signup (`AUTH_AUTO_CONFIRM_EMAIL=true`) for challenge evaluation:** Avoids Supabase free-tier SMTP rate limits (~2–4 emails/hr) so evaluators can test signup immediately in incognito. *Trade-off:* consumer production should set `AUTH_AUTO_CONFIRM_EMAIL=false` with a dedicated SMTP provider.
6. **Incremental `add_to_cart` matching the exact 8-tool MCP contract:** Keeping strictly the 8 specified tools means edits like `"make it two"` compute delta quantities (`target - k`) via `add_to_cart` (and REST UI exposes `PATCH /api/cart/items/:id`).
