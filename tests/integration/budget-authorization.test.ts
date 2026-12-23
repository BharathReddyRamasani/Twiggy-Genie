import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { buildServer } from '../../apps/server/src/app.js';
import { loadConfig } from '../../apps/server/src/config.js';
import { AuthService } from '../../apps/server/src/auth.js';
import { PgCommerceRepository } from '../../packages/database/src/pgRepository.js';
import {
  DomainError,
  SYSTEM_CLOCK,
  evaluateOrderTotalBudget,
  resolveEffectiveBudgetPolicy,
  type AuthContext,
} from '../../packages/domain/src/index.js';
import type { Profile } from '@twiggy/contracts';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

function parseTool(res: { content?: Array<{ type: string; text?: string }>; isError?: boolean }) {
  const raw = (res.content ?? []).map((c) => c.text ?? '').join('\n').trim();
  let data: Record<string, unknown> = {};
  if (raw.startsWith('{') || raw.startsWith('[')) {
    try { data = JSON.parse(raw) as Record<string, unknown>; } catch { data = {}; }
  }
  return { isError: Boolean(res.isError), raw, data };
}

class LocalAuth extends AuthService {
  private readonly map = new Map<string, AuthContext>();
  constructor(private readonly r: PgCommerceRepository, cfg: ReturnType<typeof loadConfig>) {
    super(cfg, r);
  }
  reg(tok: string, ctx: AuthContext) { this.map.set(tok, ctx); }
  override async verifyRequest(req: { headers: Record<string, unknown> }): Promise<AuthContext> {
    const h = String(req.headers.authorization ?? '');
    if (!h.startsWith('Bearer ')) throw new DomainError('UNAUTHORIZED', 'Missing token', 401);
    const ctx = this.map.get(h.slice(7).trim());
    if (!ctx) throw new DomainError('UNAUTHORIZED', 'Invalid token', 401);
    const fresh = await this.r.getProfile(ctx.userId);
    return { ...ctx, profile: fresh ?? ctx.profile };
  }
}

async function mcp(url: string, tok: string): Promise<Client> {
  const c = new Client({ name: 'budget-auth-suite', version: '1.0.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${tok}` } },
  }));
  return c;
}

const results: Array<{ name: string; pass: boolean; detail: string }> = [];
async function test(name: string, fn: () => Promise<string> | string) {
  try {
    const detail = await fn();
    results.push({ name, pass: true, detail });
    console.log(`PASS | ${name} | ${detail}`);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    results.push({ name, pass: false, detail });
    console.log(`FAIL | ${name} | ${detail}`);
  }
}

async function main() {
  const pool = new pg.Pool({ connectionString: DB_URL, max: 6 });
  const repo = new PgCommerceRepository(DB_URL);
  const cfg = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: DB_URL,
    ORDER_SIMULATOR_ENABLED: 'false',
    LOG_LEVEL: 'silent',
    DELIVERY_FEE_PAISE: '5000',
    TAX_RATE_BPS: '500',
  });
  const auth = new LocalAuth(repo, cfg);
  const built = await buildServer(cfg, { repo, clock: SYSTEM_CLOCK, authService: auth });
  const baseUrl = await built.app.listen({ port: 0, host: '127.0.0.1' });
  const mcpUrl = `${baseUrl}/mcp`;

  const userIds: string[] = [];
  const synRests = ['BGT_R1', 'BGT_R2', 'BGT_R3'];
  const synDishes = ['BGT_D1', 'BGT_D2', 'BGT_D3', 'BGT_DHV'];

  const makeUser = async (tag: string, budgetPaise: number | null, allergens: string[] = []) => {
    const id = randomUUID();
    userIds.push(id);
    await pool.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [id, `bgt-${tag}-${id.slice(0, 6)}@example.invalid`]);
    const p: Profile = await repo.upsertProfile({
      id,
      full_name: `BGT ${tag}`,
      city: 'Bengaluru',
      delivery_address: '100 Indiranagar Main Rd',
      delivery_lat: 12.9716,
      delivery_lng: 77.5946,
      diet: 'veg',
      diet_enforcement_mode: 'strict',
      allergens,
      default_budget_paise: budgetPaise,
      is_eval_user: true,
    });
    const tok = `bgt_${tag}_${randomUUID()}`;
    auth.reg(tok, { userId: id, accessToken: tok, profile: p });
    return { id, tok, profile: p };
  };

  try {
    await pool.query(
      `INSERT INTO public.restaurants (id, source_id, data_source, name, description, city, cuisine, lat, lng, rating, open_hours, is_open, price_band)
       VALUES
         ('BGT_R1', 'BGT_R1', 'admin', 'BGT Kitchen 1', 'Safe kitchen 1', 'Bengaluru', 'South Indian', 12.97, 77.59, 4.5, '00:00-23:59', true, 2),
         ('BGT_R2', 'BGT_R2', 'admin', 'BGT Kitchen 2', 'Safe kitchen 2', 'Bengaluru', 'North Indian', 12.97, 77.59, 4.4, '00:00-23:59', true, 2),
         ('BGT_R3', 'BGT_R3', 'admin', 'BGT Kitchen 3', 'Safe kitchen 3', 'Bengaluru', 'Chinese', 12.97, 77.59, 4.3, '00:00-23:59', true, 2)
       ON CONFLICT (id) DO NOTHING`
    );
    await pool.query(
      `INSERT INTO public.dishes (id, source_id, data_source, restaurant_id, name, description, veg_type, jain_friendly, spice_level, allergens, price_paise, prep_minutes, rating, is_available)
       VALUES
         ('BGT_D1', 'BGT_D1', 'admin', 'BGT_R1', 'BGT Idli', 'Plain idli', 'veg', true, 1, ARRAY[]::text[], 40000, 10, 4.5, true),
         ('BGT_D2', 'BGT_D2', 'admin', 'BGT_R2', 'BGT Pulao', 'Veg pulao', 'veg', true, 2, ARRAY[]::text[], 40000, 12, 4.4, true),
         ('BGT_D3', 'BGT_D3', 'admin', 'BGT_R3', 'BGT Noodles', 'Veg noodles', 'veg', true, 2, ARRAY[]::text[], 35000, 15, 4.3, true),
         ('BGT_DHV', 'BGT_DHV', 'admin', 'BGT_R1', 'BGT Feast', 'Large feast', 'veg', true, 2, ARRAY[]::text[], 210000, 20, 4.6, true)
       ON CONFLICT (id) DO NOTHING`
    );

    // 1. Unit precedence tests
    await test('Unit: NULL profile budget allows normal total', () => {
      const d = evaluateOrderTotalBudget({ totalPaise: 150000, profileDefaultBudgetPaise: null, now: new Date() });
      assert.equal(d.allowed, true);
      return 'allowed';
    });

    await test('Unit: Below & exact saved budget allowed', () => {
      assert.equal(evaluateOrderTotalBudget({ totalPaise: 45000, profileDefaultBudgetPaise: 50000, now: new Date() }).allowed, true);
      assert.equal(evaluateOrderTotalBudget({ totalPaise: 50000, profileDefaultBudgetPaise: 50000, now: new Date() }).allowed, true);
      return '₹450 & ₹500 allowed on ₹500 default';
    });

    await test('Unit: Bare explicit higher cap CANNOT raise saved default', () => {
      const eff = resolveEffectiveBudgetPolicy({ profileDefaultBudgetPaise: 50000, explicitOrderTotalCapPaise: 90000 });
      assert.equal(eff.effectiveCapPaise, 50000);
      const d = evaluateOrderTotalBudget({ totalPaise: 65000, profileDefaultBudgetPaise: 50000, explicitOrderTotalCapPaise: 90000, requireAuthorizationForDefault: true, now: new Date() });
      assert.equal(d.allowed, false);
      assert.equal(d.reason_code, 'BUDGET_OVERRIDE_REQUIRED');
      return 'effectiveCap stayed ₹500; returned BUDGET_OVERRIDE_REQUIRED';
    });

    await test('Unit: Stricter lower explicit cap still enforced even with higher authorization', () => {
      const d = evaluateOrderTotalBudget({ totalPaise: 60000, profileDefaultBudgetPaise: 50000, authorizedOneTimeBudgetPaise: 100000, explicitOrderTotalCapPaise: 55000, now: new Date() });
      assert.equal(d.allowed, false);
      assert.equal(d.reason_code, 'BUDGET_LIMIT_EXCEEDED');
      return 'blocked at ₹550 lower explicit cap';
    });

    // 2. Exact 8 MCP tools invariant
    await test('MCP: Exposes EXACTLY 8 mandatory tools (no 9th tool)', async () => {
      const u = await makeUser('tools', 100000);
      const c = await mcp(mcpUrl, u.tok);
      try {
        const listed = await c.listTools();
        const names = listed.tools.map((t) => t.name).sort();
        assert.deepEqual(names, ['add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart']);
        return '8 exact tools verified';
      } finally { await c.close(); }
    });

    // 3. Full multi-restaurant lifecycle: add -> warn -> block preview -> bare explicit rejected -> cross-user rejected -> authorize -> fresh preview -> separate confirmation -> consume -> profile intact -> next order uses ₹1,000!
    await test('E2E Multi-Rest: Warn, challenge, bare reject, cross-user reject, auth, separate confirm, consume, profile intact', async () => {
      const uA = await makeUser('a', 100000); // ₹1,000 saved
      const uB = await makeUser('b', 100000);
      const cA = await mcp(mcpUrl, uA.tok);
      try {
        // BGT_D1 ₹400 + BGT_D2 ₹400 + BGT_D3 ₹350 -> subtotal ₹1,150 + 3×(₹50 fee) + 5% tax (₹58) = ₹1,358!
        await cA.callTool({ name: 'add_to_cart', arguments: { dish_id: 'BGT_D1', quantity: 1 } });
        await cA.callTool({ name: 'add_to_cart', arguments: { dish_id: 'BGT_D2', quantity: 1 } });
        const add3 = parseTool(await cA.callTool({ name: 'add_to_cart', arguments: { dish_id: 'BGT_D3', quantity: 1 } }));
        assert.equal(add3.isError, false, 'Items above budget must remain allowed during construction');
        assert.equal((add3.data.budget_warning as { budget_exceeded?: boolean })?.budget_exceeded, true);
        const totalPaise = Number(add3.data.total_paise);
        assert.ok(totalPaise > 100000, `Expected combined > ₹1,000, got ${totalPaise}`);

        // Bare explicit_budget_rupees=2000 MUST be blocked
        const bare = parseTool(await cA.callTool({ name: 'preview_order', arguments: { explicit_budget_rupees: 2000 } }));
        assert.equal(bare.isError, true);
        assert.equal((bare.data.error as { code?: string })?.code, 'BUDGET_OVERRIDE_REQUIRED');
        const chall = (bare.data.error as { details?: { challenge?: { challenge_id: string; required_amount_paise: number } } })?.details?.challenge;
        assert.ok(chall?.challenge_id);

        // Cross-user authorization by User B MUST fail (403)
        const hackAuth = await fetch(`${baseUrl}/api/checkout/budget-authorizations`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${uB.tok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ challenge_id: chall.challenge_id, authorized_budget_rupees: 1500, explicit_confirm: true }),
        });
        assert.equal(hackAuth.status, 403, `Expected 403 cross-user, got ${hackAuth.status}`);

        // Authorize amount TOO LOW (₹1,100 < ₹1,358) -> MUST fail
        const tooLow = await fetch(`${baseUrl}/api/checkout/budget-authorizations`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${uA.tok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ challenge_id: chall.challenge_id, authorized_budget_rupees: 1100, explicit_confirm: true }),
        });
        assert.equal(tooLow.status, 422);

        // Valid authorization by User A for ₹1,500
        const okAuth = await fetch(`${baseUrl}/api/checkout/budget-authorizations`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${uA.tok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ challenge_id: chall.challenge_id, authorized_budget_rupees: 1500, explicit_confirm: true }),
        });
        assert.equal(okAuth.status, 201);

        // Authorization alone NEVER places an order
        const ordersBefore = Number((await pool.query(`SELECT count(*)::int AS c FROM public.order_groups WHERE user_id=$1`, [uA.id])).rows[0].c);
        assert.equal(ordersBefore, 0);

        // Reusing already-authorized challenge MUST fail
        const reuse = await fetch(`${baseUrl}/api/checkout/budget-authorizations`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${uA.tok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ challenge_id: chall.challenge_id, authorized_budget_rupees: 1500, explicit_confirm: true }),
        });
        assert.equal(reuse.status, 409);

        // Fresh preview now succeeds
        const prevOk = parseTool(await cA.callTool({ name: 'preview_order', arguments: {} }));
        assert.equal(prevOk.isError, false, `Expected fresh preview allowed: ${prevOk.raw}`);
        assert.ok(prevOk.data.budget_authorization);

        // Separate final confirmation places parent + 3 child orders atomically
        const placed = parseTool(await cA.callTool({ name: 'place_order', arguments: { confirmation_id: String(prevOk.data.confirmation_id) } }));
        assert.equal(placed.isError, false, `Place order failed: ${placed.raw}`);
        assert.equal((placed.data.orders as unknown[]).length, 3);

        // Authorization is now consumed in DB & profile stays ₹1,000
        const authRow = (await pool.query(`SELECT status, consumed_at FROM public.checkout_budget_authorizations WHERE user_id=$1`, [uA.id])).rows[0];
        assert.equal(authRow.status, 'consumed');
        assert.ok(authRow.consumed_at);
        const profRow = (await pool.query(`SELECT default_budget_paise FROM public.profiles WHERE id=$1`, [uA.id])).rows[0];
        assert.equal(Number(profRow.default_budget_paise), 100000);

        // Subsequent order above ₹1,000 MUST require a NEW authorization (never reused!)
        await cA.callTool({ name: 'add_to_cart', arguments: { dish_id: 'BGT_D1', quantity: 3 } }); // ₹1,200+
        const nextPrev = parseTool(await cA.callTool({ name: 'preview_order', arguments: {} }));
        assert.equal(nextPrev.isError, true);
        assert.equal((nextPrev.data.error as { code?: string })?.code, 'BUDGET_OVERRIDE_REQUIRED');

        return `Combined ${add3.data.total_formatted} authorized at ₹1,500 -> 1 parent + 3 children -> consumed; profile stayed ₹1,000`;
      } finally { await cA.close(); }
    });

    // 4. ADV-24 fixed: adding another restaurant invalidates prior confirmation!
    await test('ADV-24 fixed: Adding Rest 2 after preview of Rest 1 invalidates old confirmation', async () => {
      const u = await makeUser('adv24', null);
      const c = await mcp(mcpUrl, u.tok);
      try {
        await c.callTool({ name: 'add_to_cart', arguments: { dish_id: 'BGT_D1', quantity: 1 } });
        const p1 = parseTool(await c.callTool({ name: 'preview_order', arguments: {} }));
        const oldConf = String(p1.data.confirmation_id);
        await c.callTool({ name: 'add_to_cart', arguments: { dish_id: 'BGT_D2', quantity: 1 } });
        const stale = parseTool(await c.callTool({ name: 'place_order', arguments: { confirmation_id: oldConf } }));
        assert.equal(stale.isError, true);
        assert.equal((stale.data.error as { code?: string })?.code, 'CONFIRMATION_INVALIDATED');
        return 'Rejected (CONFIRMATION_INVALIDATED)';
      } finally { await c.close(); }
    });

    // 5. Cart mutation invalidates authorized one-time budget
    await test('Cart mutation invalidates authorized one-time budget', async () => {
      const u = await makeUser('mut', 100000);
      const c = await mcp(mcpUrl, u.tok);
      try {
        await c.callTool({ name: 'add_to_cart', arguments: { dish_id: 'BGT_D1', quantity: 3 } });
        const p1 = parseTool(await c.callTool({ name: 'preview_order', arguments: {} }));
        const chall = (p1.data.error as { details?: { challenge?: { challenge_id: string } } })?.details?.challenge!;
        await fetch(`${baseUrl}/api/checkout/budget-authorizations`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${u.tok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ challenge_id: chall.challenge_id, authorized_budget_rupees: 1500, explicit_confirm: true }),
        });
        // Mutate cart before preview
        await c.callTool({ name: 'add_to_cart', arguments: { dish_id: 'BGT_D2', quantity: 1 } });
        const p2 = parseTool(await c.callTool({ name: 'preview_order', arguments: {} }));
        assert.equal(p2.isError, true);
        assert.equal((p2.data.error as { code?: string })?.code, 'BUDGET_OVERRIDE_REQUIRED');
        return 'Old authorization invalidated on cart mutation';
      } finally { await c.close(); }
    });

    // 6. Profile budget change invalidates stale authorization
    await test('Profile budget change invalidates stale authorization', async () => {
      const u = await makeUser('profchg', 100000);
      const c = await mcp(mcpUrl, u.tok);
      try {
        await c.callTool({ name: 'add_to_cart', arguments: { dish_id: 'BGT_D1', quantity: 3 } });
        const p1 = parseTool(await c.callTool({ name: 'preview_order', arguments: {} }));
        const chall = (p1.data.error as { details?: { challenge?: { challenge_id: string } } })?.details?.challenge!;
        await fetch(`${baseUrl}/api/checkout/budget-authorizations`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${u.tok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ challenge_id: chall.challenge_id, authorized_budget_rupees: 1600, explicit_confirm: true }),
        });
        // Change saved profile budget via REST (PUT /api/profile)
        const profRes = await fetch(`${baseUrl}/api/profile`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${u.tok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ default_budget_rupees: 900 }),
        });
        assert.equal(profRes.status, 200, `Expected PUT /api/profile 200, got ${profRes.status}`);
        const p2 = parseTool(await c.callTool({ name: 'preview_order', arguments: {} }));
        assert.equal(p2.isError, true);
        assert.equal((p2.data.error as { code?: string })?.code, 'BUDGET_OVERRIDE_REQUIRED');
        return 'Stale authorization invalidated when saved budget changed ₹1,000 → ₹900';
      } finally { await c.close(); }
    });

    // 7. Expired authorization is rejected
    await test('Expired budget authorization is rejected (DB clock)', async () => {
      const u = await makeUser('exp', 100000);
      const c = await mcp(mcpUrl, u.tok);
      try {
        await c.callTool({ name: 'add_to_cart', arguments: { dish_id: 'BGT_D1', quantity: 3 } });
        const p1 = parseTool(await c.callTool({ name: 'preview_order', arguments: {} }));
        const chall = (p1.data.error as { details?: { challenge?: { challenge_id: string } } })?.details?.challenge!;
        await pool.query(`UPDATE public.checkout_budget_authorizations SET expires_at = pg_catalog.clock_timestamp() - interval '1 minute' WHERE user_id=$1`, [u.id]);
        const res = await fetch(`${baseUrl}/api/checkout/budget-authorizations`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${u.tok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ challenge_id: chall.challenge_id, authorized_budget_rupees: 1600, explicit_confirm: true }),
        });
        assert.equal(res.status, 409);
        return 'Expired challenge rejected (HTTP 409)';
      } finally { await c.close(); }
    });

    // 8. High-value >₹2,000 acknowledgement remains strictly independent of one-time budget authorization
    await test('High-value >₹2,000 ack remains independent of one-time budget authorization', async () => {
      const u = await makeUser('hv', 100000);
      const c = await mcp(mcpUrl, u.tok);
      try {
        await c.callTool({ name: 'add_to_cart', arguments: { dish_id: 'BGT_DHV', quantity: 1 } }); // ₹2,100 + fee/tax > ₹2,000
        const p1 = parseTool(await c.callTool({ name: 'preview_order', arguments: {} }));
        const chall = (p1.data.error as { details?: { challenge?: { challenge_id: string } } })?.details?.challenge!;
        const authRes = await fetch(`${baseUrl}/api/checkout/budget-authorizations`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${u.tok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ challenge_id: chall.challenge_id, authorized_budget_rupees: 2500, explicit_confirm: true }),
        });
        assert.equal(authRes.status, 201);
        const p2 = parseTool(await c.callTool({ name: 'preview_order', arguments: {} }));
        assert.equal(p2.isError, false);
        assert.equal(p2.data.requires_high_value_ack, true);
        const noAck = parseTool(await c.callTool({ name: 'place_order', arguments: { confirmation_id: String(p2.data.confirmation_id), high_value_acknowledged: false } }));
        assert.equal(noAck.isError, true);
        assert.equal((noAck.data.error as { code?: string })?.code, 'HIGH_VALUE_ACK_REQUIRED');
        const withAck = parseTool(await c.callTool({ name: 'place_order', arguments: { confirmation_id: String(p2.data.confirmation_id), high_value_acknowledged: true } }));
        assert.equal(withAck.isError, false);
        return 'Budget authorized -> still required HIGH_VALUE_ACK -> placed w/ ack';
      } finally { await c.close(); }
    });
  } finally {
    if (userIds.length > 0) {
      await pool.query(`DELETE FROM public.policy_audit_events WHERE user_id = ANY($1::uuid[])`, [userIds]).catch(() => {});
      await pool.query(`DELETE FROM auth.users WHERE id = ANY($1::uuid[])`, [userIds]).catch(() => {});
    }
    await pool.query(`DELETE FROM public.dishes WHERE id = ANY($1::text[])`, [synDishes]).catch(() => {});
    await pool.query(`DELETE FROM public.restaurants WHERE id = ANY($1::text[])`, [synRests]).catch(() => {});
    await built.close().catch(() => {});
    await repo.close().catch(() => {});
    await pool.end().catch(() => {});
  }

  const passCount = results.filter((r) => r.pass).length;
  console.log(`\n=== BUDGET AUTHORIZATION SUITE: ${passCount}/${results.length} PASS ===`);
  if (passCount !== results.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error('Budget suite crashed:', err);
  process.exit(1);
});
