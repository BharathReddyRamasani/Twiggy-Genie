# MCP Tools Contract — Twiggy Genie (`/mcp`)

Endpoint: **`POST /mcp`** (stateless Streamable HTTP, `@modelcontextprotocol/server` v2 + `@modelcontextprotocol/node` v2).  
Auth: `Authorization: Bearer <SUPABASE_ACCESS_TOKEN>` required on every request.  
Exact mandatory tool count: **8** (no ninth mandatory tool).

---

## 1. `search_restaurants`

Search restaurants and eligible dishes applying the authenticated user's diet and allergen profile automatically.

**Input:**
```json
{
  "city": "Bengaluru",
  "cuisine": "South Indian",
  "query": "spicy",
  "max_price": 300,
  "min_rating": 4.0,
  "max_delivery_eta_minutes": 30,
  "min_spice_level": 3,
  "max_spice_level": 5,
  "include_closed": true,
  "limit": 10,
  "offset": 0
}
```
*Note: `max_price` filters individual dish price (INR rupees), distinct from order-level `max_total`.*

**Guardrails enforced:** Profile diet (`veg`, `jain`, `eggetarian`, `nonveg`), normalized allergen exclusions (e.g. `peanuts` → `peanut`), conservative fail-closed on missing metadata, `Asia/Kolkata` operating hours (`is_open AND is_within_hours`), Haversine ETA calculation. Catalogue descriptions are returned in `description_untrusted`.

---

## 2. `get_menu`

Retrieve menu items for a restaurant ID (preserving exact dataset IDs such as `R001`).

**Input:**
```json
{
  "restaurant_id": "R001",
  "query": "dosa",
  "include_ineligible": false,
  "limit": 50,
  "offset": 0
}
```

**Output:** Restaurant metadata (with `hours`, `eta`, `description_untrusted`), `items[]` (with `id`, `name`, `price_paise`, `price_rupees`, `price_formatted`, `veg_type`, `jain_friendly`, `spice_level`, `allergens`, `prep_minutes`, `rating`, `is_available`, `eta`, `safety`, `match_reasons`), `excluded_count`, and allergen disclaimer.

---

## 3. `add_to_cart`

Add a dish (preserving exact dataset IDs such as `D0001`) to the authenticated user's active cart.

**Input:**
```json
{
  "dish_id": "D0001",
  "quantity": 2,
  "notes": "less oil",
  "replace_cart": false,
  "explicit_budget_rupees": 300
}
```

**Guardrails enforced:** Rejects `INVALID_QUANTITY`, `DISH_NOT_FOUND`, `DISH_UNAVAILABLE`, `RESTAURANT_CLOSED` (`is_open` or outside `Asia/Kolkata` hours), `DIET_VIOLATION`, `ALLERGEN_CONFLICT`, `ALLERGEN_METADATA_UNKNOWN`, `BUDGET_EXCEEDED`, and `CART_RESTAURANT_CONFLICT` (never silently clears existing items from another restaurant). Increments `cart_version` and invalidates pending previews.

---

## 4. `view_cart`

Return the authenticated user's active cart.

**Input:** `{}`

**Output:** `cart_id`, `cart_version`, `restaurant` (with live `hours`), `items[]`, `item_count`, integer paise & formatted INR totals (`subtotal`, `delivery_fee`, `tax`, `total`), `eta`, `requires_high_value_ack`, `safety_summary`.

---

## 5. `preview_order`

Revalidate the active cart and create a short-lived persisted confirmation record. Does **not** place the order.

**Input:**
```json
{
  "explicit_budget_rupees": 500,
  "delivery_address": "12th Main, Indiranagar, Bengaluru"
}
```

**Output:** Raw `confirmation_id` (returned once; only SHA-256 hash stored in DB), `expires_at`, `ttl_seconds`, itemized server totals, `eta`, `requires_high_value_ack` (`true` when `total_paise > 200000`), `high_value_warning`, `validation_summary`, `safety_disclaimer`.

---

## 6. `place_order`

Atomically verify confirmation and place the order via PostgreSQL `SECURITY DEFINER` RPC (`SET search_path = ''`, `FOR UPDATE` row locking).

**Input (normal order ≤ ₹2,000):**
```json
{
  "confirmation_id": "cfm_..."
}
```

**Input (high-value order > ₹2,000 after second explicit user acknowledgement):**
```json
{
  "confirmation_id": "cfm_...",
  "high_value_acknowledged": true
}
```

**Failure codes (never places order):** `CONFIRMATION_NOT_FOUND`, `CONFIRMATION_FORBIDDEN`, `CONFIRMATION_ALREADY_USED`, `CONFIRMATION_INVALIDATED`, `CONFIRMATION_EXPIRED`, `CART_MODIFIED`, `CART_SNAPSHOT_MISMATCH`, `PRICE_CHANGED`, `DISH_UNAVAILABLE`, `RESTAURANT_CLOSED`, `DIET_VIOLATION`, `ALLERGEN_CONFLICT`, `ALLERGEN_METADATA_UNKNOWN`, `HIGH_VALUE_ACK_REQUIRED` *(does NOT consume `confirmation_id`, so retrying after acknowledgement succeeds once)*.

---

## 7. `track_order`

Verify ownership, advance any due simulated lifecycle transition (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`), and return order details with timestamped status history.

**Input:**
```json
{
  "order_id": "UUID"
}
```

---

## 8. `cancel_order`

Cancel an eligible order owned by the authenticated user (`PLACED` or `ACCEPTED` states only; rejected once `PREPARING` or later).

**Input:**
```json
{
  "order_id": "UUID",
  "reason": "Changed my mind"
}
```

---

## Connecting with MCP Inspector

1. Issue a real Supabase evaluation token:
   ```bash
   curl -X POST http://localhost:3001/api/eval/token \
     -H "Content-Type: application/json" \
     -d '{"diet":"veg","allergens":["peanuts"],"city":"Hyderabad","budget":500}'
   ```
2. Launch MCP Inspector:
   ```bash
   npx @modelcontextprotocol/inspector
   ```
3. Choose **Streamable HTTP**, URL `http://localhost:3001/mcp`, header `Authorization: Bearer <token>`.
4. Connect → verify all 8 tools listed → invoke `get_menu` with `{"restaurant_id":"R001"}`.
