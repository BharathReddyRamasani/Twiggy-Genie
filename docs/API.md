# REST API Reference

Base URL (local): `http://localhost:3001`  
All private endpoints require `Authorization: Bearer <token>`. Error responses return structured JSON with `{ error: { code, message, details?, request_id? } }`.

| Method | Path | Auth | Purpose |
|---|---|:---:|---|
| `GET` | `/health` | Public | Health check, auth/db mode, `llm_configured` |
| `POST` | `/api/eval/token` | Public | Creates isolated Supabase Auth user + profile, returns `{ "token": "SUPABASE_ACCESS_TOKEN" }`. Rate-limited via `EVAL_TOKEN_RATE_LIMIT_PER_MIN` (default `120`/min/client, HTTP `429`). |
| `GET` | `/api/profile` | Bearer | Returns authenticated user profile |
| `PUT` | `/api/profile` | Bearer | Updates city, address, diet, allergens, default budget |
| `GET` | `/api/restaurants` | Bearer | Search restaurants & eligible dishes (city, cuisine, query, max_price, min_rating, max_delivery_eta_minutes) |
| `GET` | `/api/restaurants/:id` | Bearer | Full restaurant detail + menu (including eligibility flags) |
| `GET` | `/api/restaurants/:id/menu` | Bearer | Menu filtered by profile safety (`include_ineligible` optional) |
| `GET` | `/api/cart` | Bearer | Active cart with live server-calculated totals & safety summary |
| `POST` | `/api/cart/items` | Bearer | Add dish (`dish_id`, `quantity`, `replace_cart?`) |
| `PATCH` | `/api/cart/items/:itemId` | Bearer | Update item quantity (`0` removes item) |
| `DELETE` | `/api/cart/items/:itemId` | Bearer | Remove item from cart |
| `DELETE` | `/api/cart` | Bearer | Clear active cart |
| `POST` | `/api/orders/preview` | Bearer | Create persisted confirmation preview & return raw `confirmation_id` once |
| `POST` | `/api/orders` | Bearer | Atomically place order using `confirmation_id` (and optional `high_value_acknowledged: true` for totals > ₹2,000; single unified path matching MCP `place_order`) |
| `GET` | `/api/orders` | Bearer | List user orders (with lazy simulator advancement) |
| `GET` | `/api/orders/:id` | Bearer | Track single order & status event history |
| `POST` | `/api/orders/:id/cancel` | Bearer | Cancel eligible order (`PLACED` or `ACCEPTED` only) |
| `GET` | `/api/agent/status` | Public | Whether server LLM provider key is configured |
| `GET` | `/api/agent/conversations` | Bearer | List user conversations |
| `POST` | `/api/agent/conversations` | Bearer | Create new conversation |
| `GET` | `/api/agent/conversations/:id` | Bearer | Load conversation messages & redacted tool events |
| `POST` | `/api/agent/chat` | Bearer | Send message to Genie (`Accept: text/event-stream` for SSE) |
| `POST/GET/DELETE` | `/mcp` | Bearer | Remote Streamable HTTP MCP server |

*Supabase Auth is the sole authentication authority; no `EVAL_TOKEN_SECRET` is required.*
