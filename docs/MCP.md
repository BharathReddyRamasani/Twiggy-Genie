# MCP Server Documentation

Twiggy Genie exposes a genuine remote **Model Context Protocol (MCP) v2** server over **stateless Streamable HTTP** at:

```text
POST http://<host>/mcp
```

Built with the official v2 packages:
- `@modelcontextprotocol/server` (`McpServer` with native Zod v4 schemas)
- `@modelcontextprotocol/node` (`NodeStreamableHTTPServerTransport` with `sessionIdGenerator: undefined`)
- `@modelcontextprotocol/client` (`Client` + `StreamableHTTPClientTransport` used by Genie)

## Authentication & Stateless Transport

- Every `POST /mcp` request must carry `Authorization: Bearer <token>`.
- Modern stateless requests do **not** require `mcp-session-id`, and no local in-memory session map is used (horizontally scalable).
- `GET` and `DELETE` on `/mcp` return `405 Method Not Allowed` (`Allow: POST`) because stateless Streamable HTTP does not require session stream endpoints.
- Browser `Origin` headers are validated against `ALLOWED_ORIGINS`.

## High-Value Confirmation (> ₹2,000)

Uses one single unified tool input on `place_order`:
- `confirmation_id` (required)
- `high_value_acknowledged` (optional for normal orders; must be `true` after a second explicit user acknowledgement when `total_paise > 200000`)

When missing or `false` on a > ₹2,000 order, `place_order` returns `HIGH_VALUE_ACK_REQUIRED` **without** creating an order and **without** consuming `confirmation_id`, so the exact same valid confirmation ID can be retried after explicit user acknowledgement.

## Exact 8 Registered Tools

| Tool Name | Key Inputs | Guardrails / Behaviour |
|---|---|---|
| `search_restaurants` | `city?`, `cuisine?`, `query?`, `max_price?`, `min_rating?`, `max_delivery_eta_minutes?`, `min_spice_level?`, `max_spice_level?`, `include_closed?`, `limit?`, `offset?` | Applies profile diet + allergen exclusions automatically. Computes Haversine ETA. Marks closed restaurants `accepts_orders: false`. |
| `get_menu` | `restaurant_id`, `query?`, `include_ineligible?`, `limit?`, `offset?` | Preserves dataset IDs (`R001`, `D0001`). Returns real prices, diet, Jain flag, allergens, prep time, safety evaluation. |
| `add_to_cart` | `dish_id`, `quantity`, `notes?`, `replace_cart?`, `explicit_budget_rupees?` | Blocks closed restaurants, unavailable dishes, diet/allergen violations, unknown allergen metadata, budget overflow, and cross-restaurant conflict without silent clear. |
| `view_cart` | `{}` | Returns owner's active cart, `cart_version`, server totals in paise/INR, ETA, safety summary, high-value flag. |
| `preview_order` | `explicit_budget_rupees?`, `delivery_address?` | Revalidates entire cart, generates 256-bit `cfm_...` token, stores only SHA-256 hash, sets 5-min TTL. Does NOT place order. |
| `place_order` | `confirmation_id`, `high_value_acknowledged?` | Executes atomic Postgres RPC `place_order_from_confirmation` (`FOR UPDATE` row lock). Checks hash, owner, expiry, single-use, unchanged `cart_version`, snapshot prices/items, open status, diet/allergens, high-value ack. |
| `track_order` | `order_id` | Verifies ownership, lazily advances due simulator transition, returns order + timestamped status history. |
| `cancel_order` | `order_id`, `reason?` | Verifies ownership, cancels only in `PLACED` or `ACCEPTED` states via atomic RPC. |

## Testing with MCP Inspector

1. Obtain a bearer token:
   ```bash
   curl -X POST http://localhost:3001/api/eval/token \
     -H "Content-Type: application/json" \
     -d '{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}'
   ```
2. Launch Inspector: `npx @modelcontextprotocol/inspector`
3. Select **Streamable HTTP**, set URL to `http://localhost:3001/mcp`, add header `Authorization: Bearer <token>`.
4. Connect, verify all 8 tools appear, call `get_menu` with `{ "restaurant_id": "R001" }`, and test `add_to_cart` with `{ "dish_id": "D0001", "quantity": 1 }`.
