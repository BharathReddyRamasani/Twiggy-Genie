# Architecture — Twiggy Genie

## Module Boundaries

- **`packages/contracts`**: Zod validation schemas, exact challenge enums (`veg|nonveg|jain|eggetarian`, order lifecycle states, agent state machine), exact 8 MCP tool input schemas, and typed view models.
- **`packages/domain`**: Pure TypeScript business-logic engine with zero HTTP or SDK coupling:
  - `clock.ts` — injectable `Clock` (`SYSTEM_CLOCK` in production, `createFixedClock(...)` in tests).
  - `money.ts` — integer paise math, INR formatting, configurable delivery fee/tax defaulting to `0` (dataset specifies dish prices only).
  - `allergens.ts` — canonical normalizer + alias dictionary (`peanuts`/`groundnut` → `peanut`, etc.) and fail-closed handling for missing metadata.
  - `diet.ts` — deterministic matrix for `veg`, `jain`, `eggetarian`, `nonveg`.
  - `eta.ts` — Haversine distance + road factor (1.25×) + speed assumption (25 km/h) + handling buffer (8 min) + `prep_minutes`, flagging city-centroid fallbacks as `eta_is_approximate: true`.
  - `hours.ts` — always enforces `can_accept_orders = is_open AND is_within_hours` in `Asia/Kolkata`, supporting overnight spans (`18:00-02:00`).
  - `confirmation.ts` — 256-bit CSPRNG `cfm_...` token generation, SHA-256 hashing, timing-safe comparison, TTL.
  - `lifecycle.ts` — forward-only `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` state machine + cancellation eligibility (`PLACED` / `ACCEPTED` only).
  - `security.ts` — secret redaction, prompt-injection detection, untrusted catalogue quoting.
  - `guardrails/` — centralized `GuardrailPolicyEngine` (`POLICY_VERSION = '2026-12-21.v1'`) with 17 modules covering identity, data quality, diet, allergens, budget/₹2,000.01 boundary, availability, confirmation, prompt-injection isolation, cart integrity, order authorization, and redacted audit events (`0004_policy_audit.sql`).
  - `services/commerceService.ts` — single source of truth invoking `GuardrailPolicyEngine`, called identically by REST, MCP v2, and Genie.
- **`packages/database`**: `PgCommerceRepository` (direct `pg` Pool) and `SupabaseCommerceRepository` (`@supabase/supabase-js` + `createUserScopedSupabaseClient` helper enforcing `auth.uid()` RLS for user-scoped operations), both invoking the exact same hardened PostgreSQL atomic RPCs (`SET search_path = ''`).
- **`apps/server`**: Fastify HTTP server mounting REST routes (`/api/*`), **modern stateless MCP v2 Streamable HTTP server** (`/mcp` via `@modelcontextprotocol/server` + `@modelcontextprotocol/node` + Zod v4), Genie agent orchestrator (`/api/agent/*` via `@modelcontextprotocol/client` + configurable `@google/genai` defaulting to `GEMINI_MODEL=gemini-3.8-flash`), durable order simulator, and `/health`.
- **`apps/web`**: React 19 + Vite + Tailwind v4 SPA styled directly from the Google Stitch export tokens (`twiggy_genie_design_system.md`).

## Confirmation State Machine (Server-Side)

```mermaid
stateDiagram-v2
  [*] --> IDLE
  IDLE --> COLLECTING_ITEMS: search_restaurants / get_menu
  COLLECTING_ITEMS --> CART_READY: add_to_cart
  CART_READY --> CART_READY: cart mutation (invalidates preview)
  CART_READY --> AWAITING_USER_CONFIRMATION: preview_order
  AWAITING_USER_CONFIRMATION --> AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT: user affirms & total > ₹2,000
  AWAITING_USER_CONFIRMATION --> ORDER_PLACED: user affirms & total <= ₹2,000
  AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT --> ORDER_PLACED: second explicit ack
  AWAITING_USER_CONFIRMATION --> PREVIEW_EXPIRED: TTL elapsed
  AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT --> PREVIEW_EXPIRED: TTL elapsed
  AWAITING_USER_CONFIRMATION --> CART_READY: cart modified
  ORDER_PLACED --> [*]
```

## Database Entity Relationships

```mermaid
erDiagram
  AUTH_USERS ||--|| PROFILES : has
  AUTH_USERS ||--o{ CARTS : owns
  AUTH_USERS ||--o{ ORDERS : places
  AUTH_USERS ||--o{ CONVERSATIONS : starts
  RESTAURANTS ||--|{ DISHES : offers
  CARTS ||--o{ CART_ITEMS : contains
  DISHES ||--o{ CART_ITEMS : referenced_by
  CARTS ||--o{ ORDER_CONFIRMATIONS : previewed_by
  ORDERS ||--|{ ORDER_ITEMS : snapshots
  ORDERS ||--|{ ORDER_STATUS_EVENTS : tracks
  CONVERSATIONS ||--o{ MESSAGES : stores
  CONVERSATIONS ||--o{ TOOL_EXECUTION_EVENTS : audits
```

## Order Simulator Durability

Every placed order persists `next_transition_at` in PostgreSQL. Transitions execute through `advance_order_status()` using `SELECT ... FOR UPDATE`, invoked both by the background interval worker (`OrderSimulator`) and lazily on every `track_order` / `listOrders` read. Server restarts never lose order progression state.
