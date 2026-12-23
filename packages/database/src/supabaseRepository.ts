import { createClient, type SupabaseClient } from '@supabase/supabase-js';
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
  type CommerceRepository,
  type DishFilter,
  type PlaceOrderGroupRpcResult,
  type PlaceOrderRpcResult,
  type RestaurantFilter,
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

export function createSupabaseAdminClient(url: string, serviceRoleKey: string): SupabaseClient {
  return createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function createSupabaseAnonClient(url: string, anonKey: string): SupabaseClient {
  return createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * Creates a user-scoped Supabase client carrying the authenticated user's Bearer JWT
 * so PostgreSQL Row-Level Security (auth.uid()) is enforced directly by the database.
 */
export function createUserScopedSupabaseClient(
  url: string,
  anonKey: string,
  userAccessToken: string
): SupabaseClient {
  return createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        Authorization: `Bearer ${userAccessToken}`,
      },
    },
  });
}

/**
 * Supabase REST + RPC repository (service-role server-only).
 * Calls the exact same atomic PostgreSQL RPC functions as PgCommerceRepository.
 */
export class SupabaseCommerceRepository implements CommerceRepository {
  public readonly client: SupabaseClient;

  constructor(url: string, serviceRoleKey: string) {
    this.client = createSupabaseAdminClient(url, serviceRoleKey);
  }

  public async getProfile(userId: string): Promise<Profile | null> {
    const { data, error } = await this.client.from('profiles').select('*').eq('id', userId).maybeSingle();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data as Profile | null) ?? null;
  }

  public async upsertProfile(input: Parameters<CommerceRepository['upsertProfile']>[0]): Promise<Profile> {
    const { data, error } = await this.client
      .from('profiles')
      .upsert(input, { onConflict: 'id' })
      .select('*')
      .single();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return data as Profile;
  }

  public async listRestaurants(filter: RestaurantFilter): Promise<Restaurant[]> {
    let q = this.client.from('restaurants').select('*');
    if (filter.city) q = q.ilike('city', filter.city);
    if (filter.cuisine) q = q.ilike('cuisine', `%${filter.cuisine}%`);
    if (filter.minRating !== undefined) q = q.gte('rating', filter.minRating);
    if (filter.includeClosed === false) q = q.eq('is_open', true);
    q = q
      .order('is_open', { ascending: false })
      .order('rating', { ascending: false })
      .order('id', { ascending: true })
      .range(filter.offset ?? 0, (filter.offset ?? 0) + (filter.limit ?? 120) - 1);
    const { data, error } = await q;
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data ?? []).map((r) => ({
      ...r,
      data_source: r.data_source ?? 'challenge_dataset',
      lat: r.lat === null || r.lat === undefined ? null : Number(r.lat),
      lng: r.lng === null || r.lng === undefined ? null : Number(r.lng),
      rating: r.rating === null || r.rating === undefined ? null : Number(r.rating),
    })) as Restaurant[];
  }

  public async getRestaurantById(id: string): Promise<Restaurant | null> {
    const { data, error } = await this.client.from('restaurants').select('*').eq('id', id).maybeSingle();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    if (!data) return null;
    return {
      ...data,
      data_source: data.data_source ?? 'challenge_dataset',
      lat: data.lat === null || data.lat === undefined ? null : Number(data.lat),
      lng: data.lng === null || data.lng === undefined ? null : Number(data.lng),
      rating: data.rating === null || data.rating === undefined ? null : Number(data.rating),
    } as Restaurant;
  }

  public async listDishesByRestaurants(filter: DishFilter): Promise<Dish[]> {
    if (filter.restaurantIds && filter.restaurantIds.length === 0) return [];
    let q = this.client.from('dishes').select('*');
    if (filter.restaurantIds) q = q.in('restaurant_id', filter.restaurantIds);
    if (filter.availableOnly) q = q.eq('is_available', true);
    if (filter.maxPricePaise !== undefined) q = q.lte('price_paise', filter.maxPricePaise);
    if (filter.minSpiceLevel !== undefined) q = q.gte('spice_level', filter.minSpiceLevel);
    if (filter.maxSpiceLevel !== undefined) q = q.lte('spice_level', filter.maxSpiceLevel);
    if (filter.query && filter.query.trim()) {
      const tokens = filter.query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length >= 2)
        .slice(0, 6);
      for (const tok of tokens) {
        q = q.ilike('name', `%${tok}%`);
      }
    }
    q = q.order('rating', { ascending: false }).order('price_paise', { ascending: true });
    const { data, error } = await q;
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data ?? []).map((d) => ({
      ...d,
      rating: d.rating === null ? null : Number(d.rating),
    })) as Dish[];
  }

  public async getDishById(id: string): Promise<Dish | null> {
    const { data, error } = await this.client.from('dishes').select('*').eq('id', id).maybeSingle();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    if (!data) return null;
    return { ...data, rating: data.rating === null ? null : Number(data.rating) } as Dish;
  }

  public async getDishesByIds(ids: string[]): Promise<Dish[]> {
    if (ids.length === 0) return [];
    const { data, error } = await this.client.from('dishes').select('*').in('id', ids);
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data ?? []).map((d) => ({
      ...d,
      rating: d.rating === null ? null : Number(d.rating),
    })) as Dish[];
  }

  public async getActiveCart(userId: string): Promise<StoredCart | null> {
    const { data, error } = await this.client
      .from('carts')
      .select('*')
      .eq('user_id', userId)
      .eq('status', 'active')
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data as StoredCart | null) ?? null;
  }

  public async listActiveCarts(userId: string): Promise<StoredCart[]> {
    const { data, error } = await this.client
      .from('carts')
      .select('*')
      .eq('user_id', userId)
      .eq('status', 'active')
      .not('restaurant_id', 'is', null)
      .order('created_at', { ascending: true });
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data ?? []) as StoredCart[];
  }

  public async getActiveCartForRestaurant(userId: string, restaurantId: string): Promise<StoredCart | null> {
    const { data, error } = await this.client
      .from('carts')
      .select('*')
      .eq('user_id', userId)
      .eq('restaurant_id', restaurantId)
      .eq('status', 'active')
      .maybeSingle();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data as StoredCart | null) ?? null;
  }

  public async getCartItems(cartId: string): Promise<StoredCartItem[]> {
    const { data, error } = await this.client
      .from('cart_items')
      .select('*')
      .eq('cart_id', cartId)
      .order('created_at', { ascending: true });
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data ?? []) as StoredCartItem[];
  }

  public async createOrGetActiveCart(userId: string, restaurantId: string): Promise<StoredCart> {
    const existing = await this.getActiveCartForRestaurant(userId, restaurantId);
    if (existing) return existing;
    const { data, error } = await this.client
      .from('carts')
      .insert({ user_id: userId, restaurant_id: restaurantId, status: 'active', cart_version: 1 })
      .select('*')
      .single();
    if (error) {
      const retry = await this.getActiveCartForRestaurant(userId, restaurantId);
      if (retry) return retry;
      throw new DomainError('DB_ERROR', error.message, 500);
    }
    return data as StoredCart;
  }

  public async upsertCartItem(input: {
    cartId: string;
    dishId: string;
    quantity: number;
    unitPricePaise: number;
    notes: string | null;
  }): Promise<StoredCartItem> {
    const { data, error } = await this.client
      .from('cart_items')
      .upsert(
        {
          cart_id: input.cartId,
          dish_id: input.dishId,
          quantity: input.quantity,
          unit_price_paise: input.unitPricePaise,
          notes: input.notes,
        },
        { onConflict: 'cart_id,dish_id' }
      )
      .select('*')
      .single();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return data as StoredCartItem;
  }

  public async updateCartItemQuantity(
    userId: string,
    itemId: string,
    quantity: number,
    notes?: string
  ): Promise<{ cart: StoredCart; removed: boolean }> {
    const activeCarts = await this.listActiveCarts(userId);
    const activeIds = activeCarts.map((c) => c.id);
    if (activeIds.length === 0) throw new DomainError('CART_ITEM_NOT_FOUND', 'Cart item not found.', 404);
    const { data: item } = await this.client
      .from('cart_items')
      .select('id, cart_id')
      .eq('id', itemId)
      .in('cart_id', activeIds)
      .maybeSingle();
    if (!item) throw new DomainError('CART_ITEM_NOT_FOUND', 'Cart item not found.', 404);
    const cart = activeCarts.find((c) => c.id === String((item as { cart_id: string }).cart_id))!;

    if (quantity <= 0) {
      await this.client.from('cart_items').delete().eq('id', itemId);
      return { cart, removed: true };
    }
    const patch: Record<string, unknown> = { quantity };
    if (notes !== undefined) patch.notes = notes;
    const { error } = await this.client.from('cart_items').update(patch).eq('id', itemId);
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return { cart, removed: false };
  }

  public async removeCartItem(userId: string, itemId: string): Promise<StoredCart> {
    return (await this.updateCartItemQuantity(userId, itemId, 0)).cart;
  }

  public async clearRestaurantCart(userId: string, restaurantId: string): Promise<StoredCart | null> {
    const cart = await this.getActiveCartForRestaurant(userId, restaurantId);
    if (!cart) return null;
    await this.client.from('cart_items').delete().eq('cart_id', cart.id);
    const { data, error } = await this.client
      .from('carts')
      .update({
        status: 'cleared',
        subtotal_paise: 0,
        delivery_fee_paise: 0,
        tax_paise: 0,
        total_paise: 0,
        cart_version: cart.cart_version + 1,
      })
      .eq('id', cart.id)
      .select('*')
      .single();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    await this.invalidateCartConfirmations(cart.id);
    return data as StoredCart;
  }

  public async clearCart(userId: string): Promise<StoredCart | null> {
    const carts = await this.listActiveCarts(userId);
    if (carts.length === 0) return null;
    let first: StoredCart | null = null;
    for (const c of carts) {
      await this.client.from('cart_items').delete().eq('cart_id', c.id);
      const { data, error } = await this.client
        .from('carts')
        .update({
          status: 'cleared',
          subtotal_paise: 0,
          delivery_fee_paise: 0,
          tax_paise: 0,
          total_paise: 0,
          cart_version: c.cart_version + 1,
        })
        .eq('id', c.id)
        .select('*')
        .single();
      if (error) throw new DomainError('DB_ERROR', error.message, 500);
      await this.invalidateCartConfirmations(c.id);
      if (!first) first = data as StoredCart;
    }
    return first;
  }

  public async listSavedCarts(userId: string): Promise<Array<{ cart: StoredCart; item_count: number }>> {
    const { data, error } = await this.client
      .from('carts')
      .select('*, cart_items(quantity)')
      .eq('user_id', userId)
      .eq('status', 'saved')
      .not('restaurant_id', 'is', null)
      .order('updated_at', { ascending: false })
      .limit(20);
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data ?? [])
      .map((row) => {
        const items = Array.isArray((row as { cart_items?: Array<{ quantity: number }> }).cart_items)
          ? (row as { cart_items: Array<{ quantity: number }> }).cart_items
          : [];
        const itemCount = items.reduce((sum, it) => sum + Number(it.quantity ?? 0), 0);
        const { cart_items: _omitted, ...cartRow } = row as Record<string, unknown>;
        return { cart: cartRow as unknown as StoredCart, item_count: itemCount };
      })
      .filter((entry) => entry.item_count > 0);
  }

  public async replaceCartRestaurant(userId: string, newRestaurantId: string): Promise<StoredCart> {
    const cart = await this.getActiveCart(userId);
    if (cart) {
      if (cart.restaurant_id === newRestaurantId) return cart;
      await this.invalidateCartConfirmations(cart.id);
      const items = await this.getCartItems(cart.id);
      if (items.length > 0 && cart.restaurant_id) {
        await this.client
          .from('carts')
          .delete()
          .eq('user_id', userId)
          .eq('restaurant_id', cart.restaurant_id)
          .eq('status', 'saved');
        await this.client
          .from('carts')
          .update({ status: 'saved', cart_version: cart.cart_version + 1 })
          .eq('id', cart.id);
      } else {
        await this.client
          .from('carts')
          .update({
            status: 'cleared',
            restaurant_id: null,
            subtotal_paise: 0,
            delivery_fee_paise: 0,
            tax_paise: 0,
            total_paise: 0,
            cart_version: cart.cart_version + 1,
          })
          .eq('id', cart.id);
      }
    }

    const { data: saved } = await this.client
      .from('carts')
      .select('*')
      .eq('user_id', userId)
      .eq('restaurant_id', newRestaurantId)
      .eq('status', 'saved')
      .maybeSingle();

    if (saved) {
      const { data: restored, error } = await this.client
        .from('carts')
        .update({ status: 'active', cart_version: Number(saved.cart_version) + 1 })
        .eq('id', saved.id)
        .select('*')
        .single();
      if (error) throw new DomainError('DB_ERROR', error.message, 500);
      return restored as StoredCart;
    }

    return this.createOrGetActiveCart(userId, newRestaurantId);
  }

  public async saveCartTotals(
    cartId: string,
    totals: { subtotal_paise: number; delivery_fee_paise: number; tax_paise: number; total_paise: number },
    incrementVersion: boolean
  ): Promise<StoredCart> {
    const { data: current } = await this.client.from('carts').select('cart_version').eq('id', cartId).single();
    const nextVersion = Number(current?.cart_version ?? 1) + (incrementVersion ? 1 : 0);
    const { data, error } = await this.client
      .from('carts')
      .update({ ...totals, cart_version: nextVersion })
      .eq('id', cartId)
      .select('*')
      .single();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return data as StoredCart;
  }

  public async invalidateCartConfirmations(cartId: string): Promise<void> {
    await this.client
      .from('order_confirmations')
      .update({ invalidated_at: new Date().toISOString() })
      .eq('cart_id', cartId)
      .is('consumed_at', null)
      .is('invalidated_at', null);
    await this.client
      .from('checkout_confirmations')
      .update({ invalidated_at: new Date().toISOString() })
      .contains('cart_ids', [cartId])
      .is('consumed_at', null)
      .is('invalidated_at', null);
  }

  public async createCheckoutConfirmation(
    data: Omit<StoredCheckoutConfirmation, 'id' | 'consumed_at' | 'invalidated_at' | 'order_group_id'>
  ): Promise<StoredCheckoutConfirmation> {
    const { data: row, error } = await this.client
      .from('checkout_confirmations')
      .insert(data)
      .select('*')
      .single();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return row as StoredCheckoutConfirmation;
  }

  public async getCheckoutConfirmationByHash(tokenHash: string): Promise<StoredCheckoutConfirmation | null> {
    const { data, error } = await this.client
      .from('checkout_confirmations')
      .select('*')
      .eq('token_hash', tokenHash)
      .maybeSingle();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data as StoredCheckoutConfirmation | null) ?? null;
  }

  public async placeOrderGroupFromConfirmation(input: {
    userId: string;
    tokenHash: string;
    highValueAcknowledged: boolean;
    simulatorIntervalSeconds: number;
    openRestaurantIds: string[];
  }): Promise<PlaceOrderGroupRpcResult> {
    const { data, error } = await this.client.rpc('place_order_group_from_confirmation', {
      p_user_id: input.userId,
      p_token_hash: input.tokenHash,
      p_high_value_acknowledged: input.highValueAcknowledged,
      p_simulator_interval_seconds: input.simulatorIntervalSeconds,
      p_open_restaurant_ids: input.openRestaurantIds,
    });
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return data as PlaceOrderGroupRpcResult;
  }

  public async listOrderGroups(userId: string, limit = 25): Promise<StoredOrderGroup[]> {
    const { data, error } = await this.client
      .from('order_groups')
      .select('*')
      .eq('user_id', userId)
      .order('placed_at', { ascending: false })
      .limit(limit);
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data ?? []) as StoredOrderGroup[];
  }

  public async getOrderGroupById(orderGroupId: string): Promise<StoredOrderGroup | null> {
    const { data, error } = await this.client
      .from('order_groups')
      .select('*')
      .eq('id', orderGroupId)
      .maybeSingle();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data as StoredOrderGroup | null) ?? null;
  }

  public async getOrdersByGroupId(orderGroupId: string): Promise<StoredOrder[]> {
    const { data, error } = await this.client
      .from('orders')
      .select('*')
      .eq('order_group_id', orderGroupId)
      .order('restaurant_id', { ascending: true });
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data ?? []) as StoredOrder[];
  }

  public async updateOrderGroupStatus(orderGroupId: string, status: StoredOrderGroup['status']): Promise<void> {
    await this.client.from('order_groups').update({ status }).eq('id', orderGroupId);
  }

  public async cancelOrderGroup(
    userId: string,
    orderGroupId: string,
    reason: string
  ): Promise<CancelOrderGroupRpcResult> {
    const { data, error } = await this.client.rpc('cancel_order_group_atomic', {
      p_user_id: userId,
      p_order_group_id: orderGroupId,
      p_reason: reason,
    });
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return data as CancelOrderGroupRpcResult;
  }

  public async createConfirmation(
    data: Omit<StoredConfirmation, 'id' | 'consumed_at' | 'invalidated_at' | 'order_id'>
  ): Promise<StoredConfirmation> {
    const { data: row, error } = await this.client
      .from('order_confirmations')
      .insert(data)
      .select('*')
      .single();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return row as StoredConfirmation;
  }

  public async getConfirmationByHash(tokenHash: string): Promise<StoredConfirmation | null> {
    const { data, error } = await this.client
      .from('order_confirmations')
      .select('*')
      .eq('token_hash', tokenHash)
      .maybeSingle();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data as StoredConfirmation | null) ?? null;
  }

  public async placeOrderFromConfirmation(input: {
    userId: string;
    tokenHash: string;
    highValueAcknowledged: boolean;
    simulatorIntervalSeconds: number;
    withinOpenHours: boolean;
  }): Promise<PlaceOrderRpcResult> {
    const { data, error } = await this.client.rpc('place_order_from_confirmation', {
      p_user_id: input.userId,
      p_token_hash: input.tokenHash,
      p_high_value_acknowledged: input.highValueAcknowledged,
      p_simulator_interval_seconds: input.simulatorIntervalSeconds,
      p_within_open_hours: input.withinOpenHours,
    });
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return data as PlaceOrderRpcResult;
  }

  public async listOrders(userId: string, limit = 25): Promise<StoredOrder[]> {
    const { data, error } = await this.client
      .from('orders')
      .select('*')
      .eq('user_id', userId)
      .order('placed_at', { ascending: false })
      .limit(limit);
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data ?? []) as StoredOrder[];
  }

  public async getOrderById(orderId: string): Promise<StoredOrder | null> {
    const { data, error } = await this.client.from('orders').select('*').eq('id', orderId).maybeSingle();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data as StoredOrder | null) ?? null;
  }

  public async getOrderItems(orderId: string): Promise<StoredOrderItem[]> {
    const { data, error } = await this.client
      .from('order_items')
      .select('*')
      .eq('order_id', orderId)
      .order('created_at', { ascending: true });
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data ?? []) as StoredOrderItem[];
  }

  public async getOrderStatusEvents(orderId: string): Promise<OrderStatusEventView[]> {
    const { data, error } = await this.client
      .from('order_status_events')
      .select('*')
      .eq('order_id', orderId)
      .order('created_at', { ascending: true });
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data ?? []) as OrderStatusEventView[];
  }

  public async advanceOrderStatus(
    orderId: string,
    simulatorIntervalSeconds: number
  ): Promise<StoredOrder | null> {
    const { data, error } = await this.client.rpc('advance_order_status', {
      p_order_id: orderId,
      p_simulator_interval_seconds: simulatorIntervalSeconds,
    });
    if (error) return null;
    const payload = data as { ok: boolean; order?: StoredOrder };
    return payload.ok && payload.order ? payload.order : null;
  }

  public async listDueOrderIds(limit = 50): Promise<string[]> {
    const { data, error } = await this.client
      .from('orders')
      .select('id')
      .not('status', 'in', '("DELIVERED","CANCELLED")')
      .not('next_transition_at', 'is', null)
      .lte('next_transition_at', new Date().toISOString())
      .order('next_transition_at', { ascending: true })
      .limit(limit);
    if (error) return [];
    return (data ?? []).map((r) => String(r.id));
  }

  public async cancelOrder(
    userId: string,
    orderId: string,
    reason: string
  ): Promise<CancelOrderRpcResult> {
    const { data, error } = await this.client.rpc('cancel_order_atomic', {
      p_user_id: userId,
      p_order_id: orderId,
      p_reason: reason,
    });
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return data as CancelOrderRpcResult;
  }

  public async listConversations(userId: string): Promise<StoredConversation[]> {
    const { data, error } = await this.client
      .from('conversations')
      .select('*')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .limit(50);
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data ?? []) as StoredConversation[];
  }

  public async getConversation(userId: string, conversationId: string): Promise<StoredConversation | null> {
    const { data, error } = await this.client
      .from('conversations')
      .select('*')
      .eq('id', conversationId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data as StoredConversation | null) ?? null;
  }

  public async deleteConversation(userId: string, conversationId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('conversations')
      .delete()
      .eq('id', conversationId)
      .eq('user_id', userId)
      .select('id');
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return Array.isArray(data) && data.length > 0;
  }

  public async createConversation(userId: string, title = 'New conversation'): Promise<StoredConversation> {
    const { data, error } = await this.client
      .from('conversations')
      .insert({ user_id: userId, title, agent_state: 'IDLE' })
      .select('*')
      .single();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return data as StoredConversation;
  }

  public async updateConversationState(
    userId: string,
    conversationId: string,
    patch: Parameters<CommerceRepository['updateConversationState']>[2]
  ): Promise<StoredConversation> {
    const { data, error } = await this.client
      .from('conversations')
      .update(patch)
      .eq('id', conversationId)
      .eq('user_id', userId)
      .select('*')
      .single();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return data as StoredConversation;
  }

  public async listMessages(userId: string, conversationId: string, limit = 60): Promise<StoredMessage[]> {
    const { data, error } = await this.client
      .from('messages')
      .select('*')
      .eq('conversation_id', conversationId)
      .eq('user_id', userId)
      .order('created_at', { ascending: true })
      .limit(limit);
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data ?? []) as StoredMessage[];
  }

  public async appendMessage(input: {
    conversation_id: string;
    user_id: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    metadata?: Record<string, unknown>;
  }): Promise<StoredMessage> {
    const { data, error } = await this.client
      .from('messages')
      .insert({ ...input, metadata: input.metadata ?? {} })
      .select('*')
      .single();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return data as StoredMessage;
  }

  public async recordToolEvent(
    userId: string,
    conversationId: string | null,
    event: ToolTraceEvent
  ): Promise<void> {
    await this.client.from('tool_execution_events').insert({
      conversation_id: conversationId,
      user_id: userId,
      trace_id: event.trace_id,
      tool_name: event.tool_name,
      input_summary: event.input_summary,
      status: event.status,
      result_summary: event.result_summary ?? {},
      error_code: event.error_code ?? null,
      duration_ms: event.duration_ms ?? null,
    });
  }

  public async listToolEvents(userId: string, conversationId: string): Promise<ToolTraceEvent[]> {
    const { data, error } = await this.client
      .from('tool_execution_events')
      .select('*')
      .eq('user_id', userId)
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: true });
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data ?? []).map((row) => ({
      trace_id: String(row.trace_id),
      tool_name: String(row.tool_name),
      status: row.status as ToolTraceEvent['status'],
      input_summary: (row.input_summary as Record<string, unknown>) ?? {},
      result_summary: (row.result_summary as Record<string, unknown>) ?? {},
      error_code: row.error_code ? String(row.error_code) : undefined,
      duration_ms: row.duration_ms === null ? undefined : Number(row.duration_ms),
      timestamp: String(row.created_at),
    }));
  }

  public async listUserPreferences(userId: string): Promise<UserPreference[]> {
    const { data, error } = await this.client
      .from('user_preferences')
      .select('*')
      .eq('user_id', userId)
      .eq('is_active', true)
      .order('updated_at', { ascending: false });
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (data ?? []).map((r) => ({ ...r, confidence: Number(r.confidence) })) as UserPreference[];
  }

  public async upsertUserPreference(input: {
    userId: string;
    preferenceKey: string;
    preferenceValue: unknown;
    source: 'explicit' | 'inferred';
    confidence: number;
  }): Promise<UserPreference> {
    const { data: existing } = await this.client
      .from('user_preferences')
      .select('id')
      .eq('user_id', input.userId)
      .eq('preference_key', input.preferenceKey)
      .eq('is_active', true)
      .maybeSingle();

    const nowIso = new Date().toISOString();
    if (existing?.id) {
      const { data, error } = await this.client
        .from('user_preferences')
        .update({
          preference_value: input.preferenceValue,
          source: input.source,
          confidence: input.confidence,
          ...(input.source === 'explicit' ? { last_confirmed_at: nowIso } : {}),
        })
        .eq('id', existing.id)
        .select('*')
        .single();
      if (error) throw new DomainError('DB_ERROR', error.message, 500);
      return { ...data, confidence: Number(data.confidence) } as UserPreference;
    }

    const { data, error } = await this.client
      .from('user_preferences')
      .insert({
        user_id: input.userId,
        preference_key: input.preferenceKey,
        preference_value: input.preferenceValue,
        source: input.source,
        confidence: input.confidence,
        last_confirmed_at: input.source === 'explicit' ? nowIso : null,
        is_active: true,
      })
      .select('*')
      .single();
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return { ...data, confidence: Number(data.confidence) } as UserPreference;
  }

  public async deleteUserPreference(userId: string, preferenceKey: string): Promise<boolean> {
    const { error, count } = await this.client
      .from('user_preferences')
      .update({ is_active: false }, { count: 'exact' })
      .eq('user_id', userId)
      .eq('preference_key', preferenceKey)
      .eq('is_active', true);
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
    return (count ?? 0) > 0;
  }

  public async setPersonalizationEnabled(userId: string, enabled: boolean): Promise<void> {
    const { error } = await this.client
      .from('profiles')
      .update({ personalization_enabled: enabled })
      .eq('id', userId);
    if (error) throw new DomainError('DB_ERROR', error.message, 500);
  }
}
