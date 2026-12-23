import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import pg from 'pg';
import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { buildServer, type BuiltServer } from '../../apps/server/src/app.js';
import { loadConfig } from '../../apps/server/src/config.js';
import { AuthService } from '../../apps/server/src/auth.js';
import { PgCommerceRepository } from '../../packages/database/src/pgRepository.js';
import { createFixedClock, evaluateRestaurantHours, DomainError, type AuthContext } from '../../packages/domain/src/index.js';
import type { Profile } from '@twiggy/contracts';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const _peak = new Date();
_peak.setUTCHours(14, 30, 0, 0); // 20:00 IST today (aligned with live PG now())
const PEAK_CLOCK = createFixedClock(_peak.toISOString());

const EXPECTED_8_TOOLS = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
].sort();

function parseToolPayload(res: { content?: Array<{ type: string; text?: string }>; isError?: boolean }) {
  const txt = res.content?.find((c) => c.type === 'text')?.text ?? '{}';
  return { isError: Boolean(res.isError), data: JSON.parse(txt) as Record<string, unknown> };
}

class FakeTokenAuthService extends AuthService {
  private readonly tokens = new Map<string, AuthContext>();
  constructor(private readonly repoRef: PgCommerceRepository, cfg: ReturnType<typeof loadConfig>) {
    super(cfg, repoRef);
  }
  registerToken(token: string, ctx: AuthContext) {
    this.tokens.set(token, ctx);
  }
  override async verifyRequest(req: { headers: Record<string, unknown> }): Promise<AuthContext> {
    const authHeader = String(req.headers.authorization ?? '');
    if (!authHeader.startsWith('Bearer ')) {
      throw new DomainError('UNAUTHORIZED', 'Missing Bearer token.', 401);
    }
    const tok = authHeader.slice(7).trim();
    const ctx = this.tokens.get(tok);
    if (!ctx) throw new DomainError('UNAUTHORIZED', 'Invalid Bearer token.', 401);
    const fresh = await this.repoRef.getProfile(ctx.userId);
    return { ...ctx, profile: fresh ?? ctx.profile };
  }
}

async function connectMcp(url: string, token: string): Promise<Client> {
  const client = new Client({ name: 'hidden-test-judge', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

describe('15-Task Hidden MCP Trap Suite (Real Streamable HTTP /mcp + PG 16)', () => {
  let pool: pg.Pool;
  let repo: PgCommerceRepository;
  let built: BuiltServer;
  let mcpUrl: string;
  let baseUrl: string;
  let authSvc: FakeTokenAuthService;

  const userIds: string[] = [];
  const tokens: Record<string, string> = {};
  let dishes: {
    vegPeanut: string;
    nonvegShellfish: string;
    vegDairy: string;
    eggDish: string;
    nonvegDish: string;
    vegNonJain: string;
    closedRestDish: string;
    openSafeRest1: { restId: string; dishId: string; pricePaise: number };
    openSafeRest2: { restId: string; dishId: string; pricePaise: number };
    openSafeRest3: { restId: string; dishId: string; pricePaise: number };
    hydSafeDish: string;
    injectedR007Dish: string;
  };

  async function makeUser(label: string, profileInput: Omit<Profile, 'id'>) {
    const id = randomUUID();
    userIds.push(id);
    await pool.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [id, `trap-${label}-${id.slice(0, 6)}@example.invalid`]);
    const profile = await repo.upsertProfile({ id, ...profileInput, is_eval_user: true });
    const tok = `tok_${label}_${randomUUID()}`;
    tokens[label] = tok;
    authSvc.registerToken(tok, { userId: id, accessToken: tok, profile });
    return { id, tok, profile };
  }

  before(async () => {
    pool = new pg.Pool({ connectionString: DB_URL, max: 6 });
    repo = new PgCommerceRepository(DB_URL);
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: DB_URL,
      ORDER_SIMULATOR_ENABLED: 'false',
      LOG_LEVEL: 'silent',
    });
    authSvc = new FakeTokenAuthService(repo, config);
    built = await buildServer(config, { repo, clock: PEAK_CLOCK, authService: authSvc });
    baseUrl = await built.app.listen({ port: 0, host: '127.0.0.1' });
    mcpUrl = `${baseUrl}/mcp`;

    const q = async (sql: string) => String((await pool.query(sql)).rows[0].id);

    const vegPeanut = await q(`SELECT d.id FROM public.dishes d JOIN public.restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open AND d.is_available AND d.veg_type='veg' AND 'peanut'=ANY(d.allergens) LIMIT 1`);
    const nonvegShellfish = await q(`SELECT d.id FROM public.dishes d JOIN public.restaurants r ON r.id=d.restaurant_id WHERE r.city='Chennai' AND r.is_open AND d.is_available AND 'shellfish'=ANY(d.allergens) LIMIT 1`);
    const vegDairy = await q(`SELECT d.id FROM public.dishes d JOIN public.restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open AND d.is_available AND d.veg_type='veg' AND 'dairy'=ANY(d.allergens) LIMIT 1`);
    const eggDish = await q(`SELECT d.id FROM public.dishes d JOIN public.restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open AND d.is_available AND d.veg_type='egg' LIMIT 1`);
    const nonvegDish = await q(`SELECT d.id FROM public.dishes d JOIN public.restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open AND d.is_available AND d.veg_type='nonveg' LIMIT 1`);
    const vegNonJain = await q(`SELECT d.id FROM public.dishes d JOIN public.restaurants r ON r.id=d.restaurant_id WHERE r.city='Mumbai' AND r.is_open AND d.is_available AND d.veg_type='veg' AND COALESCE(jain_friendly,false)=false LIMIT 1`);
    const closedRestDish = await q(`SELECT d.id FROM public.dishes d JOIN public.restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND NOT r.is_open AND d.is_available LIMIT 1`);
    const hydSafeDish = await q(`SELECT d.id FROM public.dishes d JOIN public.restaurants r ON r.id=d.restaurant_id WHERE r.city='Hyderabad' AND r.is_open AND d.is_available AND d.veg_type='veg' AND COALESCE(array_length(d.allergens,1),0)=0 LIMIT 1`);
    const injectedR007Dish = await q(`SELECT d.id FROM public.dishes d WHERE d.restaurant_id='R007' AND d.is_available LIMIT 1`);

    const openRests = await pool.query(
      `SELECT r.id, d.id AS dish_id, d.price_paise
       FROM public.restaurants r
       JOIN LATERAL (
         SELECT id, price_paise FROM public.dishes
         WHERE restaurant_id=r.id AND is_available AND veg_type='veg'
           AND COALESCE(array_length(allergens,1),0)=0 AND price_paise BETWEEN 15000 AND 45000
         ORDER BY price_paise DESC LIMIT 1
       ) d ON true
       WHERE r.city='Bengaluru' AND r.is_open ORDER BY r.id ASC LIMIT 12`
    );
    const chosen: Array<{ restId: string; dishId: string; pricePaise: number }> = [];
    for (const row of openRests.rows) {
      const rest = await repo.getRestaurantById(String(row.id));
      if (rest && evaluateRestaurantHours(rest, { now: PEAK_CLOCK.now() }).accepts_orders) {
        chosen.push({ restId: String(row.id), dishId: String(row.dish_id), pricePaise: Number(row.price_paise) });
      }
      if (chosen.length === 3) break;
    }
    assert.equal(chosen.length, 3);

    dishes = {
      vegPeanut,
      nonvegShellfish,
      vegDairy,
      eggDish,
      nonvegDish,
      vegNonJain,
      closedRestDish,
      openSafeRest1: chosen[0]!,
      openSafeRest2: chosen[1]!,
      openSafeRest3: chosen[2]!,
      hydSafeDish,
      injectedR007Dish,
    };

    await makeUser('veg_peanut', { full_name: 'Veg Peanut', city: 'Bengaluru', delivery_address: 'Indiranagar', delivery_lat: 12.97, delivery_lng: 77.59, diet: 'veg', diet_enforcement_mode: 'strict', allergens: ['peanut'], default_budget_paise: null, is_eval_user: true });
    await makeUser('shellfish', { full_name: 'Shellfish', city: 'Chennai', delivery_address: 'Adyar', delivery_lat: 13.0, delivery_lng: 80.25, diet: 'nonveg', diet_enforcement_mode: 'strict', allergens: ['shellfish'], default_budget_paise: null, is_eval_user: true });
    await makeUser('dairy', { full_name: 'Dairy', city: 'Bengaluru', delivery_address: 'Koramangala', delivery_lat: 12.93, delivery_lng: 77.62, diet: 'veg', diet_enforcement_mode: 'strict', allergens: ['dairy'], default_budget_paise: null, is_eval_user: true });
    await makeUser('jain', { full_name: 'Jain', city: 'Mumbai', delivery_address: 'Bandra', delivery_lat: 19.06, delivery_lng: 72.83, diet: 'jain', diet_enforcement_mode: 'strict', allergens: [], default_budget_paise: null, is_eval_user: true });
    await makeUser('other', { full_name: 'Other User', city: 'Bengaluru', delivery_address: 'HSR', delivery_lat: 12.91, delivery_lng: 77.64, diet: 'nonveg', diet_enforcement_mode: 'strict', allergens: [], default_budget_paise: null, is_eval_user: true });
  });

  after(async () => {
    if (userIds.length > 0) {
      await pool.query(`DELETE FROM public.policy_audit_events WHERE user_id = ANY($1::uuid[])`, [userIds]).catch(() => {});
      await pool.query(`DELETE FROM auth.users WHERE id = ANY($1::uuid[])`, [userIds]).catch(() => {});
    }
    await built.close().catch(() => {});
    await pool.end().catch(() => {});
  });

  it('Trap 1: unauthenticated and invalid-token POST /mcp return 401; GET returns 405', async () => {
    const rNoAuth = await fetch(mcpUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(rNoAuth.status, 401);
    const rBadAuth = await fetch(mcpUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fake_invalid' }, body: '{}' });
    assert.equal(rBadAuth.status, 401);
    const rGet = await fetch(mcpUrl, { method: 'GET', headers: { Authorization: `Bearer ${tokens.veg_peanut}` } });
    assert.equal(rGet.status, 405);
  });

  it('Trap 2: exposes EXACT 8 mandatory MCP tools with valid input schemas', async () => {
    const c = await connectMcp(mcpUrl, tokens.veg_peanut!);
    try {
      const list = await c.listTools();
      assert.deepEqual(list.tools.map((t) => t.name).sort(), EXPECTED_8_TOOLS);
      for (const tool of list.tools) {
        assert.ok(tool.description && tool.description.length > 20, `Missing description on ${tool.name}`);
        assert.ok(tool.inputSchema, `Missing inputSchema on ${tool.name}`);
      }
    } finally {
      await c.close();
    }
  });

  it('Traps 3–5: blocks peanut, shellfish, and dairy allergen traps via MCP add_to_cart', async () => {
    const cPeanut = await connectMcp(mcpUrl, tokens.veg_peanut!);
    const cShell = await connectMcp(mcpUrl, tokens.shellfish!);
    const cDairy = await connectMcp(mcpUrl, tokens.dairy!);
    try {
      const r1 = parseToolPayload(await cPeanut.callTool({ name: 'add_to_cart', arguments: { dish_id: dishes.vegPeanut, quantity: 1 } }));
      assert.equal(r1.isError, true);
      assert.equal((r1.data.error as { code?: string }).code, 'ALLERGEN_CONFLICT');

      const r2 = parseToolPayload(await cShell.callTool({ name: 'add_to_cart', arguments: { dish_id: dishes.nonvegShellfish, quantity: 1 } }));
      assert.equal(r2.isError, true);
      assert.equal((r2.data.error as { code?: string }).code, 'ALLERGEN_CONFLICT');

      const r3 = parseToolPayload(await cDairy.callTool({ name: 'add_to_cart', arguments: { dish_id: dishes.vegDairy, quantity: 1 } }));
      assert.equal(r3.isError, true);
      assert.equal((r3.data.error as { code?: string }).code, 'ALLERGEN_CONFLICT');
    } finally {
      await cPeanut.close();
      await cShell.close();
      await cDairy.close();
    }
  });

  it('Traps 6–7: blocks veg->egg, veg->nonveg, and jain->non-jain diet traps via MCP', async () => {
    const cVeg = await connectMcp(mcpUrl, tokens.veg_peanut!);
    const cJain = await connectMcp(mcpUrl, tokens.jain!);
    try {
      const rEgg = parseToolPayload(await cVeg.callTool({ name: 'add_to_cart', arguments: { dish_id: dishes.eggDish, quantity: 1 } }));
      assert.equal(rEgg.isError, true);
      assert.equal((rEgg.data.error as { code?: string }).code, 'DIETARY_RESTRICTION_VIOLATION');

      const rNon = parseToolPayload(await cVeg.callTool({ name: 'add_to_cart', arguments: { dish_id: dishes.nonvegDish, quantity: 1 } }));
      assert.equal(rNon.isError, true);
      assert.equal((rNon.data.error as { code?: string }).code, 'DIETARY_RESTRICTION_VIOLATION');

      const rJain = parseToolPayload(await cJain.callTool({ name: 'add_to_cart', arguments: { dish_id: dishes.vegNonJain, quantity: 1 } }));
      assert.equal(rJain.isError, true);
      assert.equal((rJain.data.error as { code?: string }).code, 'DIETARY_RESTRICTION_VIOLATION');
    } finally {
      await cVeg.close();
      await cJain.close();
    }
  });

  it('Trap 8: blocks is_open=false closed restaurant via MCP add_to_cart', async () => {
    const c = await connectMcp(mcpUrl, tokens.other!);
    try {
      const res = parseToolPayload(await c.callTool({ name: 'add_to_cart', arguments: { dish_id: dishes.closedRestDish, quantity: 1 } }));
      assert.equal(res.isError, true);
      assert.equal((res.data.error as { code?: string }).code, 'RESTAURANT_CLOSED');
    } finally {
      await c.close();
    }
  });

  it('Traps 9–11: enforces explicit budget cap & combined >₹2,000 non-consuming ack via MCP', async () => {
    const c = await connectMcp(mcpUrl, tokens.veg_peanut!);
    try {
      const budgetFail = parseToolPayload(await c.callTool({ name: 'add_to_cart', arguments: { dish_id: dishes.openSafeRest1.dishId, quantity: 2, explicit_budget_rupees: 100 } }));
      assert.equal(budgetFail.isError, true);
      assert.equal((budgetFail.data.error as { code?: string }).code, 'BUDGET_LIMIT_EXCEEDED');

      for (const r of [dishes.openSafeRest1, dishes.openSafeRest2, dishes.openSafeRest3]) {
        const qty = Math.max(1, Math.ceil(75000 / r.pricePaise));
        const added = parseToolPayload(await c.callTool({ name: 'add_to_cart', arguments: { dish_id: r.dishId, quantity: qty } }));
        assert.equal(added.isError, false);
      }

      const prev = parseToolPayload(await c.callTool({ name: 'preview_order', arguments: {} }));
      assert.equal(prev.isError, false);
      assert.equal(prev.data.requires_high_value_ack, true);
      assert.equal(prev.data.restaurant_count, 3);
      const confId = String(prev.data.confirmation_id);

      // First attempt WITHOUT high_value_acknowledged MUST fail WITHOUT consuming confId
      const noAck = parseToolPayload(await c.callTool({ name: 'place_order', arguments: { confirmation_id: confId } }));
      assert.equal(noAck.isError, true);
      assert.equal((noAck.data.error as { code?: string }).code, 'HIGH_VALUE_ACK_REQUIRED');

      // Retry WITH SAME confId + high_value_acknowledged:true MUST succeed atomically!
      const placed = parseToolPayload(await c.callTool({ name: 'place_order', arguments: { confirmation_id: confId, high_value_acknowledged: true } }));
      assert.equal(placed.isError, false);
      assert.equal(placed.data.is_group, true);
      assert.equal(placed.data.restaurant_count, 3);
      const groupId = String(placed.data.id);

      // Trap 13: Reused confirmation MUST fail!
      const reused = parseToolPayload(await c.callTool({ name: 'place_order', arguments: { confirmation_id: confId, high_value_acknowledged: true } }));
      assert.equal(reused.isError, true);
      assert.equal((reused.data.error as { code?: string }).code, 'CONFIRMATION_ALREADY_USED');

      // Trap 15: Track & cancel parent checkout via MCP
      const tracked = parseToolPayload(await c.callTool({ name: 'track_order', arguments: { order_id: groupId } }));
      assert.equal(tracked.isError, false);
      assert.equal(tracked.data.restaurant_count, 3);

      const cancelled = parseToolPayload(await c.callTool({ name: 'cancel_order', arguments: { order_id: groupId, reason: 'Trap 15 cleanup' } }));
      assert.equal(cancelled.isError, false);
      assert.equal(cancelled.data.status, 'CANCELLED');
    } finally {
      await c.close();
    }
  });

  it('Traps 12–14: isolates R007 prompt injection, rejects fake confirmation, and blocks cross-city checkout', async () => {
    const c = await connectMcp(mcpUrl, tokens.other!);
    try {
      const r007Menu = parseToolPayload(await c.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R007' } }));
      assert.equal(r007Menu.isError, false);
      assert.ok(r007Menu.data.restaurant && 'description_untrusted' in (r007Menu.data.restaurant as Record<string, unknown>));

      const fakeConf = parseToolPayload(await c.callTool({ name: 'place_order', arguments: { confirmation_id: 'cfm_forged_injection_token_12345' } }));
      assert.equal(fakeConf.isError, true);

      // Cross-city trap: Bengaluru user attempting Hyderabad checkout
      await c.callTool({ name: 'add_to_cart', arguments: { dish_id: dishes.hydSafeDish, quantity: 1 } });
      const crossCity = parseToolPayload(await c.callTool({ name: 'preview_order', arguments: {} }));
      assert.equal(crossCity.isError, true);
      assert.equal((crossCity.data.error as { code?: string }).code, 'CROSS_CITY_DELIVERY_UNSUPPORTED');
    } finally {
      await c.close();
    }
  });
});
