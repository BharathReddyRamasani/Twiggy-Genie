import type {
  Dish,
  OrderStatusEventView,
  Profile,
  Restaurant,
  ToolTraceEvent,
  UserPreference,
} from '@twiggy/contracts';
import {
  DomainError,
  type CancelOrderGroupRpcResult,
  type CancelOrderRpcResult,
  type CheckoutConfirmationCartRef,
  type CommerceRepository,
  type DishFilter,
  type PlaceOrderGroupRpcResult,
  type PlaceOrderRpcResult,
  type RestaurantFilter,
  type StoredBudgetAuthorization,
  type StoredCart,
  type StoredCartItem,
  type StoredCheckoutConfirmation,
  type StoredConfirmation,
  type StoredConversation,
  type StoredMessage,
  type StoredOrder,
  type StoredOrderGroup,
  type StoredOrderItem,
} from '@twiggy/domain';
import pg from 'pg';

const { Pool } = pg;

function mapProfile(row: Record<string, unknown>): Profile {
  return {
    id: String(row.id),
    full_name: String(row.full_name ?? ''),
    city: String(row.city),
    delivery_address: String(row.delivery_address ?? ''),
    delivery_lat: row.delivery_lat === null || row.delivery_lat === undefined ? null : Number(row.delivery_lat),
    delivery_lng: row.delivery_lng === null || row.delivery_lng === undefined ? null : Number(row.delivery_lng),
    diet: row.diet as Profile['diet'],
    diet_enforcement_mode: (row.diet_enforcement_mode as Profile['diet_enforcement_mode']) ?? 'strict',
    allergens: Array.isArray(row.allergens) ? row.allergens.map(String) : [],
    default_budget_paise:
      row.default_budget_paise === null || row.default_budget_paise === undefined
        ? null
        : Number(row.default_budget_paise),
    policy_version:
      row.policy_version === null || row.policy_version === undefined
        ? 1
        : Number(row.policy_version),
    is_eval_user: Boolean(row.is_eval_user),
    created_at: row.created_at ? new Date(String(row.created_at)).toISOString() : undefined,
    updated_at: row.updated_at ? new Date(String(row.updated_at)).toISOString() : undefined,
  };
}

function mapRestaurant(row: Record<string, unknown>): Restaurant {
  return {
    id: String(row.id),
    source_id: String(row.source_id),
    data_source: (row.data_source as Restaurant['data_source']) ?? 'challenge_dataset',
    name: String(row.name),
    description: String(row.description ?? ''),
    city: String(row.city),
    cuisine: String(row.cuisine),
    lat: row.lat === null || row.lat === undefined ? null : Number(row.lat),
    lng: row.lng === null || row.lng === undefined ? null : Number(row.lng),
    rating: row.rating === null || row.rating === undefined ? null : Number(row.rating),
    open_hours: String(row.open_hours ?? ''),
    is_open: Boolean(row.is_open),
    price_band: row.price_band === null || row.price_band === undefined ? null : Number(row.price_band),
  };
}

function mapDish(row: Record<string, unknown>): Dish {
  return {
    id: String(row.id),
    source_id: String(row.source_id),
    data_source: (row.data_source as Dish['data_source']) ?? 'challenge_dataset',
    restaurant_id: String(row.restaurant_id),
    name: String(row.name),
    description: row.description === null || row.description === undefined ? null : String(row.description),
    veg_type: (row.veg_type as Dish['veg_type']) ?? null,
    jain_friendly:
      row.jain_friendly === null || row.jain_friendly === undefined ? null : Boolean(row.jain_friendly),
    spice_level:
      row.spice_level === null || row.spice_level === undefined ? null : Number(row.spice_level),
    allergens: row.allergens === null || row.allergens === undefined
      ? null
      : Array.isArray(row.allergens)
        ? row.allergens.map(String)
        : null,
    price_paise: Number(row.price_paise),
    prep_minutes: Number(row.prep_minutes),
    rating: row.rating === null || row.rating === undefined ? null : Number(row.rating),
    is_available: Boolean(row.is_available),
  };
}

function mapCart(row: Record<string, unknown>): StoredCart {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    restaurant_id: row.restaurant_id ? String(row.restaurant_id) : null,
    status: row.status as StoredCart['status'],
    cart_version: Number(row.cart_version),
    subtotal_paise: Number(row.subtotal_paise),
    delivery_fee_paise: Number(row.delivery_fee_paise),
    tax_paise: Number(row.tax_paise),
    total_paise: Number(row.total_paise),
  };
}

function mapCartItem(row: Record<string, unknown>): StoredCartItem {
  return {
    id: String(row.id),
    cart_id: String(row.cart_id),
    dish_id: String(row.dish_id),
    quantity: Number(row.quantity),
    unit_price_paise: Number(row.unit_price_paise),
    notes: row.notes === null || row.notes === undefined ? null : String(row.notes),
  };
}

function mapOrder(row: Record<string, unknown>): StoredOrder {
  return {
    id: String(row.id),
    order_group_id: row.order_group_id ? String(row.order_group_id) : null,
    user_id: String(row.user_id),
    restaurant_id: String(row.restaurant_id),
    restaurant_name_snapshot: String(row.restaurant_name_snapshot),
    status: row.status as StoredOrder['status'],
    subtotal_paise: Number(row.subtotal_paise),
    delivery_fee_paise: Number(row.delivery_fee_paise),
    tax_paise: Number(row.tax_paise),
    total_paise: Number(row.total_paise),
    delivery_address_snapshot: String(row.delivery_address_snapshot ?? ''),
    delivery_city_snapshot: String(row.delivery_city_snapshot ?? ''),
    eta_minutes: Number(row.eta_minutes),
    eta_is_approximate: Boolean(row.eta_is_approximate),
    cancellation_reason: row.cancellation_reason ? String(row.cancellation_reason) : null,
    next_transition_at: row.next_transition_at ? new Date(String(row.next_transition_at)).toISOString() : null,
    placed_at: new Date(String(row.placed_at)).toISOString(),
    updated_at: new Date(String(row.updated_at)).toISOString(),
  };
}

function mapOrderGroup(row: Record<string, unknown>): StoredOrderGroup {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    status: row.status as StoredOrderGroup['status'],
    restaurant_count: Number(row.restaurant_count),
    item_count: Number(row.item_count),
    subtotal_paise: Number(row.subtotal_paise),
    delivery_fee_paise: Number(row.delivery_fee_paise),
    tax_paise: Number(row.tax_paise),
    total_paise: Number(row.total_paise),
    currency: String(row.currency ?? 'INR'),
    delivery_address_snapshot: String(row.delivery_address_snapshot ?? ''),
    delivery_city_snapshot: String(row.delivery_city_snapshot ?? ''),
    metadata: (row.metadata as Record<string, unknown>) ?? {},
    placed_at: new Date(String(row.placed_at)).toISOString(),
    updated_at: new Date(String(row.updated_at)).toISOString(),
  };
}

function mapBudgetAuth(row: Record<string, unknown>): StoredBudgetAuthorization {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    token_hash: String(row.token_hash),
    basket_fingerprint: String(row.basket_fingerprint),
    cart_ids: Array.isArray(row.cart_ids) ? row.cart_ids.map(String) : [],
    profile_budget_paise_snapshot:
      row.profile_budget_paise_snapshot === null || row.profile_budget_paise_snapshot === undefined
        ? null
        : Number(row.profile_budget_paise_snapshot),
    required_amount_paise: Number(row.required_amount_paise),
    authorized_budget_paise:
      row.authorized_budget_paise === null || row.authorized_budget_paise === undefined
        ? null
        : Number(row.authorized_budget_paise),
    currency: String(row.currency ?? 'INR'),
    status: row.status as StoredBudgetAuthorization['status'],
    authorization_source: (row.authorization_source as StoredBudgetAuthorization['authorization_source']) ?? null,
    conversation_id: row.conversation_id ? String(row.conversation_id) : null,
    expires_at: new Date(String(row.expires_at)).toISOString(),
    authorized_at: row.authorized_at ? new Date(String(row.authorized_at)).toISOString() : null,
    consumed_at: row.consumed_at ? new Date(String(row.consumed_at)).toISOString() : null,
    invalidated_at: row.invalidated_at ? new Date(String(row.invalidated_at)).toISOString() : null,
    order_group_id: row.order_group_id ? String(row.order_group_id) : null,
  };
}

function mapCheckoutConfirmation(row: Record<string, unknown>): StoredCheckoutConfirmation {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    token_hash: String(row.token_hash),
    cart_ids: Array.isArray(row.cart_ids) ? row.cart_ids.map(String) : [],
    cart_refs: (row.cart_refs as CheckoutConfirmationCartRef[]) ?? [],
    subtotal_paise: Number(row.subtotal_paise),
    delivery_fee_paise: Number(row.delivery_fee_paise),
    tax_paise: Number(row.tax_paise),
    total_paise: Number(row.total_paise),
    delivery_address_snapshot: String(row.delivery_address_snapshot ?? ''),
    delivery_city_snapshot: String(row.delivery_city_snapshot ?? ''),
    requires_high_value_ack: Boolean(row.requires_high_value_ack),
    high_value_acknowledged: Boolean(row.high_value_acknowledged),
    budget_authorization_id: row.budget_authorization_id ? String(row.budget_authorization_id) : null,
    profile_policy_version:
      row.profile_policy_version === null || row.profile_policy_version === undefined
        ? null
        : Number(row.profile_policy_version),
    basket_revision: row.basket_revision ? String(row.basket_revision) : null,
    expires_at: new Date(String(row.expires_at)).toISOString(),
    consumed_at: row.consumed_at ? new Date(String(row.consumed_at)).toISOString() : null,
    invalidated_at: row.invalidated_at ? new Date(String(row.invalidated_at)).toISOString() : null,
    order_group_id: row.order_group_id ? String(row.order_group_id) : null,
  };
}

function mapConfirmation(row: Record<string, unknown>): StoredConfirmation {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    cart_id: String(row.cart_id),
    cart_version: Number(row.cart_version),
    restaurant_id: String(row.restaurant_id),
    token_hash: String(row.token_hash),
    cart_snapshot: row.cart_snapshot as StoredConfirmation['cart_snapshot'],
    subtotal_paise: Number(row.subtotal_paise),
    delivery_fee_paise: Number(row.delivery_fee_paise),
    tax_paise: Number(row.tax_paise),
    total_paise: Number(row.total_paise),
    eta_minutes: Number(row.eta_minutes),
    eta_is_approximate: Boolean(row.eta_is_approximate),
    delivery_address_snapshot: String(row.delivery_address_snapshot ?? ''),
    delivery_city_snapshot: String(row.delivery_city_snapshot ?? ''),
    requires_high_value_ack: Boolean(row.requires_high_value_ack),
    high_value_acknowledged: Boolean(row.high_value_acknowledged),
    expires_at: new Date(String(row.expires_at)).toISOString(),
    consumed_at: row.consumed_at ? new Date(String(row.consumed_at)).toISOString() : null,
    invalidated_at: row.invalidated_at ? new Date(String(row.invalidated_at)).toISOString() : null,
    order_id: row.order_id ? String(row.order_id) : null,
  };
}

function mapConversation(row: Record<string, unknown>): StoredConversation {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    title: String(row.title),
    agent_state: row.agent_state as StoredConversation['agent_state'],
    pending_confirmation_id: row.pending_confirmation_id ? String(row.pending_confirmation_id) : null,
    pending_confirmation_expires_at: row.pending_confirmation_expires_at
      ? new Date(String(row.pending_confirmation_expires_at)).toISOString()
      : null,
    pending_preview_snapshot: (row.pending_preview_snapshot as Record<string, unknown> | null) ?? null,
    created_at: new Date(String(row.created_at)).toISOString(),
    updated_at: new Date(String(row.updated_at)).toISOString(),
  };
}

export class PgCommerceRepository implements CommerceRepository {
  public readonly pool: pg.Pool;

  constructor(databaseUrl: string, pool?: pg.Pool) {
    this.pool = pool ?? new Pool({ connectionString: databaseUrl, max: 15 });
  }

  public async close(): Promise<void> {
    await this.pool.end();
  }

  public async getProfile(userId: string): Promise<Profile | null> {
    const res = await this.pool.query('SELECT * FROM public.profiles WHERE id = $1', [userId]);
    return res.rows[0] ? mapProfile(res.rows[0]) : null;
  }

  public async upsertProfile(input: Parameters<CommerceRepository['upsertProfile']>[0]): Promise<Profile> {
    const res = await this.pool.query(
      `INSERT INTO public.profiles
         (id, full_name, city, delivery_address, delivery_lat, delivery_lng, diet, diet_enforcement_mode, allergens, default_budget_paise, is_eval_user)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::text[], $10, $11)
       ON CONFLICT (id) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         city = EXCLUDED.city,
         delivery_address = EXCLUDED.delivery_address,
         delivery_lat = EXCLUDED.delivery_lat,
         delivery_lng = EXCLUDED.delivery_lng,
         diet = EXCLUDED.diet,
         diet_enforcement_mode = EXCLUDED.diet_enforcement_mode,
         allergens = EXCLUDED.allergens,
         default_budget_paise = EXCLUDED.default_budget_paise,
         is_eval_user = EXCLUDED.is_eval_user
       RETURNING *`,
      [
        input.id,
        input.full_name,
        input.city,
        input.delivery_address,
        input.delivery_lat,
        input.delivery_lng,
        input.diet,
        input.diet_enforcement_mode ?? 'strict',
        input.allergens,
        input.default_budget_paise,
        input.is_eval_user ?? false,
      ]
    );
    return mapProfile(res.rows[0]);
  }

  public async listRestaurants(filter: RestaurantFilter): Promise<Restaurant[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filter.city) {
      params.push(filter.city);
      clauses.push(`lower(city) = lower($${params.length})`);
    }
    if (filter.cuisine) {
      params.push(`%${filter.cuisine}%`);
      clauses.push(`cuisine ILIKE $${params.length}`);
    }
    if (filter.minRating !== undefined) {
      params.push(filter.minRating);
      clauses.push(`rating >= $${params.length}`);
    }
    if (filter.includeClosed === false) {
      clauses.push(`is_open = true`);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(filter.limit ?? 120);
    const limitParam = params.length;
    params.push(filter.offset ?? 0);
    const offsetParam = params.length;

    const res = await this.pool.query(
      `SELECT * FROM public.restaurants ${where} ORDER BY is_open DESC, rating DESC NULLS LAST, id ASC LIMIT $${limitParam} OFFSET $${offsetParam}`,
      params
    );
    return res.rows.map(mapRestaurant);
  }

  public async getRestaurantById(id: string): Promise<Restaurant | null> {
    const res = await this.pool.query('SELECT * FROM public.restaurants WHERE id = $1', [id]);
    return res.rows[0] ? mapRestaurant(res.rows[0]) : null;
  }

  public async listDishesByRestaurants(filter: DishFilter): Promise<Dish[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filter.restaurantIds) {
      if (filter.restaurantIds.length === 0) return [];
      params.push(filter.restaurantIds);
      clauses.push(`restaurant_id = ANY($${params.length}::text[])`);
    }
    if (filter.availableOnly) {
      clauses.push(`is_available = true`);
    }
    if (filter.maxPricePaise !== undefined) {
      params.push(filter.maxPricePaise);
      clauses.push(`price_paise <= $${params.length}`);
    }
    if (filter.minSpiceLevel !== undefined) {
      params.push(filter.minSpiceLevel);
      clauses.push(`spice_level >= $${params.length}`);
    }
    if (filter.maxSpiceLevel !== undefined) {
      params.push(filter.maxSpiceLevel);
      clauses.push(`spice_level <= $${params.length}`);
    }
    if (filter.query && filter.query.trim().length > 0) {
      // Match all query tokens in any order so Hinglish/reversed queries ("chicken butter" -> "Butter Chicken") work accurately
      const tokens = filter.query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length >= 2)
        .slice(0, 6);
      for (const tok of tokens) {
        params.push(`%${tok}%`);
        clauses.push(`name ILIKE $${params.length}`);
      }
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await this.pool.query(
      `SELECT * FROM public.dishes ${where} ORDER BY rating DESC NULLS LAST, price_paise ASC, id ASC`,
      params
    );
    return res.rows.map(mapDish);
  }

  public async getDishById(id: string): Promise<Dish | null> {
    const res = await this.pool.query('SELECT * FROM public.dishes WHERE id = $1', [id]);
    return res.rows[0] ? mapDish(res.rows[0]) : null;
  }

  public async getDishesByIds(ids: string[]): Promise<Dish[]> {
    if (ids.length === 0) return [];
    const res = await this.pool.query(
      'SELECT * FROM public.dishes WHERE id = ANY($1::text[])',
      [ids]
    );
    return res.rows.map(mapDish);
  }

  public async getActiveCart(userId: string): Promise<StoredCart | null> {
    const res = await this.pool.query(
      `SELECT * FROM public.carts WHERE user_id = $1 AND status = 'active' ORDER BY updated_at DESC LIMIT 1`,
      [userId]
    );
    return res.rows[0] ? mapCart(res.rows[0]) : null;
  }

  public async listActiveCarts(userId: string): Promise<StoredCart[]> {
    const res = await this.pool.query(
      `SELECT * FROM public.carts
       WHERE user_id = $1 AND status = 'active' AND restaurant_id IS NOT NULL
       ORDER BY created_at ASC, id ASC`,
      [userId]
    );
    return res.rows.map(mapCart);
  }

  public async getActiveCartForRestaurant(userId: string, restaurantId: string): Promise<StoredCart | null> {
    const res = await this.pool.query(
      `SELECT * FROM public.carts
       WHERE user_id = $1 AND restaurant_id = $2 AND status = 'active'
       LIMIT 1`,
      [userId, restaurantId]
    );
    return res.rows[0] ? mapCart(res.rows[0]) : null;
  }

  public async getCartItems(cartId: string): Promise<StoredCartItem[]> {
    const res = await this.pool.query(
      `SELECT * FROM public.cart_items WHERE cart_id = $1 ORDER BY created_at ASC, id ASC`,
      [cartId]
    );
    return res.rows.map(mapCartItem);
  }

  public async createOrGetActiveCart(userId: string, restaurantId: string): Promise<StoredCart> {
    const existing = await this.getActiveCartForRestaurant(userId, restaurantId);
    if (existing) return existing;
    const res = await this.pool.query(
      `INSERT INTO public.carts (user_id, restaurant_id, status, cart_version)
       VALUES ($1, $2, 'active', 1)
       ON CONFLICT (user_id, restaurant_id) WHERE status = 'active' AND restaurant_id IS NOT NULL
       DO UPDATE SET updated_at = now()
       RETURNING *`,
      [userId, restaurantId]
    );
    return mapCart(res.rows[0]);
  }

  public async upsertCartItem(input: {
    cartId: string;
    dishId: string;
    quantity: number;
    unitPricePaise: number;
    notes: string | null;
  }): Promise<StoredCartItem> {
    const res = await this.pool.query(
      `INSERT INTO public.cart_items (cart_id, dish_id, quantity, unit_price_paise, notes)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (cart_id, dish_id) DO UPDATE SET
         quantity = EXCLUDED.quantity,
         unit_price_paise = EXCLUDED.unit_price_paise,
         notes = EXCLUDED.notes
       RETURNING *`,
      [input.cartId, input.dishId, input.quantity, input.unitPricePaise, input.notes]
    );
    return mapCartItem(res.rows[0]);
  }

  public async updateCartItemQuantity(
    userId: string,
    itemId: string,
    quantity: number,
    notes?: string
  ): Promise<{ cart: StoredCart; removed: boolean }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const check = await client.query(
        `SELECT ci.id, ci.cart_id FROM public.cart_items ci
         JOIN public.carts c ON c.id = ci.cart_id
         WHERE ci.id = $1 AND c.user_id = $2 AND c.status = 'active'`,
        [itemId, userId]
      );
      if (!check.rows[0]) {
        throw new DomainError('CART_ITEM_NOT_FOUND', 'Cart item not found.', 404);
      }
      const cartId = String(check.rows[0].cart_id);
      let removed = false;
      if (quantity <= 0) {
        await client.query('DELETE FROM public.cart_items WHERE id = $1', [itemId]);
        removed = true;
      } else {
        await client.query(
          `UPDATE public.cart_items SET quantity = $2, notes = COALESCE($3, notes) WHERE id = $1`,
          [itemId, quantity, notes ?? null]
        );
      }
      const cartRes = await client.query('SELECT * FROM public.carts WHERE id = $1', [cartId]);
      await client.query('COMMIT');
      return { cart: mapCart(cartRes.rows[0]), removed };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async removeCartItem(userId: string, itemId: string): Promise<StoredCart> {
    const res = await this.updateCartItemQuantity(userId, itemId, 0);
    return res.cart;
  }

  public async clearRestaurantCart(userId: string, restaurantId: string): Promise<StoredCart | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const cartRes = await client.query(
        `SELECT * FROM public.carts WHERE user_id = $1 AND restaurant_id = $2 AND status = 'active' FOR UPDATE`,
        [userId, restaurantId]
      );
      if (!cartRes.rows[0]) {
        await client.query('COMMIT');
        return null;
      }
      const cartId = String(cartRes.rows[0].id);
      await client.query('DELETE FROM public.cart_items WHERE cart_id = $1', [cartId]);
      const updated = await client.query(
        `UPDATE public.carts
         SET status = 'cleared', subtotal_paise = 0, delivery_fee_paise = 0, tax_paise = 0, total_paise = 0, cart_version = cart_version + 1
         WHERE id = $1 RETURNING *`,
        [cartId]
      );
      await client.query(
        `UPDATE public.checkout_confirmations
         SET invalidated_at = now()
         WHERE $1 = ANY(cart_ids) AND consumed_at IS NULL AND invalidated_at IS NULL`,
        [cartId]
      );
      await client.query('COMMIT');
      return mapCart(updated.rows[0]);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async clearCart(userId: string): Promise<StoredCart | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const cartsRes = await client.query(
        `SELECT * FROM public.carts WHERE user_id = $1 AND status = 'active' ORDER BY id FOR UPDATE`,
        [userId]
      );
      if (cartsRes.rows.length === 0) {
        await client.query('COMMIT');
        return null;
      }
      const cartIds = cartsRes.rows.map((r) => String(r.id));
      await client.query('DELETE FROM public.cart_items WHERE cart_id = ANY($1::uuid[])', [cartIds]);
      const updated = await client.query(
        `UPDATE public.carts
         SET status = 'cleared', subtotal_paise = 0, delivery_fee_paise = 0, tax_paise = 0, total_paise = 0, cart_version = cart_version + 1
         WHERE id = ANY($1::uuid[]) RETURNING *`,
        [cartIds]
      );
      await client.query(
        `UPDATE public.checkout_confirmations
         SET invalidated_at = now()
         WHERE cart_ids && $1::uuid[] AND consumed_at IS NULL AND invalidated_at IS NULL`,
        [cartIds]
      );
      await client.query('COMMIT');
      return updated.rows[0] ? mapCart(updated.rows[0]) : null;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async listSavedCarts(userId: string): Promise<Array<{ cart: StoredCart; item_count: number }>> {
    const res = await this.pool.query(
      `SELECT c.*, COALESCE(SUM(ci.quantity), 0)::int AS item_count
       FROM public.carts c
       LEFT JOIN public.cart_items ci ON ci.cart_id = c.id
       WHERE c.user_id = $1 AND c.status = 'saved' AND c.restaurant_id IS NOT NULL
       GROUP BY c.id
       HAVING COALESCE(SUM(ci.quantity), 0) > 0
       ORDER BY c.updated_at DESC
       LIMIT 20`,
      [userId]
    );
    return res.rows.map((r) => ({
      cart: mapCart(r),
      item_count: Number(r.item_count ?? 0),
    }));
  }

  public async restoreSavedCart(
    userId: string,
    restaurantId: string
  ): Promise<
    | { ok: true; cart: StoredCart }
    | { ok: false; code: string; message: string }
  > {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Check for same-restaurant active collision (never silently overwrite or drop!)
      const activeCollision = await client.query(
        `SELECT id FROM public.carts WHERE user_id = $1 AND restaurant_id = $2 AND status = 'active' FOR UPDATE`,
        [userId, restaurantId]
      );
      if (activeCollision.rows[0]) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          code: 'CART_RESTORE_CONFLICT',
          message: 'An active cart for this restaurant already exists. Clear or remove the active restaurant group before restoring the saved cart.',
        };
      }
      const savedRes = await client.query(
        `SELECT * FROM public.carts WHERE user_id = $1 AND restaurant_id = $2 AND status = 'saved' FOR UPDATE`,
        [userId, restaurantId]
      );
      if (!savedRes.rows[0]) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          code: 'SAVED_CART_NOT_FOUND',
          message: 'No saved cart found for this restaurant.',
        };
      }
      // Promote saved -> active WITHOUT archiving or modifying any unrelated active restaurant carts!
      const restored = await client.query(
        `UPDATE public.carts SET status = 'active' WHERE id = $1 RETURNING *`,
        [savedRes.rows[0].id]
      );
      // Invalidate ALL open confirmations & pending/authorized budget auths (active basket membership changed!)
      await client.query(
        `UPDATE public.order_confirmations SET invalidated_at = pg_catalog.clock_timestamp()
         WHERE user_id = $1 AND consumed_at IS NULL AND invalidated_at IS NULL`,
        [userId]
      );
      await client.query(
        `UPDATE public.checkout_confirmations SET invalidated_at = pg_catalog.clock_timestamp()
         WHERE user_id = $1 AND consumed_at IS NULL AND invalidated_at IS NULL`,
        [userId]
      );
      await client.query(
        `UPDATE public.checkout_budget_authorizations SET status = 'invalidated', invalidated_at = pg_catalog.clock_timestamp()
         WHERE user_id = $1 AND status IN ('pending', 'authorized') AND consumed_at IS NULL AND invalidated_at IS NULL`,
        [userId]
      );
      await client.query('COMMIT');
      return { ok: true, cart: mapCart(restored.rows[0]) };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async getCartIdempotencyRecord(
    userId: string,
    operation: string,
    idempotencyKey: string
  ): Promise<{ request_fingerprint: string; response_payload: unknown } | null> {
    const res = await this.pool.query(
      `SELECT request_fingerprint, response_payload FROM public.cart_idempotency_keys
       WHERE user_id = $1 AND operation = $2 AND idempotency_key = $3`,
      [userId, operation, idempotencyKey]
    );
    if (!res.rows[0]) return null;
    return {
      request_fingerprint: String(res.rows[0].request_fingerprint),
      response_payload: res.rows[0].response_payload,
    };
  }

  public async reserveCartIdempotencyKey(input: {
    userId: string;
    operation: string;
    idempotencyKey: string;
    requestFingerprint: string;
  }): Promise<{ acquired: true } | { acquired: false; existing: { request_fingerprint: string; response_payload: unknown } }> {
    const res = await this.pool.query(
      `INSERT INTO public.cart_idempotency_keys (user_id, operation, idempotency_key, request_fingerprint, response_payload)
       VALUES ($1, $2, $3, $4, '{"__pending":true}'::jsonb)
       ON CONFLICT (user_id, operation, idempotency_key) DO NOTHING
       RETURNING id`,
      [input.userId, input.operation, input.idempotencyKey, input.requestFingerprint]
    );
    if (res.rows[0]) return { acquired: true };
    const existing = await this.getCartIdempotencyRecord(input.userId, input.operation, input.idempotencyKey);
    return {
      acquired: false,
      existing: existing ?? { request_fingerprint: input.requestFingerprint, response_payload: { __pending: true } },
    };
  }

  public async releaseCartIdempotencyKey(
    userId: string,
    operation: string,
    idempotencyKey: string
  ): Promise<void> {
    await this.pool.query(
      `DELETE FROM public.cart_idempotency_keys
       WHERE user_id = $1 AND operation = $2 AND idempotency_key = $3
         AND (response_payload->>'__pending') = 'true'`,
      [userId, operation, idempotencyKey]
    );
  }

  public async saveCartIdempotencyRecord(input: {
    userId: string;
    operation: string;
    idempotencyKey: string;
    requestFingerprint: string;
    responsePayload: unknown;
  }): Promise<{ inserted: boolean; existing?: { request_fingerprint: string; response_payload: unknown } }> {
    const res = await this.pool.query(
      `INSERT INTO public.cart_idempotency_keys (user_id, operation, idempotency_key, request_fingerprint, response_payload)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       ON CONFLICT (user_id, operation, idempotency_key) DO UPDATE
         SET response_payload = EXCLUDED.response_payload
         WHERE (public.cart_idempotency_keys.response_payload->>'__pending') = 'true'
           AND public.cart_idempotency_keys.request_fingerprint = EXCLUDED.request_fingerprint
       RETURNING id`,
      [input.userId, input.operation, input.idempotencyKey, input.requestFingerprint, JSON.stringify(input.responsePayload)]
    );
    if (res.rows[0]) return { inserted: true };
    const existing = await this.getCartIdempotencyRecord(input.userId, input.operation, input.idempotencyKey);
    return { inserted: false, existing: existing ?? undefined };
  }

  public async replaceCartRestaurant(userId: string, newRestaurantId: string): Promise<StoredCart> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query(
        `SELECT * FROM public.carts WHERE user_id = $1 AND status = 'active' FOR UPDATE`,
        [userId]
      );
      if (existing.rows[0]) {
        const curCart = existing.rows[0];
        const curId = String(curCart.id);
        const curRestId = curCart.restaurant_id ? String(curCart.restaurant_id) : null;
        if (curRestId === newRestaurantId) {
          await client.query('COMMIT');
          return mapCart(curCart);
        }
        // Invalidate any pending confirmations on the outgoing active cart
        await client.query(
          `UPDATE public.order_confirmations
           SET invalidated_at = now()
           WHERE cart_id = $1 AND consumed_at IS NULL AND invalidated_at IS NULL`,
          [curId]
        );
        const countRes = await client.query(
          `SELECT COUNT(*)::int AS cnt FROM public.cart_items WHERE cart_id = $1`,
          [curId]
        );
        const hasItems = Number(countRes.rows[0]?.cnt ?? 0) > 0;
        if (hasItems && curRestId) {
          // Remove any stale older saved cart for this same restaurant before saving current
          await client.query(
            `DELETE FROM public.carts WHERE user_id = $1 AND restaurant_id = $2 AND status = 'saved'`,
            [userId, curRestId]
          );
          await client.query(
            `UPDATE public.carts
             SET status = 'saved', cart_version = cart_version + 1
             WHERE id = $1`,
            [curId]
          );
        } else {
          // Empty active cart can safely be marked cleared rather than saved
          await client.query(
            `UPDATE public.carts
             SET status = 'cleared', restaurant_id = NULL, subtotal_paise = 0, delivery_fee_paise = 0, tax_paise = 0, total_paise = 0, cart_version = cart_version + 1
             WHERE id = $1`,
            [curId]
          );
        }
      }

      // Restore previously saved cart for target restaurant if one exists!
      const savedRes = await client.query(
        `SELECT * FROM public.carts
         WHERE user_id = $1 AND restaurant_id = $2 AND status = 'saved'
         FOR UPDATE`,
        [userId, newRestaurantId]
      );
      if (savedRes.rows[0]) {
        const restored = await client.query(
          `UPDATE public.carts
           SET status = 'active', cart_version = cart_version + 1
           WHERE id = $1 RETURNING *`,
          [savedRes.rows[0].id]
        );
        await client.query('COMMIT');
        return mapCart(restored.rows[0]);
      }

      const created = await client.query(
        `INSERT INTO public.carts (user_id, restaurant_id, status, cart_version)
         VALUES ($1, $2, 'active', 1) RETURNING *`,
        [userId, newRestaurantId]
      );
      await client.query('COMMIT');
      return mapCart(created.rows[0]);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async saveCartTotals(
    cartId: string,
    totals: {
      subtotal_paise: number;
      delivery_fee_paise: number;
      tax_paise: number;
      total_paise: number;
    },
    incrementVersion: boolean
  ): Promise<StoredCart> {
    const res = await this.pool.query(
      `UPDATE public.carts
       SET subtotal_paise = $2,
           delivery_fee_paise = $3,
           tax_paise = $4,
           total_paise = $5,
           cart_version = cart_version + $6
       WHERE id = $1
       RETURNING *`,
      [
        cartId,
        totals.subtotal_paise,
        totals.delivery_fee_paise,
        totals.tax_paise,
        totals.total_paise,
        incrementVersion ? 1 : 0,
      ]
    );
    return mapCart(res.rows[0]);
  }

  public async invalidateCartConfirmations(cartId: string): Promise<void> {
    await this.pool.query(
      `UPDATE public.order_confirmations
       SET invalidated_at = pg_catalog.clock_timestamp()
       WHERE cart_id = $1 AND consumed_at IS NULL AND invalidated_at IS NULL`,
      [cartId]
    );
    await this.pool.query(
      `UPDATE public.checkout_confirmations
       SET invalidated_at = pg_catalog.clock_timestamp()
       WHERE $1 = ANY(cart_ids) AND consumed_at IS NULL AND invalidated_at IS NULL`,
      [cartId]
    );
    await this.pool.query(
      `UPDATE public.checkout_budget_authorizations
       SET status = 'invalidated', invalidated_at = pg_catalog.clock_timestamp()
       WHERE $1 = ANY(cart_ids) AND status IN ('pending', 'authorized') AND consumed_at IS NULL AND invalidated_at IS NULL`,
      [cartId]
    );
  }

  public async invalidateAllUserConfirmations(userId: string): Promise<void> {
    await this.pool.query(
      `UPDATE public.order_confirmations
       SET invalidated_at = pg_catalog.clock_timestamp()
       WHERE user_id = $1 AND consumed_at IS NULL AND invalidated_at IS NULL`,
      [userId]
    );
    await this.pool.query(
      `UPDATE public.checkout_confirmations
       SET invalidated_at = pg_catalog.clock_timestamp()
       WHERE user_id = $1 AND consumed_at IS NULL AND invalidated_at IS NULL`,
      [userId]
    );
    await this.pool.query(
      `UPDATE public.checkout_budget_authorizations
       SET status = 'invalidated', invalidated_at = pg_catalog.clock_timestamp()
       WHERE user_id = $1 AND status IN ('pending', 'authorized') AND consumed_at IS NULL AND invalidated_at IS NULL`,
      [userId]
    );
  }

  public async invalidateUserBudgetAuthorizations(userId: string): Promise<void> {
    await this.pool.query(
      `UPDATE public.checkout_budget_authorizations
       SET status = 'invalidated', invalidated_at = pg_catalog.clock_timestamp()
       WHERE user_id = $1 AND status IN ('pending', 'authorized') AND consumed_at IS NULL AND invalidated_at IS NULL`,
      [userId]
    );
  }

  public async createBudgetAuthorizationChallenge(input: {
    user_id: string;
    token_hash: string;
    basket_fingerprint: string;
    cart_ids: string[];
    profile_budget_paise_snapshot: number | null;
    required_amount_paise: number;
    conversation_id?: string | null;
    ttl_seconds: number;
  }): Promise<StoredBudgetAuthorization> {
    const res = await this.pool.query(
      `INSERT INTO public.checkout_budget_authorizations (
         user_id, token_hash, basket_fingerprint, cart_ids,
         profile_budget_paise_snapshot, required_amount_paise,
         status, conversation_id, expires_at
       )
       VALUES (
         $1, $2, $3, $4::uuid[], $5, $6,
         'pending', $7, pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => GREATEST(10, $8))
       )
       RETURNING *`,
      [
        input.user_id,
        input.token_hash,
        input.basket_fingerprint,
        input.cart_ids,
        input.profile_budget_paise_snapshot,
        input.required_amount_paise,
        input.conversation_id ?? null,
        Math.max(10, Math.round(input.ttl_seconds)),
      ]
    );
    return mapBudgetAuth(res.rows[0]);
  }

  public async getBudgetAuthorizationByHash(tokenHash: string): Promise<StoredBudgetAuthorization | null> {
    const res = await this.pool.query(
      'SELECT * FROM public.checkout_budget_authorizations WHERE token_hash = $1',
      [tokenHash]
    );
    return res.rows[0] ? mapBudgetAuth(res.rows[0]) : null;
  }

  public async getBudgetAuthorizationById(id: string): Promise<StoredBudgetAuthorization | null> {
    const res = await this.pool.query(
      'SELECT * FROM public.checkout_budget_authorizations WHERE id = $1',
      [id]
    );
    return res.rows[0] ? mapBudgetAuth(res.rows[0]) : null;
  }

  public async findActiveAuthorizedBudget(input: {
    userId: string;
    basketFingerprint: string;
    profileBudgetPaise: number | null;
  }): Promise<StoredBudgetAuthorization | null> {
    const res = await this.pool.query(
      `SELECT * FROM public.checkout_budget_authorizations
       WHERE user_id = $1
         AND basket_fingerprint = $2
         AND profile_budget_paise_snapshot IS NOT DISTINCT FROM $3
         AND status = 'authorized'
         AND consumed_at IS NULL
         AND invalidated_at IS NULL
         AND expires_at > pg_catalog.clock_timestamp()
       ORDER BY authorized_at DESC NULLS LAST, created_at DESC
       LIMIT 1`,
      [input.userId, input.basketFingerprint, input.profileBudgetPaise]
    );
    return res.rows[0] ? mapBudgetAuth(res.rows[0]) : null;
  }

  public async authorizeBudgetChallenge(input: {
    userId: string;
    tokenHash: string;
    authorizedBudgetPaise: number;
    source: 'rest_ui' | 'genie_chat';
    conversationId?: string | null;
  }): Promise<
    | { ok: true; authorization: StoredBudgetAuthorization }
    | { ok: false; code: string; message: string }
  > {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const found = await client.query(
        'SELECT * FROM public.checkout_budget_authorizations WHERE token_hash = $1 FOR UPDATE',
        [input.tokenHash]
      );
      if (!found.rows[0]) {
        await client.query('ROLLBACK');
        return { ok: false, code: 'BUDGET_AUTHORIZATION_INVALID', message: 'Invalid budget authorization challenge.' };
      }
      const row = mapBudgetAuth(found.rows[0]);
      if (row.user_id !== input.userId) {
        await client.query('ROLLBACK');
        return { ok: false, code: 'ORDER_FORBIDDEN', message: 'You cannot authorize another user’s checkout.' };
      }
      if (row.status === 'consumed' || row.consumed_at) {
        await client.query('ROLLBACK');
        return { ok: false, code: 'BUDGET_AUTHORIZATION_INVALID', message: 'This budget authorization has already been used.' };
      }
      if (row.status === 'invalidated' || row.invalidated_at) {
        await client.query('ROLLBACK');
        return { ok: false, code: 'BUDGET_AUTHORIZATION_INVALID', message: 'This budget challenge was invalidated because your basket or profile changed.' };
      }
      if (row.status === 'authorized') {
        await client.query('ROLLBACK');
        return { ok: false, code: 'BUDGET_AUTHORIZATION_INVALID', message: 'This budget challenge has already been authorized and cannot be reused or modified.' };
      }
      if (row.status !== 'pending') {
        await client.query('ROLLBACK');
        return { ok: false, code: 'BUDGET_AUTHORIZATION_INVALID', message: `This budget challenge is not pending (status: ${row.status}).` };
      }
      const clockRes = await client.query('SELECT (expires_at <= pg_catalog.clock_timestamp()) AS expired FROM public.checkout_budget_authorizations WHERE id = $1', [row.id]);
      if (clockRes.rows[0]?.expired) {
        await client.query(`UPDATE public.checkout_budget_authorizations SET status = 'expired' WHERE id = $1`, [row.id]);
        await client.query('COMMIT');
        return { ok: false, code: 'BUDGET_AUTHORIZATION_EXPIRED', message: 'This budget challenge has expired. Please preview your order again.' };
      }
      const profRes = await client.query('SELECT default_budget_paise FROM public.profiles WHERE id = $1', [input.userId]);
      const liveDefault = profRes.rows[0]?.default_budget_paise === null || profRes.rows[0]?.default_budget_paise === undefined
        ? null
        : Number(profRes.rows[0].default_budget_paise);
      if (liveDefault !== row.profile_budget_paise_snapshot) {
        await client.query(`UPDATE public.checkout_budget_authorizations SET status = 'invalidated', invalidated_at = pg_catalog.clock_timestamp() WHERE id = $1`, [row.id]);
        await client.query('COMMIT');
        return { ok: false, code: 'BUDGET_AUTHORIZATION_INVALID', message: 'Your saved profile budget changed. Please re-preview your order.' };
      }
      if (input.authorizedBudgetPaise < row.required_amount_paise) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          code: 'BUDGET_OVERRIDE_REQUIRED',
          message: `Authorized amount must be at least the checkout total (₹${(row.required_amount_paise / 100).toFixed(2).replace(/\.00$/, '')}).`,
        };
      }
      const updated = await client.query(
        `UPDATE public.checkout_budget_authorizations
         SET status = 'authorized',
             authorized_budget_paise = $2,
             authorization_source = $3,
             conversation_id = COALESCE($4, conversation_id),
             authorized_at = pg_catalog.clock_timestamp()
         WHERE id = $1
         RETURNING *`,
        [row.id, Math.round(input.authorizedBudgetPaise), input.source, input.conversationId ?? null]
      );
      await client.query('COMMIT');
      return { ok: true, authorization: mapBudgetAuth(updated.rows[0]) };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async createCheckoutConfirmation(
    data: Omit<StoredCheckoutConfirmation, 'id' | 'consumed_at' | 'invalidated_at' | 'order_group_id'> & {
      ttl_seconds?: number;
    }
  ): Promise<StoredCheckoutConfirmation> {
    const useDbClock = typeof data.ttl_seconds === 'number' && Number.isFinite(data.ttl_seconds);
    const res = useDbClock
      ? await this.pool.query(
          `INSERT INTO public.checkout_confirmations (
             user_id, token_hash, cart_ids, cart_refs,
             subtotal_paise, delivery_fee_paise, tax_paise, total_paise,
             delivery_address_snapshot, delivery_city_snapshot,
             requires_high_value_ack, high_value_acknowledged,
             budget_authorization_id, profile_policy_version, basket_revision, expires_at
           )
           VALUES (
             $1,$2,$3::uuid[],$4::jsonb,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,
             pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => GREATEST(10, $16))
           )
           RETURNING *`,
          [
            data.user_id,
            data.token_hash,
            data.cart_ids,
            JSON.stringify(data.cart_refs),
            data.subtotal_paise,
            data.delivery_fee_paise,
            data.tax_paise,
            data.total_paise,
            data.delivery_address_snapshot,
            data.delivery_city_snapshot,
            data.requires_high_value_ack,
            data.high_value_acknowledged,
            data.budget_authorization_id ?? null,
            data.profile_policy_version ?? null,
            data.basket_revision ?? null,
            Math.max(10, Math.round(data.ttl_seconds!)),
          ]
        )
      : await this.pool.query(
          `INSERT INTO public.checkout_confirmations (
             user_id, token_hash, cart_ids, cart_refs,
             subtotal_paise, delivery_fee_paise, tax_paise, total_paise,
             delivery_address_snapshot, delivery_city_snapshot,
             requires_high_value_ack, high_value_acknowledged,
             budget_authorization_id, profile_policy_version, basket_revision, expires_at
           )
           VALUES ($1,$2,$3::uuid[],$4::jsonb,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
           RETURNING *`,
          [
            data.user_id,
            data.token_hash,
            data.cart_ids,
            JSON.stringify(data.cart_refs),
            data.subtotal_paise,
            data.delivery_fee_paise,
            data.tax_paise,
            data.total_paise,
            data.delivery_address_snapshot,
            data.delivery_city_snapshot,
            data.requires_high_value_ack,
            data.high_value_acknowledged,
            data.budget_authorization_id ?? null,
            data.profile_policy_version ?? null,
            data.basket_revision ?? null,
            data.expires_at,
          ]
        );
    return mapCheckoutConfirmation(res.rows[0]);
  }

  public async getCheckoutConfirmationByHash(tokenHash: string): Promise<StoredCheckoutConfirmation | null> {
    const res = await this.pool.query(
      'SELECT * FROM public.checkout_confirmations WHERE token_hash = $1',
      [tokenHash]
    );
    return res.rows[0] ? mapCheckoutConfirmation(res.rows[0]) : null;
  }

  public async placeOrderGroupFromConfirmation(input: {
    userId: string;
    tokenHash: string;
    highValueAcknowledged: boolean;
    simulatorIntervalSeconds: number;
    openRestaurantIds: string[];
  }): Promise<PlaceOrderGroupRpcResult> {
    const res = await this.pool.query(
      `SELECT public.place_order_group_from_confirmation($1::uuid, $2::text, $3::boolean, $4::integer, $5::text[]) AS result`,
      [
        input.userId,
        input.tokenHash,
        input.highValueAcknowledged,
        input.simulatorIntervalSeconds,
        input.openRestaurantIds,
      ]
    );
    const payload = res.rows[0].result as Record<string, unknown>;
    if (payload.ok === true && payload.order_group) {
      const ordersArr = Array.isArray(payload.orders) ? payload.orders : [];
      return {
        ok: true,
        order_group: mapOrderGroup(payload.order_group as Record<string, unknown>),
        orders: ordersArr.map((o) => mapOrder(o as Record<string, unknown>)),
      };
    }
    return {
      ok: false,
      code: String(payload.code ?? 'ORDER_PLACEMENT_FAILED'),
      message: String(payload.message ?? 'Order placement failed.'),
      total_paise: payload.total_paise ? Number(payload.total_paise) : undefined,
      order_group_id: payload.order_group_id ? String(payload.order_group_id) : undefined,
    };
  }

  public async listOrderGroups(userId: string, limit = 25): Promise<StoredOrderGroup[]> {
    const res = await this.pool.query(
      'SELECT * FROM public.order_groups WHERE user_id = $1 ORDER BY placed_at DESC LIMIT $2',
      [userId, limit]
    );
    return res.rows.map(mapOrderGroup);
  }

  public async getOrderGroupById(orderGroupId: string): Promise<StoredOrderGroup | null> {
    const res = await this.pool.query('SELECT * FROM public.order_groups WHERE id = $1', [orderGroupId]);
    return res.rows[0] ? mapOrderGroup(res.rows[0]) : null;
  }

  public async getOrdersByGroupId(orderGroupId: string): Promise<StoredOrder[]> {
    const res = await this.pool.query(
      'SELECT * FROM public.orders WHERE order_group_id = $1 ORDER BY restaurant_id ASC, id ASC',
      [orderGroupId]
    );
    return res.rows.map(mapOrder);
  }

  public async updateOrderGroupStatus(orderGroupId: string, status: StoredOrderGroup['status']): Promise<void> {
    await this.pool.query('UPDATE public.order_groups SET status = $2 WHERE id = $1', [orderGroupId, status]);
  }

  public async cancelOrderGroup(
    userId: string,
    orderGroupId: string,
    reason: string
  ): Promise<CancelOrderGroupRpcResult> {
    const res = await this.pool.query(
      'SELECT public.cancel_order_group_atomic($1::uuid, $2::uuid, $3::text) AS result',
      [userId, orderGroupId, reason]
    );
    const payload = res.rows[0].result as Record<string, unknown>;
    if (payload.ok === true && payload.order_group) {
      const ordersArr = Array.isArray(payload.orders) ? payload.orders : [];
      return {
        ok: true,
        order_group: mapOrderGroup(payload.order_group as Record<string, unknown>),
        orders: ordersArr.map((o) => mapOrder(o as Record<string, unknown>)),
      };
    }
    return {
      ok: false,
      code: String(payload.code ?? 'CANCEL_FAILED'),
      message: String(payload.message ?? 'Checkout could not be cancelled.'),
      cancellable_orders: Array.isArray(payload.cancellable_orders)
        ? (payload.cancellable_orders as CancelOrderGroupRpcResult extends { ok: false; cancellable_orders?: infer T } ? T : never)
        : undefined,
      non_cancellable_orders: Array.isArray(payload.non_cancellable_orders)
        ? (payload.non_cancellable_orders as CancelOrderGroupRpcResult extends { ok: false; non_cancellable_orders?: infer T } ? T : never)
        : undefined,
    };
  }

  public async createConfirmation(
    data: Omit<StoredConfirmation, 'id' | 'consumed_at' | 'invalidated_at' | 'order_id'>
  ): Promise<StoredConfirmation> {
    const res = await this.pool.query(
      `INSERT INTO public.order_confirmations (
         user_id, cart_id, cart_version, restaurant_id, token_hash, cart_snapshot,
         subtotal_paise, delivery_fee_paise, tax_paise, total_paise,
         eta_minutes, eta_is_approximate, delivery_address_snapshot, delivery_city_snapshot,
         requires_high_value_ack, high_value_acknowledged, expires_at
       )
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       RETURNING *`,
      [
        data.user_id,
        data.cart_id,
        data.cart_version,
        data.restaurant_id,
        data.token_hash,
        JSON.stringify(data.cart_snapshot),
        data.subtotal_paise,
        data.delivery_fee_paise,
        data.tax_paise,
        data.total_paise,
        data.eta_minutes,
        data.eta_is_approximate,
        data.delivery_address_snapshot,
        data.delivery_city_snapshot,
        data.requires_high_value_ack,
        data.high_value_acknowledged,
        data.expires_at,
      ]
    );
    return mapConfirmation(res.rows[0]);
  }

  public async getConfirmationByHash(tokenHash: string): Promise<StoredConfirmation | null> {
    const res = await this.pool.query(
      'SELECT * FROM public.order_confirmations WHERE token_hash = $1',
      [tokenHash]
    );
    return res.rows[0] ? mapConfirmation(res.rows[0]) : null;
  }

  public async placeOrderFromConfirmation(input: {
    userId: string;
    tokenHash: string;
    highValueAcknowledged: boolean;
    simulatorIntervalSeconds: number;
    withinOpenHours: boolean;
  }): Promise<PlaceOrderRpcResult> {
    const res = await this.pool.query(
      `SELECT public.place_order_from_confirmation($1::uuid, $2::text, $3::boolean, $4::integer, $5::boolean) AS result`,
      [
        input.userId,
        input.tokenHash,
        input.highValueAcknowledged,
        input.simulatorIntervalSeconds,
        input.withinOpenHours,
      ]
    );
    const payload = res.rows[0].result as Record<string, unknown>;
    if (payload.ok === true && payload.order) {
      return { ok: true, order: mapOrder(payload.order as Record<string, unknown>) };
    }
    return {
      ok: false,
      code: String(payload.code ?? 'ORDER_PLACEMENT_FAILED'),
      message: String(payload.message ?? 'Order placement failed.'),
      total_paise: payload.total_paise ? Number(payload.total_paise) : undefined,
      order_id: payload.order_id ? String(payload.order_id) : undefined,
    };
  }

  public async listOrders(userId: string, limit = 25): Promise<StoredOrder[]> {
    const res = await this.pool.query(
      'SELECT * FROM public.orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT $2',
      [userId, limit]
    );
    return res.rows.map(mapOrder);
  }

  public async getOrderById(orderId: string): Promise<StoredOrder | null> {
    const res = await this.pool.query('SELECT * FROM public.orders WHERE id = $1', [orderId]);
    return res.rows[0] ? mapOrder(res.rows[0]) : null;
  }

  public async getOrderItems(orderId: string): Promise<StoredOrderItem[]> {
    const res = await this.pool.query(
      'SELECT * FROM public.order_items WHERE order_id = $1 ORDER BY created_at ASC',
      [orderId]
    );
    return res.rows.map((row) => ({
      id: String(row.id),
      order_id: String(row.order_id),
      dish_id: String(row.dish_id),
      dish_name_snapshot: String(row.dish_name_snapshot),
      quantity: Number(row.quantity),
      unit_price_paise: Number(row.unit_price_paise),
      line_total_paise: Number(row.line_total_paise),
      notes: row.notes ? String(row.notes) : null,
    }));
  }

  public async getOrderStatusEvents(orderId: string): Promise<OrderStatusEventView[]> {
    const res = await this.pool.query(
      'SELECT * FROM public.order_status_events WHERE order_id = $1 ORDER BY created_at ASC',
      [orderId]
    );
    return res.rows.map((row) => ({
      id: String(row.id),
      from_status: row.from_status ? (row.from_status as OrderStatusEventView['from_status']) : null,
      to_status: row.to_status as OrderStatusEventView['to_status'],
      reason: String(row.reason ?? ''),
      created_at: new Date(String(row.created_at)).toISOString(),
    }));
  }

  public async advanceOrderStatus(
    orderId: string,
    simulatorIntervalSeconds: number
  ): Promise<StoredOrder | null> {
    const res = await this.pool.query(
      'SELECT public.advance_order_status($1::uuid, $2::integer) AS result',
      [orderId, simulatorIntervalSeconds]
    );
    const payload = res.rows[0].result as Record<string, unknown>;
    if (payload.ok && payload.order) {
      return mapOrder(payload.order as Record<string, unknown>);
    }
    return null;
  }

  public async listDueOrderIds(limit = 50): Promise<string[]> {
    const res = await this.pool.query(
      `SELECT id FROM public.orders
       WHERE status NOT IN ('DELIVERED', 'CANCELLED')
         AND next_transition_at IS NOT NULL
         AND next_transition_at <= now()
       ORDER BY next_transition_at ASC
       LIMIT $1`,
      [limit]
    );
    return res.rows.map((r) => String(r.id));
  }

  public async cancelOrder(
    userId: string,
    orderId: string,
    reason: string
  ): Promise<CancelOrderRpcResult> {
    const res = await this.pool.query(
      'SELECT public.cancel_order_atomic($1::uuid, $2::uuid, $3::text) AS result',
      [userId, orderId, reason]
    );
    const payload = res.rows[0].result as Record<string, unknown>;
    if (payload.ok === true && payload.order) {
      return { ok: true, order: mapOrder(payload.order as Record<string, unknown>) };
    }
    return {
      ok: false,
      code: String(payload.code ?? 'CANCEL_FAILED'),
      message: String(payload.message ?? 'Order could not be cancelled.'),
      status: payload.status as CancelOrderRpcResult['ok'] extends false ? StoredOrder['status'] : never,
    };
  }

  public async listConversations(userId: string): Promise<StoredConversation[]> {
    const res = await this.pool.query(
      'SELECT * FROM public.conversations WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 50',
      [userId]
    );
    return res.rows.map(mapConversation);
  }

  public async getConversation(userId: string, conversationId: string): Promise<StoredConversation | null> {
    const res = await this.pool.query(
      'SELECT * FROM public.conversations WHERE id = $1 AND user_id = $2',
      [conversationId, userId]
    );
    return res.rows[0] ? mapConversation(res.rows[0]) : null;
  }

  public async deleteConversation(userId: string, conversationId: string): Promise<boolean> {
    const res = await this.pool.query(
      'DELETE FROM public.conversations WHERE id = $1 AND user_id = $2 RETURNING id',
      [conversationId, userId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  public async createConversation(userId: string, title = 'New conversation'): Promise<StoredConversation> {
    const res = await this.pool.query(
      `INSERT INTO public.conversations (user_id, title, agent_state) VALUES ($1, $2, 'IDLE') RETURNING *`,
      [userId, title]
    );
    return mapConversation(res.rows[0]);
  }

  public async updateConversationState(
    userId: string,
    conversationId: string,
    patch: Parameters<CommerceRepository['updateConversationState']>[2]
  ): Promise<StoredConversation> {
    const sets: string[] = [];
    const params: unknown[] = [conversationId, userId];

    if (patch.title !== undefined) {
      params.push(patch.title);
      sets.push(`title = $${params.length}`);
    }
    if (patch.agent_state !== undefined) {
      params.push(patch.agent_state);
      sets.push(`agent_state = $${params.length}`);
    }
    if (patch.pending_confirmation_id !== undefined) {
      params.push(patch.pending_confirmation_id);
      sets.push(`pending_confirmation_id = $${params.length}`);
    }
    if (patch.pending_confirmation_expires_at !== undefined) {
      params.push(patch.pending_confirmation_expires_at);
      sets.push(`pending_confirmation_expires_at = $${params.length}`);
    }
    if (patch.pending_preview_snapshot !== undefined) {
      params.push(patch.pending_preview_snapshot ? JSON.stringify(patch.pending_preview_snapshot) : null);
      sets.push(`pending_preview_snapshot = $${params.length}::jsonb`);
    }

    if (sets.length === 0) {
      const existing = await this.getConversation(userId, conversationId);
      if (!existing) throw new DomainError('CONVERSATION_NOT_FOUND', 'Conversation not found.', 404);
      return existing;
    }

    const res = await this.pool.query(
      `UPDATE public.conversations SET ${sets.join(', ')} WHERE id = $1 AND user_id = $2 RETURNING *`,
      params
    );
    if (!res.rows[0]) throw new DomainError('CONVERSATION_NOT_FOUND', 'Conversation not found.', 404);
    return mapConversation(res.rows[0]);
  }

  public async listMessages(userId: string, conversationId: string, limit = 60): Promise<StoredMessage[]> {
    const res = await this.pool.query(
      `SELECT * FROM public.messages
       WHERE conversation_id = $1 AND user_id = $2
       ORDER BY created_at ASC
       LIMIT $3`,
      [conversationId, userId, limit]
    );
    return res.rows.map((row) => ({
      id: String(row.id),
      conversation_id: String(row.conversation_id),
      user_id: String(row.user_id),
      role: row.role as StoredMessage['role'],
      content: String(row.content),
      metadata: (row.metadata as Record<string, unknown>) ?? {},
      created_at: new Date(String(row.created_at)).toISOString(),
    }));
  }

  public async appendMessage(input: {
    conversation_id: string;
    user_id: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    metadata?: Record<string, unknown>;
  }): Promise<StoredMessage> {
    const res = await this.pool.query(
      `INSERT INTO public.messages (conversation_id, user_id, role, content, metadata)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       RETURNING *`,
      [
        input.conversation_id,
        input.user_id,
        input.role,
        input.content,
        JSON.stringify(input.metadata ?? {}),
      ]
    );
    const row = res.rows[0];
    return {
      id: String(row.id),
      conversation_id: String(row.conversation_id),
      user_id: String(row.user_id),
      role: row.role as StoredMessage['role'],
      content: String(row.content),
      metadata: (row.metadata as Record<string, unknown>) ?? {},
      created_at: new Date(String(row.created_at)).toISOString(),
    };
  }

  public async recordToolEvent(
    userId: string,
    conversationId: string | null,
    event: ToolTraceEvent
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO public.tool_execution_events
         (conversation_id, user_id, trace_id, tool_name, input_summary, status, result_summary, error_code, duration_ms)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb, $8, $9)`,
      [
        conversationId,
        userId,
        event.trace_id,
        event.tool_name,
        JSON.stringify(event.input_summary ?? {}),
        event.status,
        JSON.stringify(event.result_summary ?? {}),
        event.error_code ?? null,
        event.duration_ms ?? null,
      ]
    );
  }

  public async listToolEvents(userId: string, conversationId: string): Promise<ToolTraceEvent[]> {
    const res = await this.pool.query(
      `SELECT * FROM public.tool_execution_events
       WHERE user_id = $1 AND conversation_id = $2
       ORDER BY created_at ASC`,
      [userId, conversationId]
    );
    return res.rows.map((row) => ({
      trace_id: String(row.trace_id),
      tool_name: String(row.tool_name),
      status: row.status as ToolTraceEvent['status'],
      input_summary: (row.input_summary as Record<string, unknown>) ?? {},
      result_summary: (row.result_summary as Record<string, unknown>) ?? {},
      error_code: row.error_code ? String(row.error_code) : undefined,
      duration_ms: row.duration_ms === null || row.duration_ms === undefined ? undefined : Number(row.duration_ms),
      timestamp: new Date(String(row.created_at)).toISOString(),
    }));
  }

  public async listUserPreferences(userId: string): Promise<UserPreference[]> {
    const res = await this.pool.query(
      `SELECT * FROM public.user_preferences
       WHERE user_id = $1 AND is_active = true
         AND (expires_at IS NULL OR expires_at > now())
       ORDER BY updated_at DESC`,
      [userId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      user_id: String(r.user_id),
      preference_key: String(r.preference_key),
      preference_value: r.preference_value,
      source: r.source as UserPreference['source'],
      confidence: Number(r.confidence),
      last_confirmed_at: r.last_confirmed_at ? new Date(String(r.last_confirmed_at)).toISOString() : null,
      expires_at: r.expires_at ? new Date(String(r.expires_at)).toISOString() : null,
      is_active: Boolean(r.is_active),
      created_at: new Date(String(r.created_at)).toISOString(),
      updated_at: new Date(String(r.updated_at)).toISOString(),
    }));
  }

  public async upsertUserPreference(input: {
    userId: string;
    preferenceKey: string;
    preferenceValue: unknown;
    source: 'explicit' | 'inferred';
    confidence: number;
  }): Promise<UserPreference> {
    const res = await this.pool.query(
      `INSERT INTO public.user_preferences (user_id, preference_key, preference_value, source, confidence, last_confirmed_at, is_active)
       VALUES ($1, $2, $3::jsonb, $4, $5, CASE WHEN $4 = 'explicit' THEN now() ELSE NULL END, true)
       ON CONFLICT (user_id, preference_key) WHERE is_active = true
       DO UPDATE SET
         preference_value = EXCLUDED.preference_value,
         source = EXCLUDED.source,
         confidence = EXCLUDED.confidence,
         last_confirmed_at = CASE WHEN EXCLUDED.source = 'explicit' THEN now() ELSE public.user_preferences.last_confirmed_at END
       RETURNING *`,
      [input.userId, input.preferenceKey, JSON.stringify(input.preferenceValue), input.source, input.confidence]
    );
    const r = res.rows[0];
    return {
      id: String(r.id),
      user_id: String(r.user_id),
      preference_key: String(r.preference_key),
      preference_value: r.preference_value,
      source: r.source as UserPreference['source'],
      confidence: Number(r.confidence),
      last_confirmed_at: r.last_confirmed_at ? new Date(String(r.last_confirmed_at)).toISOString() : null,
      expires_at: r.expires_at ? new Date(String(r.expires_at)).toISOString() : null,
      is_active: Boolean(r.is_active),
      created_at: new Date(String(r.created_at)).toISOString(),
      updated_at: new Date(String(r.updated_at)).toISOString(),
    };
  }

  public async deleteUserPreference(userId: string, preferenceKey: string): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE public.user_preferences SET is_active = false WHERE user_id = $1 AND preference_key = $2 AND is_active = true`,
      [userId, preferenceKey]
    );
    return (res.rowCount ?? 0) > 0;
  }

  public async setPersonalizationEnabled(userId: string, enabled: boolean): Promise<void> {
    await this.pool.query(
      `UPDATE public.profiles SET personalization_enabled = $2 WHERE id = $1`,
      [userId, enabled]
    );
  }
}
