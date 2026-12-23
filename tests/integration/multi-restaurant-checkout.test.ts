import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import pg from 'pg';
import type { OrderGroupView, OrderView } from '@twiggy/contracts';
import { PgCommerceRepository } from '../../packages/database/src/pgRepository.js';
import {
  CommerceService,
  computeOrderGroupStatus,
  createFixedClock,
} from '../../packages/domain/src/index.js';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
// Deterministic 20:00 IST on the current UTC date so expires_at stays aligned with live PG now()
const _todayIstPeak = new Date();
_todayIstPeak.setUTCHours(14, 30, 0, 0);
const FIXED_CLOCK = createFixedClock(_todayIstPeak.toISOString());

describe('Multi-Restaurant Basket & Combined Checkout (Real PostgreSQL 16)', () => {
  let pool: pg.Pool;
  let repo: PgCommerceRepository;
  let commerce: CommerceService;
  let userAId: string;
  let userBId: string;
  let userAAuth: { userId: string; accessToken: string; profile: Awaited<ReturnType<PgCommerceRepository['upsertProfile']>> };
  let userBAuth: { userId: string; accessToken: string; profile: Awaited<ReturnType<PgCommerceRepository['upsertProfile']>> };

  // Real dataset dishes discovered dynamically from 3 distinct open Bengaluru restaurants
  let restDishes: Array<{ restId: string; restName: string; dishId: string; dishName: string; pricePaise: number }> = [];
  let hydDishId = '';
  let peanutDishId = '';
  let closedRestDishId = '';

  before(async () => {
    pool = new pg.Pool({ connectionString: DB_URL, max: 6 });
    repo = new PgCommerceRepository(DB_URL);
    commerce = new CommerceService(repo, { clock: FIXED_CLOCK, simulatorIntervalSeconds: 30 });

    // Pick 3 distinct open Bengaluru restaurants with safe veg allergen-free dishes (using 20:00 IST hours)
    const openRests = await pool.query(
      `SELECT r.id, r.name, d.id AS dish_id, d.name AS dish_name, d.price_paise
       FROM public.restaurants r
       JOIN LATERAL (
         SELECT id, name, price_paise FROM public.dishes
         WHERE restaurant_id = r.id AND is_available = true AND veg_type = 'veg'
           AND COALESCE(array_length(allergens, 1), 0) = 0
           AND price_paise BETWEEN 15000 AND 40000
         ORDER BY price_paise DESC LIMIT 1
       ) d ON true
       WHERE r.city = 'Bengaluru' AND r.is_open = true
       ORDER BY r.id ASC
       LIMIT 10`
    );

    const { evaluateRestaurantHours } = await import('../../packages/domain/src/hours.js');
    for (const row of openRests.rows) {
      const rest = await repo.getRestaurantById(String(row.id));
      if (rest && evaluateRestaurantHours(rest, { now: FIXED_CLOCK.now() }).accepts_orders) {
        restDishes.push({
          restId: String(row.id),
          restName: String(row.name),
          dishId: String(row.dish_id),
          dishName: String(row.dish_name),
          pricePaise: Number(row.price_paise),
        });
      }
      if (restDishes.length === 3) break;
    }
    assert.equal(restDishes.length, 3, 'Need 3 distinct open Bengaluru restaurants with safe veg dishes');

    const hyd = await pool.query(
      `SELECT d.id FROM public.dishes d JOIN public.restaurants r ON r.id = d.restaurant_id
       WHERE r.city = 'Hyderabad' AND r.is_open = true AND d.is_available = true AND d.veg_type = 'veg'
         AND COALESCE(array_length(d.allergens, 1), 0) = 0 LIMIT 1`
    );
    hydDishId = String(hyd.rows[0].id);

    const peanut = await pool.query(
      `SELECT d.id FROM public.dishes d JOIN public.restaurants r ON r.id = d.restaurant_id
       WHERE r.city = 'Bengaluru' AND r.is_open = true AND d.is_available = true AND d.veg_type = 'veg'
         AND 'peanut' = ANY(d.allergens) LIMIT 1`
    );
    peanutDishId = String(peanut.rows[0].id);

    const closed = await pool.query(
      `SELECT d.id FROM public.dishes d JOIN public.restaurants r ON r.id = d.restaurant_id
       WHERE r.city = 'Bengaluru' AND r.is_open = false AND d.is_available = true LIMIT 1`
    );
    closedRestDishId = String(closed.rows[0].id);

    userAId = randomUUID();
    userBId = randomUUID();
    await pool.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2), ($3, $4)`, [
      userAId,
      `multi-a-${userAId.slice(0, 8)}@example.invalid`,
      userBId,
      `multi-b-${userBId.slice(0, 8)}@example.invalid`,
    ]);

    const profileA = await repo.upsertProfile({
      id: userAId,
      full_name: 'Multi User A',
      city: 'Bengaluru',
      delivery_address: 'Indiranagar, Bengaluru',
      delivery_lat: 12.9716,
      delivery_lng: 77.5946,
      diet: 'veg',
      diet_enforcement_mode: 'strict',
      allergens: ['peanut'],
      default_budget_paise: null,
      is_eval_user: true,
    });
    const profileB = await repo.upsertProfile({
      id: userBId,
      full_name: 'Multi User B',
      city: 'Bengaluru',
      delivery_address: 'Koramangala, Bengaluru',
      delivery_lat: 12.9352,
      delivery_lng: 77.6245,
      diet: 'nonveg',
      diet_enforcement_mode: 'strict',
      allergens: [],
      default_budget_paise: null,
      is_eval_user: true,
    });
    userAAuth = { userId: userAId, accessToken: 'test-token-a', profile: profileA };
    userBAuth = { userId: userBId, accessToken: 'test-token-b', profile: profileB };
  });

  after(async () => {
    if (userAId && userBId) {
      await pool.query(`DELETE FROM auth.users WHERE id IN ($1, $2)`, [userAId, userBId]).catch(() => {});
    }
    await repo.close().catch(() => {});
    await pool.end().catch(() => {});
  });

  it('adds items from 3 different restaurants into ONE basket, previews subset/all, removes a group, and enforces invalidation', async () => {
    await commerce.clearCart(userAAuth);

    await commerce.addToCart(userAAuth, { dish_id: restDishes[0]!.dishId, quantity: 1, replace_cart: false });
    await commerce.addToCart(userAAuth, { dish_id: restDishes[1]!.dishId, quantity: 2, replace_cart: false });
    const basket = await commerce.addToCart(userAAuth, { dish_id: restDishes[2]!.dishId, quantity: 1, replace_cart: false });

    assert.equal(basket.restaurant_count, 3);
    assert.equal(basket.groups?.length, 3);
    assert.equal(basket.item_count, 4);
    const expectedTotal =
      restDishes[0]!.pricePaise * 1 + restDishes[1]!.pricePaise * 2 + restDishes[2]!.pricePaise * 1;
    assert.equal(basket.total_paise, expectedTotal);

    // Subset preview for only 2 restaurants
    const subsetPreview = await commerce.previewOrder(userAAuth, {
      restaurant_ids: [restDishes[0]!.restId, restDishes[1]!.restId],
    });
    assert.equal(subsetPreview.restaurant_count, 2);
    assert.equal(subsetPreview.is_multi_restaurant, true);
    assert.ok(subsetPreview.separate_delivery_notice);

    // Aggregate budget enforced across combined total
    await assert.rejects(
      () => commerce.previewOrder(userAAuth, { explicit_budget_rupees: 100 }),
      (err: { code?: string }) => err.code === 'BUDGET_LIMIT_EXCEEDED'
    );

    // Mutate restaurant #1 cart -> MUST invalidate subsetPreview confirmation!
    await commerce.addToCart(userAAuth, { dish_id: restDishes[0]!.dishId, quantity: 1, replace_cart: false });
    await assert.rejects(
      () => commerce.placeOrder(userAAuth, { confirmation_id: subsetPreview.confirmation_id, high_value_acknowledged: false }),
      (err: { code?: string }) => err.code === 'CONFIRMATION_INVALIDATED'
    );

    // Remove restaurant #3 group without touching #1 or #2
    const afterRemove = await commerce.clearRestaurantCart(userAAuth, restDishes[2]!.restId);
    assert.equal(afterRemove.restaurant_count, 2);
    assert.ok(!afterRemove.groups?.some((g) => g.restaurant.id === restDishes[2]!.restId));

    // Clear entire basket
    const cleared = await commerce.clearCart(userAAuth);
    assert.equal(cleared.item_count, 0);
    assert.equal(cleared.restaurant_count, 0);
  });

  it('blocks closed restaurant, peanut allergen, and cross-city delivery in multi-restaurant checkout', async () => {
    await commerce.clearCart(userAAuth);
    await assert.rejects(
      () => commerce.addToCart(userAAuth, { dish_id: peanutDishId, quantity: 1, replace_cart: false }),
      (err: { code?: string }) => err.code === 'ALLERGEN_CONFLICT'
    );
    await assert.rejects(
      () => commerce.addToCart(userAAuth, { dish_id: closedRestDishId, quantity: 1, replace_cart: false }),
      (err: { code?: string }) => err.code === 'RESTAURANT_CLOSED'
    );

    // Cross-city dish may exist in discovery/basket warning, but preview MUST reject unsupported cross-city delivery
    await commerce.addToCart(userAAuth, { dish_id: hydDishId, quantity: 1, replace_cart: false });
    await assert.rejects(
      () => commerce.previewOrder(userAAuth, {}),
      (err: { code?: string }) => err.code === 'CROSS_CITY_DELIVERY_UNSUPPORTED'
    );
    await commerce.clearCart(userAAuth);
  });

  it('enforces >₹2,000 ack on COMBINED total, prevents concurrent duplicates, rolls back on mid-tx change, and supports independent/group tracking & cancel', async () => {
    await commerce.clearCart(userAAuth);

    // Ensure combined total exceeds ₹2,000 even though EACH individual restaurant is under ₹2,000
    for (const r of restDishes) {
      const qty = Math.max(1, Math.ceil(75000 / r.pricePaise)); // ~₹750–₹950 per kitchen (<₹2,000 each!)
      await commerce.addToCart(userAAuth, { dish_id: r.dishId, quantity: qty, replace_cart: false });
    }
    const basket = await commerce.viewCart(userAAuth);
    assert.equal(basket.restaurant_count, 3);
    assert.ok(basket.groups!.every((g) => g.total_paise <= 200000), 'Each restaurant should be <= ₹2,000');
    assert.ok(basket.total_paise > 200000, `Combined total should exceed ₹2,000, got ${basket.total_paise}`);
    assert.equal(basket.requires_high_value_ack, true);

    const preview = await commerce.previewOrder(userAAuth, {});
    assert.equal(preview.requires_high_value_ack, true);

    // Missing high_value_acknowledged -> HIGH_VALUE_ACK_REQUIRED WITHOUT consuming confirmation!
    await assert.rejects(
      () => commerce.placeOrder(userAAuth, { confirmation_id: preview.confirmation_id, high_value_acknowledged: false }),
      (err: { code?: string }) => err.code === 'HIGH_VALUE_ACK_REQUIRED'
    );

    // Cross-user attempt with User A's confirmation MUST fail!
    await assert.rejects(
      () => commerce.placeOrder(userBAuth, { confirmation_id: preview.confirmation_id, high_value_acknowledged: true }),
      (err: { code?: string }) => err.code === 'CONFIRMATION_FORBIDDEN'
    );

    // Concurrent duplicate place_order calls -> EXACTLY 1 winner, 1 CONFIRMATION_ALREADY_USED!
    const [r1, r2] = await Promise.allSettled([
      commerce.placeOrder(userAAuth, { confirmation_id: preview.confirmation_id, high_value_acknowledged: true }),
      commerce.placeOrder(userAAuth, { confirmation_id: preview.confirmation_id, high_value_acknowledged: true }),
    ]);
    const winners = [r1, r2].filter((r): r is PromiseFulfilledResult<OrderGroupView> => r.status === 'fulfilled');
    const losers = [r1, r2].filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    assert.equal(winners.length, 1, 'Exactly one concurrent checkout must succeed');
    assert.equal(losers.length, 1, 'Duplicate concurrent checkout must fail');

    const group = winners[0]!.value;
    assert.equal(group.is_group, true);
    assert.equal(group.restaurant_count, 3);
    assert.equal(group.orders.length, 3);

    // Verify each child order belongs to its own distinct restaurant & has its own items
    const childRestIds = new Set(group.orders.map((o) => o.restaurant_id));
    assert.equal(childRestIds.size, 3);
    assert.ok(group.orders.every((o) => o.order_group_id === group.id && o.items.length === 1));

    // Cross-user isolation on parent group & child order
    await assert.rejects(
      () => commerce.trackOrderOrGroup(userBAuth, { order_id: group.id }),
      (err: { code?: string }) => err.code === 'ORDER_FORBIDDEN'
    );
    await assert.rejects(
      () => commerce.cancelOrderOrGroup(userBAuth, { order_id: group.id }),
      (err: { code?: string }) => err.code === 'ORDER_FORBIDDEN'
    );

    // Partial cancellation safeguard: advance child #0 past ACCEPTED (to PREPARING)
    await pool.query(`UPDATE public.orders SET status = 'PREPARING' WHERE id = $1`, [group.orders[0]!.id]);
    const trackedPartial = (await commerce.trackOrderOrGroup(userAAuth, { order_id: group.id })) as OrderGroupView;
    assert.equal(trackedPartial.status, 'PARTIALLY_PREPARING');
    assert.equal(trackedPartial.partially_cancellable, true);

    await assert.rejects(
      () => commerce.cancelOrderOrGroup(userAAuth, { order_id: group.id }),
      (err: { code?: string }) => err.code === 'PARTIAL_CANCELLATION_CONFIRMATION_REQUIRED'
    );

    // Verify child #1 was NOT silently cancelled!
    const child1 = (await commerce.trackOrderOrGroup(userAAuth, { order_id: group.orders[1]!.id })) as OrderView;
    assert.equal(child1.status, 'PLACED');

    // Cancel child #1 individually -> parent updates to PARTIALLY_CANCELLED
    await commerce.cancelOrder(userAAuth, { order_id: child1.id, reason: 'Changed mind on kitchen 2' });
    const afterChildCancel = (await commerce.trackOrderOrGroup(userAAuth, { order_id: group.id })) as OrderGroupView;
    assert.equal(afterChildCancel.status, 'PARTIALLY_CANCELLED');
  });

  it('rolls back ENTIRE parent + child orders if restaurant #2 dish becomes unavailable before placement', async () => {
    await commerce.clearCart(userAAuth);
    await commerce.addToCart(userAAuth, { dish_id: restDishes[0]!.dishId, quantity: 1, replace_cart: false });
    await commerce.addToCart(userAAuth, { dish_id: restDishes[1]!.dishId, quantity: 1, replace_cart: false });
    const preview = await commerce.previewOrder(userAAuth, {});

    const beforeGroups = await pool.query(`SELECT count(*)::int AS c FROM public.order_groups WHERE user_id = $1`, [userAId]);
    const beforeOrders = await pool.query(`SELECT count(*)::int AS c FROM public.orders WHERE user_id = $1`, [userAId]);

    // Flip dish #2 unavailable AFTER preview, then attempt place_order -> restore in finally!
    await pool.query(`UPDATE public.dishes SET is_available = false WHERE id = $1`, [restDishes[1]!.dishId]);
    try {
      await assert.rejects(
        () => commerce.placeOrder(userAAuth, { confirmation_id: preview.confirmation_id, high_value_acknowledged: false }),
        (err: { code?: string }) => err.code === 'DISH_UNAVAILABLE'
      );
    } finally {
      await pool.query(`UPDATE public.dishes SET is_available = true WHERE id = $1`, [restDishes[1]!.dishId]);
    }

    const afterGroups = await pool.query(`SELECT count(*)::int AS c FROM public.order_groups WHERE user_id = $1`, [userAId]);
    const afterOrders = await pool.query(`SELECT count(*)::int AS c FROM public.orders WHERE user_id = $1`, [userAId]);
    assert.equal(afterGroups.rows[0].c, beforeGroups.rows[0].c, 'No parent order_group should persist after rollback');
    assert.equal(afterOrders.rows[0].c, beforeOrders.rows[0].c, 'No partial child order should persist after rollback');
    await commerce.clearCart(userAAuth);
  });

  it('cancels an entire eligible multi-restaurant checkout atomically & verifies single-restaurant backward compat', async () => {
    await commerce.clearCart(userAAuth);
    await commerce.addToCart(userAAuth, { dish_id: restDishes[0]!.dishId, quantity: 1, replace_cart: false });
    await commerce.addToCart(userAAuth, { dish_id: restDishes[1]!.dishId, quantity: 1, replace_cart: false });
    const preview = await commerce.previewOrder(userAAuth, {});
    const placed = (await commerce.placeOrder(userAAuth, {
      confirmation_id: preview.confirmation_id,
      high_value_acknowledged: false,
    })) as OrderGroupView;

    const cancelled = (await commerce.cancelOrderOrGroup(userAAuth, {
      order_id: placed.id,
      reason: 'Cancel full checkout',
    })) as OrderGroupView;
    assert.equal(cancelled.status, 'CANCELLED');
    assert.ok(cancelled.orders.every((o) => o.status === 'CANCELLED'));

    // Single-restaurant checkout backward compatibility
    await commerce.addToCart(userAAuth, { dish_id: restDishes[0]!.dishId, quantity: 1, replace_cart: false });
    const singlePrev = await commerce.previewOrder(userAAuth, {});
    assert.equal(singlePrev.is_multi_restaurant, false);
    const singlePlaced = (await commerce.placeOrder(userAAuth, {
      confirmation_id: singlePrev.confirmation_id,
      high_value_acknowledged: false,
    })) as OrderView;
    assert.equal(singlePlaced.restaurant_id, restDishes[0]!.restId);
    assert.ok(singlePlaced.order_group_id);

    // Pure status aggregation helper checks
    assert.equal(computeOrderGroupStatus(['PLACED', 'PLACED']), 'PLACED');
    assert.equal(computeOrderGroupStatus(['ACCEPTED', 'PLACED']), 'PARTIALLY_ACCEPTED');
    assert.equal(computeOrderGroupStatus(['PREPARING', 'OUT_FOR_DELIVERY']), 'PARTIALLY_OUT_FOR_DELIVERY');
    assert.equal(computeOrderGroupStatus(['DELIVERED', 'DELIVERED']), 'DELIVERED');
    assert.equal(computeOrderGroupStatus(['DELIVERED', 'CANCELLED']), 'PARTIALLY_DELIVERED');
    assert.equal(computeOrderGroupStatus(['CANCELLED', 'CANCELLED']), 'CANCELLED');
  });
});
