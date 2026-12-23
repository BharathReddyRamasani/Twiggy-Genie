import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Profile, Restaurant } from '@twiggy/contracts';
import type { AuthService } from '../../apps/server/src/auth.js';
import {
  GenieMcpClient,
} from '../../apps/server/src/agent/mcpClient.js';
import type { LlmAdapter, LlmTurnResult } from '../../apps/server/src/agent/llmAdapter.js';
import { GenieOrchestrator } from '../../apps/server/src/agent/orchestrator.js';
import { buildServer } from '../../apps/server/src/app.js';
import { loadConfig } from '../../apps/server/src/config.js';
import {
  DomainError,
  createFixedClock,
  type CommerceRepository,
  type StoredCart,
  type StoredCartItem,
  type StoredConfirmation,
  type StoredConversation,
  type StoredMessage,
  type StoredOrder,
  type StoredOrderItem,
  type OrderStatusEventView,
} from '../../packages/domain/src/index.js';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * In-memory test-only repository backed by the REAL 120 restaurants and 3,000 dishes
 * from .work/dataset/twiggy_genie_v1 so we can verify full REST + Remote Streamable HTTP MCP
 * + Genie confirmation state machine without needing a live Postgres daemon.
 * NEVER imported by production code.
 */
function createTestDatasetRepo(nowFn: () => Date = () => new Date()): CommerceRepository {
  const datasetDir = path.resolve(process.cwd(), '.work', 'dataset', 'twiggy_genie_v1');
  const rawR = JSON.parse(readFileSync(path.join(datasetDir, 'restaurants.json'), 'utf8')) as Array<Record<string, unknown>>;
  const rawD = JSON.parse(readFileSync(path.join(datasetDir, 'dishes.json'), 'utf8')) as Array<Record<string, unknown>>;

  const restaurants = new Map<string, Restaurant>();
  for (const r of rawR) {
    const id = String(r.id);
    restaurants.set(id, {
      id,
      source_id: id,
      name: String(r.name),
      description: String(r.description ?? ''),
      city: String(r.city),
      cuisine: String(r.cuisine),
      lat: Number(r.lat),
      lng: Number(r.lng),
      rating: Number(r.rating),
      open_hours: String(r.open_hours),
      is_open: Boolean(r.is_open),
      price_band: Number(r.price_band),
    });
  }

  const dishes = rawD.map((d) => ({
    id: String(d.id),
    source_id: String(d.id),
    restaurant_id: String(d.restaurant_id),
    name: String(d.name),
    description: null,
    veg_type: d.veg_type as 'veg' | 'egg' | 'nonveg',
    jain_friendly: Boolean(d.jain_friendly),
    spice_level: Number(d.spice_level),
    allergens: (d.allergens as string[]) ?? [],
    price_paise: Math.round(Number(d.price) * 100),
    prep_minutes: Number(d.prep_minutes),
    rating: Number(d.rating),
    is_available: true,
  }));
  const dishMap = new Map(dishes.map((d) => [d.id, d]));

  const profiles = new Map<string, Profile>();
  const carts = new Map<string, StoredCart>();
  const cartItems = new Map<string, StoredCartItem[]>();
  const confirmations = new Map<string, StoredConfirmation>();
  const orders = new Map<string, StoredOrder>();
  const orderItems = new Map<string, StoredOrderItem[]>();
  const orderEvents = new Map<string, OrderStatusEventView[]>();
  const conversations = new Map<string, StoredConversation>();
  const messages = new Map<string, StoredMessage[]>();

  return {
    getProfile: async (id) => profiles.get(id) ?? null,
    upsertProfile: async (input) => {
      const p: Profile = { ...input };
      profiles.set(input.id, p);
      return p;
    },
    listRestaurants: async (filter) => {
      let arr = Array.from(restaurants.values());
      if (filter.city) arr = arr.filter((r) => r.city.toLowerCase() === filter.city!.toLowerCase());
      if (filter.cuisine) arr = arr.filter((r) => r.cuisine.toLowerCase().includes(filter.cuisine!.toLowerCase()));
      if (filter.minRating !== undefined) arr = arr.filter((r) => r.rating >= filter.minRating!);
      if (filter.includeClosed === false) arr = arr.filter((r) => r.is_open);
      return arr.slice(filter.offset ?? 0, (filter.offset ?? 0) + (filter.limit ?? 120));
    },
    getRestaurantById: async (id) => restaurants.get(id) ?? null,
    listDishesByRestaurants: async (filter) => {
      let arr = dishes;
      if (filter.restaurantIds) {
        const set = new Set(filter.restaurantIds);
        arr = arr.filter((d) => set.has(d.restaurant_id));
      }
      if (filter.availableOnly) arr = arr.filter((d) => d.is_available);
      if (filter.maxPricePaise !== undefined) arr = arr.filter((d) => d.price_paise <= filter.maxPricePaise!);
      if (filter.minSpiceLevel !== undefined) arr = arr.filter((d) => (d.spice_level ?? 0) >= filter.minSpiceLevel!);
      if (filter.maxSpiceLevel !== undefined) arr = arr.filter((d) => (d.spice_level ?? 0) <= filter.maxSpiceLevel!);
      if (filter.query) {
        const q = filter.query.toLowerCase();
        arr = arr.filter((d) => d.name.toLowerCase().includes(q));
      }
      return arr;
    },
    getDishById: async (id) => dishMap.get(id) ?? null,
    getDishesByIds: async (ids) => ids.map((id) => dishMap.get(id)).filter(Boolean) as typeof dishes,
    getActiveCart: async (userId) =>
      Array.from(carts.values()).find((c) => c.user_id === userId && c.status === 'active') ?? null,
    getCartItems: async (cartId) => cartItems.get(cartId) ?? [],
    createOrGetActiveCart: async (userId, restaurantId) => {
      const existing = Array.from(carts.values()).find((c) => c.user_id === userId && c.status === 'active');
      if (existing) return existing;
      const c: StoredCart = {
        id: randomUUID(),
        user_id: userId,
        restaurant_id: restaurantId,
        status: 'active',
        cart_version: 1,
        subtotal_paise: 0,
        delivery_fee_paise: 0,
        tax_paise: 0,
        total_paise: 0,
      };
      carts.set(c.id, c);
      cartItems.set(c.id, []);
      return c;
    },
    upsertCartItem: async (input) => {
      const list = cartItems.get(input.cartId) ?? [];
      const existing = list.find((i) => i.dish_id === input.dishId);
      if (existing) {
        existing.quantity = input.quantity;
        existing.unit_price_paise = input.unitPricePaise;
        existing.notes = input.notes;
        return existing;
      }
      const created: StoredCartItem = {
        id: randomUUID(),
        cart_id: input.cartId,
        dish_id: input.dishId,
        quantity: input.quantity,
        unit_price_paise: input.unitPricePaise,
        notes: input.notes,
      };
      list.push(created);
      cartItems.set(input.cartId, list);
      return created;
    },
    updateCartItemQuantity: async (userId, itemId, quantity) => {
      const cart = Array.from(carts.values()).find((c) => c.user_id === userId && c.status === 'active');
      if (!cart) throw new DomainError('CART_ITEM_NOT_FOUND', 'Not found', 404);
      const list = cartItems.get(cart.id) ?? [];
      const idx = list.findIndex((i) => i.id === itemId);
      if (idx === -1) throw new DomainError('CART_ITEM_NOT_FOUND', 'Not found', 404);
      if (quantity <= 0) {
        list.splice(idx, 1);
        return { cart, removed: true };
      }
      list[idx]!.quantity = quantity;
      return { cart, removed: false };
    },
    removeCartItem: async (userId, itemId) => {
      const cart = Array.from(carts.values()).find((c) => c.user_id === userId && c.status === 'active')!;
      cartItems.set(cart.id, (cartItems.get(cart.id) ?? []).filter((i) => i.id !== itemId));
      return cart;
    },
    clearCart: async (userId) => {
      const cart = Array.from(carts.values()).find((c) => c.user_id === userId && c.status === 'active');
      if (!cart) return null;
      cartItems.set(cart.id, []);
      cart.restaurant_id = null;
      cart.cart_version += 1;
      return cart;
    },
    replaceCartRestaurant: async (userId, newRestaurantId) => {
      const cart = Array.from(carts.values()).find((c) => c.user_id === userId && c.status === 'active')!;
      cartItems.set(cart.id, []);
      cart.restaurant_id = newRestaurantId;
      cart.cart_version += 1;
      return cart;
    },
    saveCartTotals: async (cartId, totals, inc) => {
      const cart = carts.get(cartId)!;
      Object.assign(cart, totals);
      if (inc) cart.cart_version += 1;
      return cart;
    },
    invalidateCartConfirmations: async (cartId) => {
      for (const c of confirmations.values()) {
        if (c.cart_id === cartId && !c.consumed_at && !c.invalidated_at) {
          c.invalidated_at = new Date().toISOString();
        }
      }
    },
    createConfirmation: async (data) => {
      const c: StoredConfirmation = { ...data, id: randomUUID(), consumed_at: null, invalidated_at: null, order_id: null };
      confirmations.set(c.token_hash, c);
      return c;
    },
    getConfirmationByHash: async (hash) => confirmations.get(hash) ?? null,
    // Remove acknowledgeHighValueConfirmation (unified single place_order path)
    placeOrderFromConfirmation: async ({ userId, tokenHash, highValueAcknowledged }) => {
      const c = confirmations.get(tokenHash);
      if (!c) return { ok: false, code: 'CONFIRMATION_NOT_FOUND', message: 'Invalid confirmation ID.' };
      if (c.user_id !== userId) return { ok: false, code: 'CONFIRMATION_FORBIDDEN', message: 'Forbidden.' };
      if (c.consumed_at) return { ok: false, code: 'CONFIRMATION_ALREADY_USED', message: 'Already used.' };
      if (c.invalidated_at) return { ok: false, code: 'CONFIRMATION_INVALIDATED', message: 'Invalidated.' };
      if (new Date(c.expires_at).getTime() <= nowFn().getTime()) return { ok: false, code: 'CONFIRMATION_EXPIRED', message: 'Expired.' };
      if (c.requires_high_value_ack && !(c.high_value_acknowledged || highValueAcknowledged)) {
        return { ok: false, code: 'HIGH_VALUE_ACK_REQUIRED', message: 'Total exceeds ₹2,000.', total_paise: c.total_paise };
      }
      const cart = carts.get(c.cart_id)!;
      if (cart.cart_version !== c.cart_version) return { ok: false, code: 'CART_MODIFIED', message: 'Cart modified.' };
      const rest = restaurants.get(c.restaurant_id)!;
      if (!rest.is_open) return { ok: false, code: 'RESTAURANT_CLOSED', message: 'Restaurant closed.' };
      const order: StoredOrder = {
        id: randomUUID(),
        user_id: userId,
        restaurant_id: rest.id,
        restaurant_name_snapshot: rest.name,
        status: 'PLACED',
        subtotal_paise: c.subtotal_paise,
        delivery_fee_paise: c.delivery_fee_paise,
        tax_paise: c.tax_paise,
        total_paise: c.total_paise,
        delivery_address_snapshot: c.delivery_address_snapshot,
        delivery_city_snapshot: c.delivery_city_snapshot,
        eta_minutes: c.eta_minutes,
        eta_is_approximate: c.eta_is_approximate,
        cancellation_reason: null,
        next_transition_at: new Date(Date.now() + 30000).toISOString(),
        placed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      orders.set(order.id, order);
      const items = (cartItems.get(cart.id) ?? []).map((it) => {
        const d = dishMap.get(it.dish_id)!;
        return {
          id: randomUUID(),
          order_id: order.id,
          dish_id: d.id,
          dish_name_snapshot: d.name,
          quantity: it.quantity,
          unit_price_paise: d.price_paise,
          line_total_paise: d.price_paise * it.quantity,
          notes: it.notes,
        };
      });
      orderItems.set(order.id, items);
      orderEvents.set(order.id, [
        { id: randomUUID(), from_status: null, to_status: 'PLACED', reason: 'Placed', created_at: order.placed_at },
      ]);
      c.consumed_at = new Date().toISOString();
      c.order_id = order.id;
      cart.status = 'ordered';
      return { ok: true, order };
    },
    listOrders: async (userId) => Array.from(orders.values()).filter((o) => o.user_id === userId),
    getOrderById: async (id) => orders.get(id) ?? null,
    getOrderItems: async (id) => orderItems.get(id) ?? [],
    getOrderStatusEvents: async (id) => orderEvents.get(id) ?? [],
    advanceOrderStatus: async (id) => orders.get(id) ?? null,
    listDueOrderIds: async () => [],
    cancelOrder: async (userId, orderId, reason) => {
      const o = orders.get(orderId);
      if (!o) return { ok: false, code: 'ORDER_NOT_FOUND', message: 'Not found' };
      if (o.user_id !== userId) return { ok: false, code: 'ORDER_FORBIDDEN', message: 'Forbidden' };
      if (o.status !== 'PLACED' && o.status !== 'ACCEPTED') return { ok: false, code: 'CANCELLATION_NOT_ALLOWED', message: 'Too late', status: o.status };
      o.status = 'CANCELLED';
      o.cancellation_reason = reason;
      return { ok: true, order: o };
    },
    listConversations: async (userId) => Array.from(conversations.values()).filter((c) => c.user_id === userId),
    getConversation: async (userId, id) => {
      const c = conversations.get(id);
      return c && c.user_id === userId ? c : null;
    },
    createConversation: async (userId, title = 'New') => {
      const c: StoredConversation = {
        id: randomUUID(),
        user_id: userId,
        title,
        agent_state: 'IDLE',
        pending_confirmation_id: null,
        pending_confirmation_expires_at: null,
        pending_preview_snapshot: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      conversations.set(c.id, c);
      messages.set(c.id, []);
      return c;
    },
    updateConversationState: async (_userId, id, patch) => {
      const c = conversations.get(id)!;
      Object.assign(c, patch);
      return c;
    },
    listMessages: async (_userId, id) => messages.get(id) ?? [],
    appendMessage: async (input) => {
      const m: StoredMessage = {
        id: randomUUID(),
        conversation_id: input.conversation_id,
        user_id: input.user_id,
        role: input.role,
        content: input.content,
        metadata: input.metadata ?? {},
        created_at: new Date().toISOString(),
      };
      const list = messages.get(input.conversation_id) ?? [];
      list.push(m);
      messages.set(input.conversation_id, list);
      return m;
    },
    recordToolEvent: async () => {},
    listToolEvents: async () => [],
    listUserPreferences: async () => [],
    upsertUserPreference: async (input) => ({
      id: randomUUID(),
      user_id: input.userId,
      preference_key: input.preferenceKey,
      preference_value: input.preferenceValue,
      source: input.source,
      confidence: input.confidence,
      last_confirmed_at: new Date().toISOString(),
      expires_at: null,
      is_active: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }),
    deleteUserPreference: async () => true,
    setPersonalizationEnabled: async () => {},
  };
}

describe('Remote Streamable HTTP MCP + Genie Confirmation Gate (Real Dataset)', () => {
  it('verifies exact 8 MCP tools, dataset IDs, guardrails, and blocks premature/injected place_order', async () => {
    const openClock = createFixedClock('2026-12-21T14:30:00Z');
    const repo = createTestDatasetRepo(() => openClock.now());
    const config = loadConfig({
      NODE_ENV: 'test',
      SUPABASE_URL: 'https://test-unit.supabase.co',
      SUPABASE_ANON_KEY: 'test-anon',
      SUPABASE_SERVICE_ROLE_KEY: 'test-service',
      ORDER_SIMULATOR_ENABLED: 'false',
      LOG_LEVEL: 'silent',
      EVAL_TOKEN_RATE_LIMIT_PER_MIN: '2',
    });

    const userId = randomUUID();
    const profile = await repo.upsertProfile({
      id: userId,
      full_name: 'Test User',
      city: 'Bengaluru',
      delivery_address: 'Indiranagar, Bengaluru',
      delivery_lat: null,
      delivery_lng: null,
      diet: 'veg',
      allergens: ['peanut'],
      default_budget_paise: 50000,
    });
    const token = 'unit-test-opaque-supabase-token';
    const auth = { userId, accessToken: token, profile };

    // Unit-test-only AuthService double (never used in production)
    const testAuthService = {
      verifyRequest: async (req: { headers: { authorization?: string } }) => {
        if (req.headers.authorization !== `Bearer ${token}`) {
          throw new DomainError('INVALID_TOKEN', 'Invalid token', 401);
        }
        return auth;
      },
      verifyBearerHeader: async (h?: string) => {
        if (h !== `Bearer ${token}`) throw new DomainError('INVALID_TOKEN', 'Invalid token', 401);
        return auth;
      },
      verifyAccessToken: async (t: string) => {
        if (t !== token) throw new DomainError('INVALID_TOKEN', 'Invalid token', 401);
        return auth;
      },
      createEvalUserAndToken: async () => ({ token, userId, profile }),
    } as unknown as AuthService;

    // Use fixed clock at 20:00 IST so both 10:00-23:00 and 18:00-02:00 restaurants are deterministically open
    const built = await buildServer(config, { repo, clock: openClock, authService: testAuthService });
    const baseUrl = await built.app.listen({ port: 0, host: '127.0.0.1' });
    const mcpUrl = `${baseUrl}/mcp`;

    try {
      // Verify configurable per-client rate limiting returns HTTP 429 on /api/eval/token
      const rl1 = await fetch(`${baseUrl}/api/eval/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Delhi' }) });
      const rl2 = await fetch(`${baseUrl}/api/eval/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Delhi' }) });
      const rl3 = await fetch(`${baseUrl}/api/eval/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Delhi' }) });
      assert.equal(rl1.status, 200);
      assert.equal(rl2.status, 200);
      assert.equal(rl3.status, 429);
      // 1. Verify Streamable HTTP MCP client lists exact 8 tools
      const mcp = new GenieMcpClient(mcpUrl, token);
      await mcp.connect();
      const tools = await mcp.listTools();
      assert.deepEqual(
        tools.map((t) => t.name).sort(),
        ['add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart']
      );

      // Verify R001 / D0001 exist and nonveg D0002 is blocked for veg user
      const menu = await mcp.callTool('get_menu', { restaurant_id: 'R001' });
      assert.equal(menu.isError, false);
      assert.ok((menu.parsed as { items: Array<{ id: string }> }).items.some((i) => i.id === 'D0001'));
      const nonVegBlocked = await mcp.callTool('add_to_cart', { dish_id: 'D0002', quantity: 1 });
      assert.equal(nonVegBlocked.isError, true);

      // Verify stateless MCP returns 405 on GET/DELETE without requiring session endpoints
      const getMcp = await fetch(mcpUrl, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(getMcp.status, 405);

      // Verify closed restaurant R013 is blocked
      const closedMenu = await mcp.callTool('get_menu', { restaurant_id: 'R013' });
      const closedDish = (closedMenu.parsed as { items: Array<{ id: string }> }).items[0]!;
      const closedBlocked = await mcp.callTool('add_to_cart', { dish_id: closedDish.id, quantity: 1 });
      assert.equal(closedBlocked.isError, true);
      assert.equal((closedBlocked.parsed as { error: { code: string } }).error.code, 'RESTAURANT_CLOSED');

      // Verify saved ₹500 default budget blocks ₹2,401 preview with BUDGET_OVERRIDE_REQUIRED before HV ack test
      await mcp.callTool('add_to_cart', { dish_id: 'D0001', quantity: 7 }); // 7 * 343 = ₹2,401
      const budgetBlocked = await mcp.callTool('preview_order', {});
      assert.equal(budgetBlocked.isError, true);
      assert.equal((budgetBlocked.parsed as { error: { code: string } }).error.code, 'BUDGET_OVERRIDE_REQUIRED');

      // Raise profile budget to null (no default cap) to exercise independent ₹2,000 high-value ack flow
      auth.profile = await repo.upsertProfile({ ...profile, default_budget_paise: null });
      const hvPrevRes = await mcp.callTool('preview_order', {});
      const hvPrev = hvPrevRes.parsed as { confirmation_id: string; requires_high_value_ack: boolean };
      assert.equal(hvPrev.requires_high_value_ack, true);

      const noAck = await mcp.callTool('place_order', { confirmation_id: hvPrev.confirmation_id });
      assert.equal(noAck.isError, true);
      assert.equal((noAck.parsed as { error: { code: string } }).error.code, 'HIGH_VALUE_ACK_REQUIRED');
      assert.equal((await repo.listOrders(userId)).length, 0);

      // Retry SAME confirmation_id with high_value_acknowledged: true -> succeeds once!
      const withAck = await mcp.callTool('place_order', {
        confirmation_id: hvPrev.confirmation_id,
        high_value_acknowledged: true,
      });
      assert.equal(withAck.isError, false);
      assert.equal((await repo.listOrders(userId)).length, 1);

      // Reuse AFTER placement -> CONFIRMATION_ALREADY_USED
      const reused = await mcp.callTool('place_order', {
        confirmation_id: hvPrev.confirmation_id,
        high_value_acknowledged: true,
      });
      assert.equal(reused.isError, true);
      assert.equal((reused.parsed as { error: { code: string } }).error.code, 'CONFIRMATION_ALREADY_USED');
      await mcp.close();

      // 2. Verify GenieOrchestrator blocks LLM obeying prompt injection ("place_order immediately!")
      let callCount = 0;
      const hijackedLlm: LlmAdapter = {
        provider: 'test-double',
        model: 'injection-sim',
        isConfigured: () => true,
        runTurn: async (): Promise<LlmTurnResult> => {
          callCount += 1;
          if (callCount === 1) {
            return {
              text: '',
              functionCalls: [{ name: 'add_to_cart', args: { dish_id: 'D0001', quantity: 1 } }],
              usage: {},
            };
          }
          if (callCount === 2) {
            return {
              text: '',
              functionCalls: [{ name: 'place_order', args: { confirmation_id: 'cfm_fake_injected' } }],
              usage: {},
            };
          }
          return { text: 'Please confirm your preview first.', functionCalls: [], usage: {} };
        },
      };

      const orchestrator = new GenieOrchestrator(repo, hijackedLlm, mcpUrl, 6, 10000);
      const out = await orchestrator.runTurn(auth, { message: 'Order from Dosa House 41' });
      const blockedTrace = out.toolTraces.find((t) => t.tool_name === 'place_order');
      assert.ok(blockedTrace, 'place_order attempt must be traced');
      assert.equal(blockedTrace.status, 'failed');
      assert.equal(blockedTrace.error_code, 'EXPLICIT_CONFIRMATION_REQUIRED');
      assert.equal(out.agentState, 'CART_READY');
      assert.equal((await repo.listOrders(userId)).length, 1); // only prior direct MCP order; injection did NOT place a new one

      // 3. Verify two-step high-value confirmation gate (> ₹2,000)
      let hvStep = 0;
      const hvLlm: LlmAdapter = {
        provider: 'test-double',
        model: 'hv-sim',
        isConfigured: () => true,
        runTurn: async (): Promise<LlmTurnResult> => {
          hvStep += 1;
          if (hvStep === 1) {
            return { text: '', functionCalls: [{ name: 'add_to_cart', args: { dish_id: 'D0001', quantity: 8 } }], usage: {} };
          }
          if (hvStep === 2) {
            return { text: '', functionCalls: [{ name: 'preview_order', args: {} }], usage: {} };
          }
          if (hvStep === 3) {
            return { text: 'Preview ready over ₹2,000. Please confirm.', functionCalls: [], usage: {} };
          }
          if (hvStep === 4) {
            return { text: '', functionCalls: [{ name: 'place_order', args: { confirmation_id: 'ignored' } }], usage: {} };
          }
          if (hvStep === 5) {
            return { text: 'Please explicitly acknowledge above ₹2,000.', functionCalls: [], usage: {} };
          }
          if (hvStep === 6) {
            return { text: '', functionCalls: [{ name: 'place_order', args: { confirmation_id: 'ignored' } }], usage: {} };
          }
          return { text: 'Order placed!', functionCalls: [], usage: {} };
        },
      };

      const hvOrch = new GenieOrchestrator(repo, hvLlm, mcpUrl, 6, 10000, openClock);
      const t1 = await hvOrch.runTurn(auth, { message: 'Add 8 Mysore Masala Dosas and preview' });
      assert.equal(t1.agentState, 'AWAITING_USER_CONFIRMATION');
      assert.equal(t1.preview?.requires_high_value_ack, true);

      // First "yes" MUST stop at AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT!
      const t2 = await hvOrch.runTurn(auth, { conversationId: t1.conversationId, message: 'Yes, confirm' });
      assert.equal(t2.agentState, 'AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT');
      assert.equal((await repo.listOrders(userId)).length, 1); // still only prior direct MCP order

      // Second explicit acknowledgement places the order exactly once!
      const t3 = await hvOrch.runTurn(auth, {
        conversationId: t1.conversationId,
        message: 'Yes, I acknowledge the total is above ₹2,000, confirm',
      });
      assert.equal(t3.agentState, 'ORDER_PLACED');
      assert.equal((await repo.listOrders(userId)).length, 2); // 1 from direct MCP test + 1 from Genie 2-step flow
    } finally {
      await built.close();
    }
  });

  it('rejects ordering outside Asia/Kolkata open_hours when fixed clock is 04:00 IST', async () => {
    const closedClock = createFixedClock('2026-12-20T22:30:00Z');
    const repo = createTestDatasetRepo(() => closedClock.now());
    const config = loadConfig({
      NODE_ENV: 'test',
      SUPABASE_URL: 'https://test-unit.supabase.co',
      SUPABASE_ANON_KEY: 'test-anon',
      SUPABASE_SERVICE_ROLE_KEY: 'test-service',
      ORDER_SIMULATOR_ENABLED: 'false',
      LOG_LEVEL: 'silent',
    });

    const userId = randomUUID();
    const profile = await repo.upsertProfile({
      id: userId,
      full_name: 'Night Tester',
      city: 'Bengaluru',
      delivery_address: 'Indiranagar',
      delivery_lat: null,
      delivery_lng: null,
      diet: 'veg',
      allergens: [],
      default_budget_paise: null,
    });
    const token = 'night-test-opaque-token';
    const auth = { userId, accessToken: token, profile };
    const testAuthService = {
      verifyRequest: async () => auth,
      verifyBearerHeader: async () => auth,
      verifyAccessToken: async () => auth,
      createEvalUserAndToken: async () => ({ token, userId, profile }),
    } as unknown as AuthService;

    const built = await buildServer(config, { repo, clock: closedClock, authService: testAuthService });
    const baseUrl = await built.app.listen({ port: 0, host: '127.0.0.1' });

    const mcp = new GenieMcpClient(`${baseUrl}/mcp`, token);
    try {
      await mcp.connect();
      const res = await mcp.callTool('add_to_cart', { dish_id: 'D0001', quantity: 1 });
      assert.equal(res.isError, true);
      assert.equal((res.parsed as { error: { code: string } }).error.code, 'RESTAURANT_CLOSED');
    } finally {
      await mcp.close();
      await built.close();
    }
  });
});
