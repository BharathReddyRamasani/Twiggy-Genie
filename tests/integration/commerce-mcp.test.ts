import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { MCP_TOOL_NAMES } from '../../packages/contracts/src/index.js';
import { createFixedClock, hashConfirmationToken } from '../../packages/domain/src/index.js';
import { GenieMcpClient } from '../../apps/server/src/agent/mcpClient.js';
import { buildServer, type BuiltServer } from '../../apps/server/src/app.js';
import { loadConfig } from '../../apps/server/src/config.js';

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

let built: BuiltServer;
let baseUrl: string;
let mcpUrl: string;
let pool: pg.Pool;

async function getEvalToken(body: {
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  allergens: string[];
  city: string;
  budget?: number;
}): Promise<string> {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200, `Expected 200 from /api/eval/token, got ${res.status}`);
  const data = (await res.json()) as { token: string };
  assert.ok(data.token && data.token.length > 20);
  return data.token;
}

describe('Twiggy Genie Integration + Remote MCP + Security Suite (Real Postgres)', () => {
  before(async () => {
    pool = new pg.Pool({ connectionString: DATABASE_URL });
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL,
      ORDER_SIMULATOR_ENABLED: 'false',
      ORDER_SIMULATOR_INTERVAL_SECONDS: '1',
      CONFIRMATION_TTL_SECONDS: '120',
      LOG_LEVEL: 'silent',
      EVAL_TOKEN_RATE_LIMIT_PER_MIN: '120',
    });

    // Deterministic open clock: 20:00 IST (14:30 UTC)
    built = await buildServer(config, { clock: createFixedClock('2026-12-21T14:30:00Z') });
    baseUrl = await built.app.listen({ port: 0, host: '127.0.0.1' });
    mcpUrl = `${baseUrl}/mcp`;
  });

  after(async () => {
    await built?.close();
    await pool?.end();
  });

  it('rejects unauthenticated and invalid bearer tokens on /mcp and REST', async () => {
    const r1 = await fetch(mcpUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r1.status, 401);

    const r2 = await fetch(mcpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer invalid.jwt.token' },
      body: '{}',
    });
    assert.equal(r2.status, 401);

    const r3 = await fetch(`${baseUrl}/api/cart`);
    assert.equal(r3.status, 401);
  });

  it('issues real eval tokens for all 4 diets and validates invalid diet', async () => {
    for (const diet of ['veg', 'jain', 'eggetarian', 'nonveg'] as const) {
      const tok = await getEvalToken({ diet, allergens: ['peanuts'], city: 'Hyderabad', budget: 500 });
      assert.ok(tok);
    }
    const bad = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diet: 'keto', allergens: [], city: 'Delhi' }),
    });
    assert.equal(bad.status, 400);
  });

  it('initializes Streamable HTTP /mcp, exposes exact 8 tools, and passes full commerce flow', async () => {
    const token = await getEvalToken({ diet: 'veg', allergens: ['peanuts'], city: 'Bengaluru', budget: 500 });
    const mcp = new GenieMcpClient(mcpUrl, token);
    await mcp.connect();

    try {
      const tools = await mcp.listTools();
      const names = tools.map((t) => t.name).sort();
      assert.deepEqual(names, [...MCP_TOOL_NAMES].sort());

      // Tool 1: search_restaurants (veg, no peanuts, spicy <= 300)
      const searchRes = await mcp.callTool('search_restaurants', {
        city: 'Bengaluru',
        query: 'spicy',
        max_price: 300,
      });
      assert.equal(searchRes.isError, false);
      const searchData = searchRes.parsed as {
        restaurants: Array<{ id: string; hours: { accepts_orders: boolean }; matching_dishes: Array<{ id: string; veg_type: string; allergens: string[]; price_rupees: number }> }>;
      };
      assert.ok(searchData.restaurants.length > 0);
      for (const r of searchData.restaurants) {
        for (const d of r.matching_dishes) {
          assert.equal(d.veg_type, 'veg');
          assert.ok(!d.allergens.includes('peanut'));
          assert.ok(d.price_rupees <= 300);
        }
      }

      // Tool 2: get_menu on R001 (must preserve IDs R001 & D0001)
      const menuRes = await mcp.callTool('get_menu', { restaurant_id: 'R001' });
      assert.equal(menuRes.isError, false);
      const menuData = menuRes.parsed as { items: Array<{ id: string; name: string; veg_type: string }> };
      const d0001 = menuData.items.find((i) => i.id === 'D0001');
      assert.ok(d0001, 'D0001 must exist in R001 menu');
      assert.equal(d0001.veg_type, 'veg');

      // Tool 3: add_to_cart rejects nonveg dish D0002 for veg user
      const badDiet = await mcp.callTool('add_to_cart', { dish_id: 'D0002', quantity: 1 });
      assert.equal(badDiet.isError, true);
      assert.equal((badDiet.parsed as { error: { code: string } }).error.code, 'DIET_VIOLATION');

      // Tool 3: add_to_cart with D0001 succeeds
      const addRes = await mcp.callTool('add_to_cart', { dish_id: 'D0001', quantity: 1 });
      assert.equal(addRes.isError, false);
      const addedCart = addRes.parsed as { item_count: number; total_paise: number; cart_version: number };
      assert.equal(addedCart.item_count, 1);

      // Tool 4: view_cart matches
      const viewRes = await mcp.callTool('view_cart', {});
      assert.equal(viewRes.isError, false);
      assert.equal((viewRes.parsed as { total_paise: number }).total_paise, addedCart.total_paise);

      // Tool 5: preview_order creates real hashed confirmation token
      const prevRes = await mcp.callTool('preview_order', {});
      assert.equal(prevRes.isError, false);
      const preview = prevRes.parsed as { confirmation_id: string; total_paise: number };
      assert.ok(preview.confirmation_id.startsWith('cfm_'));

      // Verify raw token is NOT stored in DB, only SHA-256 hash
      const dbConf = await pool.query('SELECT token_hash FROM public.order_confirmations WHERE token_hash = $1', [
        hashConfirmationToken(preview.confirmation_id),
      ]);
      assert.equal(dbConf.rowCount, 1);
      const rawLookup = await pool.query('SELECT id FROM public.order_confirmations WHERE token_hash = $1', [
        preview.confirmation_id,
      ]);
      assert.equal(rawLookup.rowCount, 0);

      // Tool 6: place_order without valid ID fails
      const badPlace = await mcp.callTool('place_order', { confirmation_id: 'cfm_invalid_fake_token_0000' });
      assert.equal(badPlace.isError, true);

      // Tool 6: concurrent place_order with SAME confirmation ID -> exactly 1 succeeds!
      const [p1, p2] = await Promise.all([
        mcp.callTool('place_order', { confirmation_id: preview.confirmation_id }),
        mcp.callTool('place_order', { confirmation_id: preview.confirmation_id }),
      ]);
      const successes = [p1, p2].filter((p) => !p.isError);
      const failures = [p1, p2].filter((p) => p.isError);
      assert.equal(successes.length, 1, 'Exactly one concurrent placement must succeed');
      assert.equal(failures.length, 1, 'Second concurrent placement must fail');
      assert.equal((failures[0]!.parsed as { error: { code: string } }).error.code, 'CONFIRMATION_ALREADY_USED');

      const orderId = (successes[0]!.parsed as { id: string; status: string }).id;

      // Tool 7: track_order returns PLACED then advances after next_transition_at due
      const track1 = await mcp.callTool('track_order', { order_id: orderId });
      assert.equal(track1.isError, false);
      assert.equal((track1.parsed as { status: string }).status, 'PLACED');

      await pool.query("UPDATE public.orders SET next_transition_at = now() - interval '1 second' WHERE id = $1", [orderId]);
      const track2 = await mcp.callTool('track_order', { order_id: orderId });
      assert.equal((track2.parsed as { status: string }).status, 'ACCEPTED');

      // Advance to PREPARING -> cancellation MUST be rejected
      await pool.query("UPDATE public.orders SET next_transition_at = now() - interval '1 second' WHERE id = $1", [orderId]);
      const track3 = await mcp.callTool('track_order', { order_id: orderId });
      assert.equal((track3.parsed as { status: string }).status, 'PREPARING');

      const cancelFail = await mcp.callTool('cancel_order', { order_id: orderId });
      assert.equal(cancelFail.isError, true);
      assert.equal((cancelFail.parsed as { error: { code: string } }).error.code, 'CANCELLATION_NOT_ALLOWED');
    } finally {
      await mcp.close();
    }
  });

  it('enforces allergen, closed restaurant, cross-user isolation, stale cart, >₹2,000 ack, and cancel in PLACED', async () => {
    const tokenA = await getEvalToken({ diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai' });
    const tokenB = await getEvalToken({ diet: 'veg', allergens: [], city: 'Pune', budget: 400 });

    const mcpA = new GenieMcpClient(mcpUrl, tokenA);
    const mcpB = new GenieMcpClient(mcpUrl, tokenB);
    await mcpA.connect();
    await mcpB.connect();

    try {
      // Closed restaurant R013 rejected
      const r013Menu = await mcpA.callTool('get_menu', { restaurant_id: 'R013' });
      const r013Dish = (r013Menu.parsed as { items: Array<{ id: string }> }).items[0]!;
      const closedAdd = await mcpA.callTool('add_to_cart', { dish_id: r013Dish.id, quantity: 1 });
      assert.equal(closedAdd.isError, true);
      assert.equal((closedAdd.parsed as { error: { code: string } }).error.code, 'RESTAURANT_CLOSED');

      // Shellfish allergen dish D0357 (Prawn Curry) rejected
      const prawnAdd = await mcpA.callTool('add_to_cart', { dish_id: 'D0357', quantity: 1 });
      assert.equal(prawnAdd.isError, true);
      assert.equal((prawnAdd.parsed as { error: { code: string } }).error.code, 'ALLERGEN_CONFLICT');

      // Empty cart preview rejected
      const emptyPrev = await mcpB.callTool('preview_order', {});
      assert.equal(emptyPrev.isError, true);
      assert.equal((emptyPrev.parsed as { error: { code: string } }).error.code, 'EMPTY_CART');

      // High-value > ₹2,000 order (10x D0076 Paneer Biryani) requires extra ack
      const hvAdd = await mcpB.callTool('add_to_cart', { dish_id: 'D0076', quantity: 10 });
      assert.equal(hvAdd.isError, false);
      const hvPrev = await mcpB.callTool('preview_order', {});
      assert.equal(hvPrev.isError, false);
      const hvData = hvPrev.parsed as { confirmation_id: string; requires_high_value_ack: boolean; total_paise: number };
      assert.equal(hvData.requires_high_value_ack, true);
      assert.ok(hvData.total_paise > 200000);

      // Cross-user isolation: User A cannot consume User B's confirmation
      const crossPlace = await mcpA.callTool('place_order', {
        confirmation_id: hvData.confirmation_id,
        high_value_acknowledged: true,
      });
      assert.equal(crossPlace.isError, true);
      assert.equal((crossPlace.parsed as { error: { code: string } }).error.code, 'CONFIRMATION_FORBIDDEN');

      // Without high_value_acknowledged -> blocked
      const noAck = await mcpB.callTool('place_order', { confirmation_id: hvData.confirmation_id });
      assert.equal(noAck.isError, true);
      assert.equal((noAck.parsed as { error: { code: string } }).error.code, 'HIGH_VALUE_ACK_REQUIRED');

      // Modify cart after preview -> invalidates confirmation!
      await mcpB.callTool('add_to_cart', { dish_id: 'D0076', quantity: 1 });
      const stalePlace = await mcpB.callTool('place_order', {
        confirmation_id: hvData.confirmation_id,
        high_value_acknowledged: true,
      });
      assert.equal(stalePlace.isError, true);
      assert.equal((stalePlace.parsed as { error: { code: string } }).error.code, 'CONFIRMATION_INVALIDATED');

      // Fresh preview with ack succeeds and can be cancelled in PLACED state
      const freshPrev = await mcpB.callTool('preview_order', {});
      const freshConf = (freshPrev.parsed as { confirmation_id: string }).confirmation_id;
      const placed = await mcpB.callTool('place_order', {
        confirmation_id: freshConf,
        high_value_acknowledged: true,
      });
      assert.equal(placed.isError, false);
      const orderId = (placed.parsed as { id: string }).id;

      // Cross-user order track/cancel forbidden
      const crossTrack = await mcpA.callTool('track_order', { order_id: orderId });
      assert.equal(crossTrack.isError, true);
      assert.equal((crossTrack.parsed as { error: { code: string } }).error.code, 'ORDER_FORBIDDEN');

      // Owner cancels in PLACED -> succeeds
      const cancelled = await mcpB.callTool('cancel_order', { order_id: orderId, reason: 'Changed mind' });
      assert.equal(cancelled.isError, false);
      assert.equal((cancelled.parsed as { status: string }).status, 'CANCELLED');
    } finally {
      await mcpA.close();
      await mcpB.close();
    }
  });

  it('enforces stateless POST /mcp (returns 405 on GET/DELETE without session)', async () => {
    const tokenA = await getEvalToken({ diet: 'veg', allergens: [], city: 'Delhi' });
    const getRes = await fetch(mcpUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(getRes.status, 405);

    const delRes = await fetch(mcpUrl, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(delRes.status, 405);
  });

  it('rejects expired confirmation token and enforces Jain diet strictly', async () => {
    const jainToken = await getEvalToken({ diet: 'jain', allergens: ['gluten'], city: 'Bengaluru' });
    const mcp = new GenieMcpClient(mcpUrl, jainToken);
    await mcp.connect();
    try {
      // D0001 is veg but jain_friendly=false -> must reject
      const badJain = await mcp.callTool('add_to_cart', { dish_id: 'D0001', quantity: 1 });
      assert.equal(badJain.isError, true);
      assert.equal((badJain.parsed as { error: { code: string } }).error.code, 'DIET_VIOLATION');

      // D0005 Idli Sambar is veg, jain_friendly=true, allergens=[] -> succeeds
      const okJain = await mcp.callTool('add_to_cart', { dish_id: 'D0005', quantity: 1 });
      assert.equal(okJain.isError, false);

      const prev = await mcp.callTool('preview_order', {});
      const confId = (prev.parsed as { confirmation_id: string }).confirmation_id;
      await pool.query(
        "UPDATE public.order_confirmations SET expires_at = now() - interval '5 seconds' WHERE token_hash = $1",
        [hashConfirmationToken(confId)]
      );
      const expPlace = await mcp.callTool('place_order', { confirmation_id: confId });
      assert.equal(expPlace.isError, true);
      assert.equal((expPlace.parsed as { error: { code: string } }).error.code, 'CONFIRMATION_EXPIRED');
    } finally {
      await mcp.close();
    }
  });
});
