# Architecture — Twiggy Genie

## Module Boundaries

- **`packages/contracts`**: Zod v4 schemas, exact challenge enums (`veg|nonveg|jain|eggetarian`, `strict|preference`, `data_source`, `OrderStatus`, `OrderGroupStatus`, agent state machine), exact **8 MCP tool input schemas**, and backward-compatible view models (`CartGroupView`, `CartView`, `OrderPreviewGroup`, `OrderPreviewResult`, `OrderView`, `OrderGroupView`).
- **`packages/domain`**: Pure TypeScript authoritative commerce layer (zero HTTP/SDK coupling):
  - `clock.ts` — injectable `Clock` (`SYSTEM_CLOCK` in production, `createFixedClock(...)` in tests).
  - `money.ts` — integer paise math, INR formatting, configurable delivery fee/tax defaulting to `0`.
  - `allergens.ts` — canonical normalizer + alias dictionary (`peanuts`/`groundnut` → `peanut`, etc.) and fail-closed null metadata handling.
  - `diet.ts` & `guardrails/dietaryGuard.ts` — upfront `normalizeVegType()` allow-set rejecting missing/null/empty/unknown `veg_type` across **all** modes (`veg`, `nonveg`, `jain`, `eggetarian`, `preference`).
  - `eta.ts` — Haversine × `1.25` road factor + `25 km/h` + `8m` buffer + `prep_minutes`, city alias normalization (`bangalore` ↔ `bengaluru`), `cross_city` & `delivery_supported` flags without artificially capping distances.
  - `hours.ts` — `can_accept_orders = is_open AND is_within_hours` in `Asia/Kolkata`, supporting overnight windows (`18:00-02:00`).
  - `confirmation.ts` — 256-bit CSPRNG `cfm_...` token generation, SHA-256 hashing, timing-safe comparison, TTL.
  - `lifecycle.ts` — forward-only child `OrderStatus` machine (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, cancellable in `PLACED`/`ACCEPTED`) + deterministic `computeOrderGroupStatus()` parent aggregation (`PARTIALLY_*`, `DELIVERED`, `CANCELLED`).
  - `guardrails/` — centralized `GuardrailPolicyEngine` (`POLICY_VERSION = '2026-12-21.v1'`) covering identity, data quality, diet, allergens, budget & `₹2,000` boundary, availability, confirmation, prompt-injection isolation, cart integrity, order authorization, and redacted audit events.
  - `services/commerceService.ts` — single authoritative business-logic entry point invoked identically by REST, MCP v2, and Genie.
  - `services/substitutionService.ts` — deterministic, explainable safe-candidate ranking filtered through `GuardrailPolicyEngine` with stable tie-breaking.
  - `weather.ts` — `WeatherProvider` abstraction, Zod response validation, TTL cache, timeout abort, safe `DisabledWeatherProvider` default.
- **`packages/database`**:
  - `pgRepository.ts` & `supabaseRepository.ts` — identical contract covering multi-active restaurant carts (`idx_carts_one_active_per_user_restaurant`), saved carts (`0007`), `order_groups`, `checkout_confirmations`, and atomic `SECURITY DEFINER` (`SET search_path = ''`) RPCs.
  - `policyAuditSink.ts` — non-blocking, secret-redacted `PostgresPolicyAuditSink` & `SupabasePolicyAuditSink` targeting `public.policy_audit_events` + idempotent `upsertEvalRunPg`/`upsertEvalRunSupabase` targeting `public.eval_runs`.
- **`apps/server`**: Fastify v5 server mounting REST (`/api/*`), **stateless MCP v2 Streamable HTTP** (`/mcp` via `@modelcontextprotocol/server@2.6.0` + `@modelcontextprotocol/node@2.1.3`), Genie orchestrator (`@modelcontextprotocol/client@2.6.0` + `@google/genai`, default `GEMINI_MODEL=gemini-3.5-flash-lite`), SSE order tracking with CORS headers, durable `OrderSimulator`, and `/health`.
- **`apps/web`**: React 19 + Vite 6 + Tailwind v4 SPA with global `GenieProvider` + `PersistentGenieDrawer`, grouped multi-restaurant `CartPanel`, consolidated `CheckoutPage`, parent/child `OrdersPage`, persistent amber `preference`-mode banner + 1-click revert, and browser-native continuous `4.5s` voice STT/TTS.

## Migrations Sequence (`supabase/apply_all.sql`)

| Migration | Purpose |
|---|---|
| `0001_init.sql` | Core tables (`profiles`, `restaurants`, `dishes`, `carts`, `cart_items`, `order_confirmations`, `orders`, `order_items`, `order_status_events`, `conversations`, `messages`, `tool_execution_events`, `eval_runs`) + RLS |
| `0002_rpc.sql` | Atomic `place_order_from_confirmation`, `advance_order_status`, `cancel_order_atomic` |
| `0003_security_hardening.sql` | Hardened `SET search_path=''`, `FOR UPDATE` row locks, `service_role`-only grants |
| `0004_policy_audit.sql` | `public.policy_audit_events` (`service_role`-only RLS) |
| `0005_bonus_features.sql` | `public.user_preferences` + `profiles.personalization_enabled` |
| `0006_mixed_cart_and_provenance.sql` | `profiles.diet_enforcement_mode`, `data_source` provenance + `UNIQUE (data_source, source_id)`, nullable external lat/lng/rating |
| `0007_saved_carts_per_restaurant.sql` | `carts.status` expanded to `('active','saved','ordered','cleared')` |
| `0008_multi_restaurant_checkout.sql` | Replaces single-active index with `idx_carts_one_active_per_user_restaurant`; adds `public.order_groups`, `orders.order_group_id`, `public.checkout_confirmations`, atomic `place_order_group_from_confirmation` & `cancel_order_group_atomic` |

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

## Database Entity Relationships (17 / 17 Tables RLS Enabled)

```mermaid
erDiagram
  AUTH_USERS ||--|| PROFILES : has
  AUTH_USERS ||--o{ USER_PREFERENCES : saves
  AUTH_USERS ||--o{ CARTS : owns
  AUTH_USERS ||--o{ ORDER_GROUPS : checks_out
  AUTH_USERS ||--o{ ORDERS : receives
  AUTH_USERS ||--o{ CHECKOUT_CONFIRMATIONS : previews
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

## Transactional & Scaling Notes
- **Atomic checkout:** `place_order_group_from_confirmation` locks `checkout_confirmations` `FOR UPDATE`, locks all participating `carts` in deterministic `ORDER BY id` order (deadlock-free), revalidates every restaurant & dish, and commits 1 parent `order_groups` row + N child `orders` rows in one PostgreSQL transaction. Any failure rolls back the entire checkout cleanly.
- **Partial cancellation:** `cancel_order_group_atomic` locks the parent and all child orders; if only a subset is cancellable, it returns `PARTIAL_CANCELLATION_CONFIRMATION_REQUIRED` without silently cancelling any child.
- **Order Simulator & Multi-Instance SSE:** Durable DB-persisted `next_transition_at` guarantees server restarts never lose progress. `OrderEventBus` bridges instances using **PostgreSQL `LISTEN/NOTIFY`** (`twiggy_order_events`, deduplicated by `eventId`) with automatic fallback to in-process `EventEmitter` — no Redis/Kafka required.
- **Long Conversation Scaling:** `GenieOrchestrator` keeps the latest `30` messages verbatim and compresses older dialogue turns (up to `80` loaded) into a deterministic `EARLIER CONVERSATION SUMMARY` citing dish/restaurant/amount references while always treating live basket/profile state as authoritative.
