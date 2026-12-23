# Twiggy Genie — Persistent Global AI Assistant & Cross-Page Conversation Continuity

## 1. Previous Architectural Problem & Root Cause

Previously, all Genie chat state (`conversationId`, `turns`, `agentState`, `liveTraces`, `busy`, and the active SSE `fetch()` lifecycle) lived inside the route-level component [`GenieWorkspacePage.tsx`](file:///d:/openai/twiggy-genie/apps/web/src/pages/GenieWorkspacePage.tsx).

Whenever an authenticated user navigated from `/` to `/discover`, `/restaurants/:id`, `/cart`, `/checkout`, `/orders`, `/orders/:id`, or `/profile`:
1. React unmounted `GenieWorkspacePage`, destroying all in-memory messages, traces, and active conversation ID.
2. In-flight SSE streams could update an unmounted component and lose results on return.
3. No assistant UI existed on non-`/` routes, forcing users to return to `/` and effectively start over.
4. `GenieWorkspacePage` did not hydrate the user's latest persisted conversation from the database on load or refresh.
5. `GET /api/agent/conversations` returned raw conversation rows without stripping `pending_confirmation_id`.

---

## 2. New Component Architecture

```text
AuthProvider (token, profile, cart, preview)
  └── GenieProvider (GLOBAL — never unmounts on route change)
        └── BrowserRouter
              └── Routes
                    ├── /                 -> GenieWorkspacePage (reads useGenie())
                    ├── /discover         -> Shell + PersistentGenieDrawer (same useGenie())
                    ├── /restaurants/:id  -> Shell + PersistentGenieDrawer (same useGenie())
                    ├── /cart, /checkout  -> Shell + PersistentGenieDrawer (same useGenie())
                    ├── /orders, /:id     -> Shell + PersistentGenieDrawer (same useGenie())
                    └── /profile          -> Shell + PersistentGenieDrawer (same useGenie())
```

### Key Modules Added / Updated
- **[`apps/web/src/context/GenieContext.tsx`](file:///d:/openai/twiggy-genie/apps/web/src/context/GenieContext.tsx)** *(new)* — Global React context owning `conversations`, `conversationId`, `agentState`, `turns`, `liveTraces`, `busy`, `loadingHistory`, `hasUnreadReply`, `drawerOpen`, and `drawerExpanded`, plus `sendMessage`, `selectConversation`, `startNewConversation`, and `refreshConversations`.
- **[`apps/web/src/components/PersistentGenieDrawer.tsx`](file:///d:/openai/twiggy-genie/apps/web/src/components/PersistentGenieDrawer.tsx)** *(new)* — Floating launcher pill + docked expandable desktop side drawer (`w-[410px]` / `w-[560px]`) and mobile bottom sheet (`h-[82vh]`) shown on all authenticated routes except `/`. Includes history switcher, new conversation, expand/collapse, open full view, and minimize controls.
- **[`apps/web/src/components/MessageFormatting.tsx`](file:///d:/openai/twiggy-genie/apps/web/src/components/MessageFormatting.tsx)** *(new)* — Shared pure-React safe inline formatter (`**bold**`, `` `code` ``, `*italic*`) used by both the full workspace and the persistent drawer.
- **[`apps/web/src/pages/GenieWorkspacePage.tsx`](file:///d:/openai/twiggy-genie/apps/web/src/pages/GenieWorkspacePage.tsx)** — Refactored to consume `useGenie()` (removed 149 lines of fragile route-local chat state while preserving continuous `4.5 s` voice input, TTS, starter prompts, dish cards, and preview banner).
- **[`apps/web/src/components/Shell.tsx`](file:///d:/openai/twiggy-genie/apps/web/src/components/Shell.tsx)** — Wired left sidebar **New conversation** button to `startNewConversation()`, added **Recent chats** quick switcher, and mounted `<PersistentGenieDrawer />`.
- **[`apps/web/src/App.tsx`](file:///d:/openai/twiggy-genie/apps/web/src/App.tsx)** — Mounted `<GenieProvider>` above `<BrowserRouter>` and `<Routes>`.

---

## 3. Conversation Persistence & Context Design

Reuses the existing PostgreSQL tables (`conversations`, `messages`, `tool_execution_events`) with RLS already active from `0001_init.sql`:
- On login or page refresh, `GenieProvider` fetches `GET /api/agent/conversations` and automatically hydrates the user's most recent persisted conversation via `GET /api/agent/conversations/:id`.
- Assistant replies now persist `tool_traces`, reply-aligned `cards`, and sanitized `preview` (`confirmation_id: '[STORED_SERVER_SIDE]'`) in `messages.metadata` ([`orchestrator.ts`](file:///d:/openai/twiggy-genie/apps/server/src/agent/orchestrator.ts)), so refreshing the browser restores both prose and UI activity/cards cleanly.
- Client-side deduplication (`dedupeTurns` by message `id`) prevents duplicate messages when hydrating or restoring history.
- Added optional advisory **`page_context`** (`{ path, restaurant_id?, order_id? }`) to `AgentChatRequestSchema` ([`packages/contracts/src/index.ts`](file:///d:/openai/twiggy-genie/packages/contracts/src/index.ts)) so Genie knows which restaurant or order the user is viewing without treating page navigation as an order-mutation instruction.
- Orchestrator continues using bounded history (`listMessages(..., 30)`) plus authoritative live cart and pending-preview context from the database.

---

## 4. Streaming Lifecycle & Cart Synchronization

- SSE streaming (`POST /api/agent/chat`) runs inside `GenieProvider`, **outside** route components.
- Navigating away mid-stream never calls `abort()`. The stream continues to completion, updates live tool traces and final reply, calls `refreshCart()` and `refreshConversations()`, and raises an unread **`New`** badge on the floating `Continue Genie chat` launcher if the drawer is minimized.
- `AbortController.abort()` runs **only** on logout or authenticated user switch.
- Authoritative cart state continues to come from the backend (`AuthContext.refreshCart()` and backend `CommerceService` / MCP tools). UI cart mutations and Genie MCP mutations share the exact same PostgreSQL rows.

---

## 5. Security Considerations

- **Raw confirmation token stripping:** Both `GET /api/agent/conversations` and `POST /api/agent/conversations` (in addition to `GET /api/agent/conversations/:id`) now strip `pending_confirmation_id` before sending responses to the browser ([`routes/agent.ts`](file:///d:/openai/twiggy-genie/apps/server/src/routes/agent.ts)).
- **Cross-user isolation:** All conversation lookups require `auth.userId` ownership AND PostgreSQL RLS. Cross-user access returns HTTP `404`.
- **Logout / user switch isolation:** `GenieProvider` aborts active streams and wipes all in-memory conversation state whenever `token` clears or `profile.id` changes.
- **No duplicate MCP / order execution:** Navigation never retries or re-submits an in-flight turn; confirmation single-use and `FOR UPDATE` RPC locking remain unchanged.
- **Exact 8 MCP tools unchanged:** All ordering operations continue through `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`.

---

## 6. Executed Tests & Actual Results

| Check | Status | Actual Result |
|---|---|---|
| TypeScript build (`@twiggy/contracts`, `@twiggy/server`) | **PASS** | `0` errors |
| TypeScript typecheck (`@twiggy/web` `tsc --noEmit`) | **PASS** | `0` errors |
| Frontend production build (`vite v6.4.6` in `node:22-alpine`) | **PASS** | Served `HTTP 200` on `http://localhost:5173` |
| Turn 1 creates persisted conversation with live Gemini & `page_context` | **PASS** | `7b7f6783-c834-4b5a-89ba-d811e2b1f895`, `tools=1` |
| Turn 2 continues exact `conversation_id` across route context (`/restaurants/R004`) | **PASS** | Same ID preserved |
| `GET /api/agent/conversations` restores list & strips `pending_confirmation_id` | **PASS** | `count=1`, `leaked=false` |
| `GET /api/agent/conversations/:id` restores exact messages + trace metadata | **PASS** | `msgs=4`, `assistantWithTraces=2`, `leaked=false` |
| Cross-user conversation isolation (User B → User A) | **PASS** | `HTTP 404` |
| Explicit `POST /api/agent/conversations` creates new thread while preserving history | **PASS** | `totalThreads=2` |
| Interactive visual Playwright / Chrome E2E across mobile & desktop viewports | **NOT RUN** | Chrome remote debugging (`DevToolsActivePort`) not enabled on host |
| Logout/login UI flow & mid-stream route click-through in browser | **NOT RUN** | Verify manually at `http://localhost:5173` (state clearing verified in code) |
