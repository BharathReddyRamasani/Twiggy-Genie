# Twiggy Genie — Evaluator Walkthrough Cheat Sheet

Use this quick reference during the live Round 2 walkthrough. Every claim maps directly to verified files in this repository.

---

## Q1. Why does the confirmation ID live in code (not the LLM)?
- **Where:** `packages/domain/src/confirmation.ts`, `packages/domain/src/services/commerceService.ts`, and `supabase/migrations/0008_multi_restaurant_checkout.sql`.
- **How:**
  1. `preview_order` generates a 256-bit CSPRNG token (`cfm_...`), stores only its **SHA-256 `token_hash`** in `public.checkout_confirmations`, and binds it to `user_id`, all participating `cart_ids` & `cart_version`s, dish IDs, quantities, live prices, delivery address, expiry (`expires_at`), and one-time `consumed_at`.
  2. When placing an order, `public.place_order_group_from_confirmation` acquires `FOR UPDATE` row locks on the confirmation row and **all** participating carts in deterministic `ORDER BY id` order (deadlock-free), revalidating live prices, `is_open`, `Asia/Kolkata` hours, city match, fail-closed dietary rules, and strict allergens before committing the parent `order_groups` row and every child `orders` row together.
  3. **Why not trust the LLM?** Prompts and restaurant descriptions are untrusted text (8 dataset restaurants carry real prompt injections like `R007` and `R041`). Code-level confirmation guarantees the LLM can never invent an approval, replay a used confirmation, place against stale prices, or skip the combined `>₹2,000` second acknowledgement (`HIGH_VALUE_ACK_REQUIRED` fails **without** consuming the token).

## Q2. How does your agent decide to ask versus act?
- **Deterministic state machine (`apps/server/src/agent/orchestrator.ts`):**
  - States: `IDLE → COLLECTING_ITEMS → CART_READY → PREVIEW_CREATED → AWAITING_USER_CONFIRMATION → AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT → ORDER_PLACED` (plus `PREVIEW_EXPIRED` / `ACTION_FAILED`).
  - Explicit affirmation vs negation checks run in server code *before* `place_order` is allowed. If a preview's TTL elapsed, code transitions to `PREVIEW_EXPIRED` and forces a fresh preview.
- **Policy & prompt rules (`apps/server/src/agent/prompts.ts`):**
  - **Act automatically:** Apply authenticated profile constraints (`city`, `diet`, `allergens`, `budget`), search real MCP tools, add dishes from one or multiple restaurants into the basket, and report DB-backed totals/ETAs.
  - **Ask concisely:** Ambiguous requests (`"something nice"`, `"make it two"` on empty basket, similarly named dishes across restaurants), zero-match searches with `availability_hint` (stops guessing unrelated dishes), before placing ANY order (shows full preview first), and a **second separate question** whenever combined checkout total exceeds `₹2,000`.

## Q3. Tell us about one eval failure and what you changed.
- **Failure observed live:** Asking Genie for `"biryani"` as a **Bengaluru vegetarian** user originally caused **5 tool calls over 45.2s**, fell back to searching generic `"rice"`, and surfaced irrelevant dishes (`Lemon Rice` / `Jeera Rice`) because **Bengaluru has `0` biryani dishes in the dataset** while `R031 "Biryani Express 31"` is actually a `Desserts` restaurant.
- **Root cause:** Zero-match search gave the model no structured explanation of *why* `0` results matched, tempting it to keep guessing broader words.
- **Fix implemented:**
  - Added DB-grounded **`availability_hint`** (`not_in_city` / `filtered_out_in_city`, cross-city exact counts, and `name_only_restaurants` flagging `R031`).
  - Added token-AND matching (`"chicken butter"` → `"Butter Chicken"`) and `scoreQueryMatch` ranking.
  - Added a strict zero-result stop rule in `prompts.ts` + reply-aligned, name-deduplicated dish cards in `orchestrator.ts`.
- **Measured result:** Re-running `"biryani"` in Bengaluru dropped from **5 calls / 45.2s with irrelevant cards → 1 call / 17.9s with 0 wrong cards**.
- **Bonus second real eval fix (evaluator harness):** Our upgraded `evaluator.ts` initially threw `TypeError` on real `/api/agent/chat` responses because `cards` wraps `DishSummary` inside `RecommendedDishCard { restaurant_name, dish, accepts_orders }`. Unwrapping `c.dish` and fetching live `/api/cart` directly ensured assertions grade **actual backend state** rather than friendly prose.

---

## 5-Minute Live Demo Flow
1. Show `GET /health` and **exact 8 MCP tools** (`tools/list` in MCP Inspector or `tests/integration/hidden-mcp-traps.test.ts` — `15/15` traps green).
2. Add a veg dish + a non-veg dish (or show strict allergen block on `peanut`) and add dishes from **2–3 restaurants** into **one combined basket** (independent ETAs + subtotals + combined total).
3. Trigger `preview_order` with combined total `>₹2,000` (each kitchen `<₹2,000`) → show `HIGH_VALUE_ACK_REQUIRED` non-consuming second confirmation → place → view **1 parent `order_groups` card + 3 independent child `orders`** advancing live via SSE!
4. Show `policy_audit_events` (`421` real sanitized allow/deny rows) + `eval_runs` (persisted real **`40/40`** summary, `0` violations, `$0.020931` est. cost) + `verify-multiturn-hv.ts` (live 3-turn `₹4,090` high-value ack test).
5. Show persistent global Genie drawer continuing a conversation smoothly while navigating across Discover → Restaurant Menu → Cart → Orders.
